import { freshDb } from "./run-migrations.mjs";
import { PHONE_FIXTURES } from "../../src/lib/phone.ts";

let passCount = 0;
let failCount = 0;
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (ok) passCount++;
  else failCount++;
  console.log(`${ok ? "PASS" : "FAIL"} — ${name}${detail ? ` (${detail})` : ""}`);
}

async function expectThrow(fn, label) {
  try {
    await fn();
    return { threw: false };
  } catch (err) {
    return { threw: true, message: err.message };
  }
}

async function main() {
  const db = new (await import("@electric-sql/pglite")).PGlite({
    extensions: { pgcrypto: (await import("@electric-sql/pglite/contrib/pgcrypto")).pgcrypto },
  });
  const { readFileSync, readdirSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const migrationsDir = join(__dirname, "..", "..", "supabase", "migrations");
  await db.exec(readFileSync(join(__dirname, "bootstrap-auth-stub.sql"), "utf8"));
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(migrationsDir, file), "utf8"));
  }

  // ---------------------------------------------------------------------
  // Seed: one profile per role, a patient, a doctor, settings already seeded.
  // ---------------------------------------------------------------------
  async function createAuthUser() {
    const r = await db.query("insert into auth.users default values returning id");
    return r.rows[0].id;
  }

  const adminUserId = await createAuthUser();
  const receptionUserId = await createAuthUser();
  const doctorUserId = await createAuthUser();
  const doctor2UserId = await createAuthUser();
  const pharmacyUserId = await createAuthUser();

  await db.exec(`
    insert into profiles (id, username, full_name, role) values
      ('${adminUserId}', 'admin', 'Admin User', 'admin'),
      ('${receptionUserId}', 'reception', 'Rabia Khan', 'receptionist'),
      ('${doctorUserId}', 'doctor1', 'Dr. Imran Shaheen', 'doctor'),
      ('${doctor2UserId}', 'doctor2', 'Dr. Ayesha Malik', 'doctor'),
      ('${pharmacyUserId}', 'pharmacy', 'Bilal Ahmed', 'pharmacy');
  `);

  async function asRole(userId, fn) {
    await db.exec("begin");
    try {
      await db.exec(`set local role authenticated`);
      await db.exec(`set local app.current_uid = '${userId}'`);
      const result = await fn();
      await db.exec("commit");
      return result;
    } catch (err) {
      await db.exec("rollback");
      throw err;
    }
  }

  // Insert a test medicine and test row as a direct superuser op (seed data, not RLS-checked).
  const medRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED001', 'Panadol', 10, 2.5, 100) returning id`);
  const medicineId = medRes.rows[0].id;
  const testRes = await db.query(`insert into tests (code, name, price_per_test) values ('TEST001', 'CBC', 800) returning id`);
  const testId = testRes.rows[0].id;

  // =======================================================================
  // Addendum 9, correction A: policy helpers callable by authenticated;
  // internal write helpers are not.
  // =======================================================================
  {
    const res = await asRole(receptionUserId, () => db.query("select current_profile_role() as role"));
    record("correction A: authenticated can call current_profile_role()", res.rows[0].role === "receptionist", `got ${res.rows[0].role}`);
  }
  {
    const { threw, message } = await expectThrow(() =>
      asRole(receptionUserId, () => db.query(`select write_audit_log('${receptionUserId}'::uuid, 'test', 'test', 'test')`)),
    );
    record("correction A: authenticated CANNOT execute write_audit_log directly", threw, message);
  }
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select set_updated_at()`)));
    record("correction A: authenticated CANNOT execute set_updated_at directly", threw);
  }

  // =======================================================================
  // Visit lifecycle via RPCs, as reception/doctor.
  // =======================================================================
  let visitId, patientId;
  {
    const res = await asRole(receptionUserId, () =>
      db.query(
        `select * from register_patient_and_visit('Ahmed Raza', '0300-1234567', 34, 'male', 'F-10, Islamabad', '${doctorUserId}'::uuid, 1200)`,
      ),
    );
    patientId = res.rows[0].patient_id;
    visitId = res.rows[0].visit_id;
    record("register_patient_and_visit succeeds for reception", !!visitId);
  }

  {
    const { threw } = await expectThrow(() =>
      asRole(pharmacyUserId, () =>
        db.query(`select * from register_patient_and_visit('X', '0300-1234567', null, null, null, '${doctorUserId}'::uuid, 100)`),
      ),
    );
    record("register_patient_and_visit rejects a pharmacy caller (FORBIDDEN)", threw);
  }

  await asRole(doctorUserId, () => db.query(`select start_consultation('${visitId}'::uuid)`));
  record("start_consultation succeeds for the assigned doctor", true);

  {
    const { threw } = await expectThrow(() => asRole(doctor2UserId, () => db.query(`select start_consultation('${visitId}'::uuid)`)));
    record("start_consultation rejects a different doctor (FORBIDDEN)", threw);
  }

  // finish_visit with one ordered test — correction A sync should create consultation + test lines.
  await asRole(doctorUserId, () =>
    db.query(`select finish_visit('${visitId}'::uuid, '{"temperatureC": 38.2}'::jsonb, '{}'::uuid[], '{}'::uuid[], array['${testId}']::uuid[], '[]'::jsonb)`),
  );
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid order by sort_order`));
    const hasConsultation = res.rows.some((r) => r.line_type === "consultation" && Number(r.amount) === 1200);
    const hasTest = res.rows.some((r) => r.line_type === "test" && r.test_id === testId);
    record("finish_visit syncs charges draft: consultation + test lines (Addendum 8, correction A)", hasConsultation && hasTest, JSON.stringify(res.rows));
  }

  // Doctor reopen, remove the test, finish again — line should be dropped, no duplicates.
  await asRole(doctorUserId, () => db.query(`select reopen_visit('${visitId}'::uuid)`));
  await asRole(doctorUserId, () =>
    db.query(`select finish_visit('${visitId}'::uuid, '{"temperatureC": 38.2}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`),
  );
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid`));
    const onlyConsultation = res.rows.length === 1 && res.rows[0].line_type === "consultation";
    record("finish_visit sync removes de-ordered test lines, no duplicates", onlyConsultation, JSON.stringify(res.rows));
  }

  // updateConsultationFee rejected once prescribed.
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select update_consultation_fee('${visitId}'::uuid, 2000)`)));
    record("update_consultation_fee rejected once prescribed (Addendum 7, correction A)", threw);
  }

  // =======================================================================
  // Addendum 12, C1/C2: pharmacy has NO direct table access to visits at all
  // anymore (visits_select_pharmacy_scoped was dropped) — only through
  // pharmacy_visit_view, which still shows a prescribed visit immediately,
  // even before reception finalizes charges (the two happen in parallel).
  // =======================================================================
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${visitId}'::uuid`)));
    const res = threw ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${visitId}'::uuid`));
    record("pharmacy direct SELECT on visits returns nothing or permission denied (Addendum 12, C2)", threw || res.rows.length === 0, threw ? "threw" : `rows=${res.rows.length}`);
  }
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_visit_view where id = '${visitId}'::uuid`));
    record("pharmacy_visit_view returns the visit before finalize", res.rows.length === 1);
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`update visits set status = 'dispensed' where id = '${visitId}'::uuid`)));
    record("pharmacy cannot UPDATE visits directly, including setting status='dispensed' (Addendum 12, C1)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`update visits set status = 'prescribed' where id = '${visitId}'::uuid`)));
    record("doctor cannot UPDATE visits directly (Addendum 12, C1)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`update visits set consultation_fee = 1 where id = '${visitId}'::uuid`)));
    record("reception cannot UPDATE visits directly (Addendum 12, C1)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from patients where id = '${patientId}'::uuid`)));
    const res = threw ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select * from patients where id = '${patientId}'::uuid`));
    record("pharmacy direct SELECT on patients returns nothing or permission denied (Addendum 12, C2)", threw || res.rows.length === 0, threw ? "threw" : `rows=${res.rows.length}`);
  }

  // =======================================================================
  // Addendum 7/9, correction B: visit_charges read split from write.
  // =======================================================================
  await asRole(receptionUserId, () => db.query(`select finalize_charges('${visitId}'::uuid)`));
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid`));
    record("after finalize, reception can still SELECT visit_charges (reprint)", res.rows.length > 0);
  }
  {
    const { threw } = await expectThrow(() =>
      asRole(receptionUserId, () =>
        db.query(`update visit_charges set amount = 999 where visit_id = '${visitId}'::uuid and line_type = 'consultation'`),
      ),
    );
    // A direct UPDATE bypassing save_visit_charges should be blocked by the RLS write policy (0 rows affected is also acceptable; check via re-read).
    const after = await asRole(receptionUserId, () => db.query(`select amount from visit_charges where visit_id = '${visitId}'::uuid and line_type = 'consultation'`));
    const unchanged = Number(after.rows[0].amount) !== 999;
    record("after finalize, a direct write to visit_charges does not succeed (RLS write policy)", unchanged, `amount=${after.rows[0].amount}`);
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid`)));
    const res = threw ? null : await asRole(pharmacyUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid`));
    record("pharmacy has NO select access to visit_charges at all", threw || (res && res.rows.length === 0));
  }

  // Pharmacy now sees the visit (finalized) — only through the view.
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_visit_view where id = '${visitId}'::uuid`));
    record("pharmacy sees the visit once charges are finalized (via pharmacy_visit_view)", res.rows.length === 1);
    const cols = Object.keys(res.rows[0] ?? {});
    const noMoney = !cols.includes("consultation_fee") && !cols.includes("vitals") && !cols.includes("receipt_number");
    record("pharmacy_visit_view exposes no consultation_fee/vitals/receipt_number columns (Addendum 8/9/12, correction C)", noMoney, cols.join(","));
  }
  {
    const res = await asRole(adminUserId, () => db.query(`select * from pharmacy_visit_view where id = '${visitId}'::uuid`));
    record("admin can also read pharmacy_visit_view (view permits pharmacy OR admin)", res.rows.length === 1);
  }
  {
    const res = await db.query(`set role anon; select count(*)::int as c from pharmacy_visit_view; reset role;`).catch((e) => e);
    record("anon sees nothing on pharmacy_visit_view", res instanceof Error || Number(res.rows?.at(-1)?.c ?? res.rows?.[0]?.c) === 0, res instanceof Error ? res.message : JSON.stringify(res.rows));
  }

  // =======================================================================
  // Addendum 8, correction B: receipt number stable across reopen, revision increments.
  // =======================================================================
  {
    const res = await db.query(`select receipt_number, receipt_revision from visits where id = '${visitId}'::uuid`);
    record("first finalize sets receipt_revision = 1", Number(res.rows[0].receipt_revision) === 1, JSON.stringify(res.rows[0]));
    const receiptNumber = res.rows[0].receipt_number;

    // Double-click: finalize again with no reopen — idempotent.
    const again = await asRole(receptionUserId, () => db.query(`select * from finalize_charges('${visitId}'::uuid)`));
    record("double-click finalize is idempotent (same number, same revision)", again.rows[0].receipt_number === receiptNumber && Number(again.rows[0].receipt_revision) === 1);

    await asRole(receptionUserId, () => db.query(`select reopen_charges('${visitId}'::uuid, 'patient disputed amount')`));
    const afterReopen = await db.query(`select receipt_number from visits where id = '${visitId}'::uuid`);
    record("reopen_charges does not clear receipt_number", afterReopen.rows[0].receipt_number === receiptNumber);

    const second = await asRole(receptionUserId, () => db.query(`select * from finalize_charges('${visitId}'::uuid)`));
    record("finalize after reopen keeps same number, increments revision to 2", second.rows[0].receipt_number === receiptNumber && Number(second.rows[0].receipt_revision) === 2);
  }

  // =======================================================================
  // dispense_visit: test the full dispense flow and reopen-after-dispensed lock.
  // =======================================================================
  {
    const vmRes = await db.query(`
      select vm.id from visit_medicines vm where vm.visit_id = '${visitId}'::uuid
    `);
    // No medicines were added to this visit (finish_visit was called with empty medicines) — dispense with zero lines should succeed.
    const res = await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${visitId}'::uuid, '[]'::jsonb)`));
    record("dispense_visit succeeds with zero billable lines", res.rows.length === 1, JSON.stringify(res.rows[0]));
  }
  {
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select reopen_charges('${visitId}'::uuid, 'trying anyway')`)));
    record("reopen_charges rejected once visit is dispensed, even for admin (Addendum 8, correction B)", threw);
  }

  // =======================================================================
  // dispense_visit with an actual medicine line: insufficient stock, then success.
  // =======================================================================
  {
    const lowStockRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED999', 'Surbex-Z', 10, 15, 1) returning id`);
    const lowStockMedId = lowStockRes.rows[0].id;

    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Stock Test Patient', '0302-1234567', 40, 'female', 'X', '${doctorUserId}'::uuid, 1000)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${lowStockMedId}", "customText": null, "quantity": 5, "isPack": false}]'::jsonb)`,
      ),
    );
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid)`));

    const vmRes = await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`);
    const vmId = vmRes.rows[0].id;

    const { threw, message } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 5, "isPack": false}]'::jsonb)`)),
    );
    record("dispense_visit rejects with INSUFFICIENT_STOCK naming the medicine", threw && message.includes("INSUFFICIENT_STOCK") && message.includes("Surbex-Z"), message);

    const dispenseOk = await asRole(pharmacyUserId, () =>
      db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb)`),
    );
    record("dispense_visit succeeds and returns medicine/grand totals", Number(dispenseOk.rows[0].medicine_total) === 15 && Number(dispenseOk.rows[0].grand_total) === 1015, JSON.stringify(dispenseOk.rows[0]));

    const stockAfter = await db.query(`select stock_on_hand from medicines where id = '${lowStockMedId}'::uuid`);
    record("stock_on_hand decremented correctly after dispense", Number(stockAfter.rows[0].stock_on_hand) === 0, stockAfter.rows[0].stock_on_hand);
  }

  // =======================================================================
  // dispense_visit with a pharmacy-added medicine the doctor never prescribed:
  // dispenses immediately (no finalize_charges needed), records bill_items.source
  // = 'pharmacy_added', and never touches visit_medicines (the prescription).
  // =======================================================================
  {
    const addedMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED998', 'Augmentin', 10, 25, 50) returning id`);
    const addedMedId = addedMedRes.rows[0].id;

    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Pharmacy Added Test', '0303-1234567', 30, 'male', 'Y', '${doctorUserId}'::uuid, 500)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    // Doctor prescribes nothing — pharmacy adds a medicine entirely on its own.
    await asRole(doctorUserId, () =>
      db.query(`select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`),
    );

    // No finalize_charges call here — dispensing works in parallel with reception, not after it.
    const dispenseRes = await asRole(pharmacyUserId, () =>
      db.query(
        `select * from dispense_visit('${vId}'::uuid, '[]'::jsonb, '[{"medicineId": "${addedMedId}", "quantity": 2, "isPack": false}]'::jsonb)`,
      ),
    );
    record(
      "dispense_visit with a pharmacy-added medicine succeeds before charges are finalized",
      Number(dispenseRes.rows[0].medicine_total) === 50,
      JSON.stringify(dispenseRes.rows[0]),
    );

    const billItemsRes = await db.query(`select * from bill_items where bill_id = '${dispenseRes.rows[0].bill_id}'::uuid`);
    record(
      "bill_items records source = 'pharmacy_added' for the added medicine",
      billItemsRes.rows.length === 1 && billItemsRes.rows[0].source === "pharmacy_added",
      JSON.stringify(billItemsRes.rows),
    );

    const vmAfter = await db.query(`select * from visit_medicines where visit_id = '${vId}'::uuid`);
    record("the doctor's prescription (visit_medicines) is untouched by the pharmacy addition", vmAfter.rows.length === 0, JSON.stringify(vmAfter.rows));
  }

  // =======================================================================
  // Addendum 12, A1: whatsapp_reminders_enabled defaults to FALSE.
  // =======================================================================
  {
    const res = await db.query(`select whatsapp_reminders_enabled from app_settings where id = 1`);
    record("whatsapp_reminders_enabled defaults to FALSE (Addendum 12, A1)", res.rows[0].whatsapp_reminders_enabled === false);
  }

  // =======================================================================
  // dispense_visit discount_percent: applies to medicine_total only, never to
  // reception's already-finalized consultation/test charges. Also confirms
  // the two WhatsApp follow-up reminders (1h, 24h) get scheduled on dispense,
  // BOTH measured from the same anchor, dispensed_at (Addendum 10, point 1) —
  // once reminders are explicitly turned on (Addendum 12, A1 changed the default).
  // =======================================================================
  await asRole(adminUserId, () => db.query(`select update_settings(null, null, null, null, null, true, null)`));
  {
    const discMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED997', 'Discount Test Med', 10, 100, 50) returning id`);
    const discMedId = discMedRes.rows[0].id;

    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Discount Test Patient', '0304-1234567', 35, 'female', 'Z', '${doctorUserId}'::uuid, 300)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${discMedId}", "customText": null, "quantity": 2, "isPack": false}]'::jsonb)`,
      ),
    );
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid)`));

    const vmRes = await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`);
    const vmId = vmRes.rows[0].id;

    const dispenseRes = await asRole(pharmacyUserId, () =>
      db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 2, "isPack": false}]'::jsonb, '[]'::jsonb, 10)`),
    );
    const billRes = await db.query(`select * from bills where id = '${dispenseRes.rows[0].bill_id}'::uuid`);
    const bill = billRes.rows[0];
    record(
      "dispense_visit discount_percent discounts medicine_total only (subtotal 200, 10% off -> 180, consultation 300 untouched)",
      Number(bill.medicine_subtotal) === 200 &&
        Number(bill.discount_percent) === 10 &&
        Number(bill.discount_amount) === 20 &&
        Number(bill.medicine_total) === 180 &&
        Number(bill.consultation_fee) === 300 &&
        Number(bill.grand_total) === 480,
      JSON.stringify(bill),
    );

    const remindersRes = await db.query(`select kind, status, scheduled_for from whatsapp_reminders where visit_id = '${vId}'::uuid order by kind`);
    record(
      "dispense_visit schedules both WhatsApp reminders (1h, 24h) as pending, now that reminders are enabled",
      remindersRes.rows.length === 2 &&
        remindersRes.rows.every((r) => r.status === "pending") &&
        remindersRes.rows.some((r) => r.kind === "1h") &&
        remindersRes.rows.some((r) => r.kind === "24h"),
      JSON.stringify(remindersRes.rows),
    );

    const visitAfterDispense = await db.query(`select dispensed_at from visits where id = '${vId}'::uuid`);
    const dispensedAtMs = new Date(visitAfterDispense.rows[0].dispensed_at).getTime();
    const oneHourRow = remindersRes.rows.find((r) => r.kind === "1h");
    const twentyFourHourRow = remindersRes.rows.find((r) => r.kind === "24h");
    const oneHourOffsetMs = new Date(oneHourRow.scheduled_for).getTime() - dispensedAtMs;
    const twentyFourHourOffsetMs = new Date(twentyFourHourRow.scheduled_for).getTime() - dispensedAtMs;
    record(
      "WhatsApp reminders are both measured from dispensed_at: +1h and +24h (not +1h then +24h-after-that)",
      oneHourOffsetMs === 60 * 60 * 1000 && twentyFourHourOffsetMs === 24 * 60 * 60 * 1000,
      `1h offset=${oneHourOffsetMs}ms, 24h offset=${twentyFourHourOffsetMs}ms`,
    );

    const { threw: discThrew } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[]'::jsonb, '[]'::jsonb, 150)`)),
    );
    record("dispense_visit rejects a discount_percent outside 0-100", discThrew);

    const { threw: nullDiscThrew, message: nullDiscMessage } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[]'::jsonb, '[]'::jsonb, null)`)),
    );
    record("dispense_visit (Addendum 12, B1) rejects a NULL discount_percent with VALIDATION_ERROR", nullDiscThrew && nullDiscMessage.includes("VALIDATION_ERROR"), nullDiscMessage);

    const pharmacyReminderRes = await asRole(pharmacyUserId, () => db.query(`select * from whatsapp_reminders where visit_id = '${vId}'::uuid`).catch((e) => e));
    record(
      "pharmacy cannot SELECT whatsapp_reminders at all (admin-only RLS)",
      pharmacyReminderRes instanceof Error || pharmacyReminderRes.rows.length === 0,
      pharmacyReminderRes instanceof Error ? pharmacyReminderRes.message : JSON.stringify(pharmacyReminderRes.rows),
    );
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`delete from whatsapp_reminders where visit_id = '${vId}'::uuid`)));
      record("pharmacy cannot DELETE whatsapp_reminders (Addendum 12, A3 revoke)", threw);
    }
    {
      const { threw } = await expectThrow(() =>
        asRole(adminUserId, () => db.query(`insert into whatsapp_reminders (visit_id, patient_id, kind, status, scheduled_for) values ('${vId}'::uuid, '${patientId}'::uuid, '1h', 'pending', now())`)),
      );
      record("admin (as authenticated) cannot INSERT whatsapp_reminders directly either (Addendum 12, A3 revoke is unconditional)", threw);
    }
  }

  // =======================================================================
  // Addendum 12, B4: max_discount_percent ceiling enforced inside dispense_visit.
  // =======================================================================
  {
    await asRole(adminUserId, () => db.query(`select update_settings(null, null, null, null, null, null, 20)`));
    const settingsRes = await db.query(`select max_discount_percent from app_settings where id = 1`);
    record("max_discount_percent updated to 20 via update_settings (Addendum 12, B4)", Number(settingsRes.rows[0].max_discount_percent) === 20);

    const capMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED996', 'Cap Test Med', 10, 50, 50) returning id`);
    const capMedId = capMedRes.rows[0].id;
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Cap Test Patient', '0305-1234567', 28, 'male', 'Z2', '${doctorUserId}'::uuid, 100)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(`select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${capMedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`),
    );
    const vmRes = await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`);
    const vmId = vmRes.rows[0].id;

    const { threw: overCapThrew, message: overCapMessage } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 25)`)),
    );
    record("dispense_visit rejects a discount above max_discount_percent (25 > 20 cap)", overCapThrew && overCapMessage.includes("VALIDATION_ERROR"), overCapMessage);

    const underCapRes = await asRole(pharmacyUserId, () =>
      db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 20)`),
    );
    record("dispense_visit allows a discount exactly at the cap (20 = 20)", underCapRes.rows.length === 1);

    await asRole(adminUserId, () => db.query(`select update_settings(null, null, null, null, null, null, 100)`));
  }

  // =======================================================================
  // Addendum 12, B2: CHECK pins medicine_total = medicine_subtotal - discount_amount.
  // =======================================================================
  {
    const anyBill = await db.query(`select visit_id from bills limit 1`);
    const { threw } = await expectThrow(() =>
      db.query(`update bills set medicine_total = medicine_total + 999 where visit_id = '${anyBill.rows[0].visit_id}'::uuid`),
    );
    record("bills CHECK rejects medicine_total that doesn't match subtotal - discount (Addendum 12, B2)", threw);
  }

  // =======================================================================
  // Addendum 12, B3: audit_log details for visit_dispensed carry the discount math.
  // =======================================================================
  {
    const res = await db.query(`select details from audit_log where action = 'visit_dispensed' order by created_at desc limit 1`);
    const details = res.rows[0].details;
    const hasAll = ["medicineSubtotal", "discountPercent", "discountAmount", "medicineTotal"].every((k) => k in details);
    record("audit_log visit_dispensed details carry medicineSubtotal/discountPercent/discountAmount/medicineTotal (Addendum 12, B3)", hasAll, JSON.stringify(details));
  }

  // =======================================================================
  // Addendum 12, A2: reminder lifecycle rules at the SQL level.
  // =======================================================================
  {
    // A2b: a pending reminder more than 2h in the past gets cancelled by
    // expire_stale_whatsapp_reminders, not sent.
    const staleVisit = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Stale Reminder Patient', '0306-1234567', 40, 'male', 'ZZ', '${doctorUserId}'::uuid, 100)`),
    );
    const staleVisitId = staleVisit.rows[0].visit_id;
    const staleInsert = await db.query(
      `insert into whatsapp_reminders (visit_id, patient_id, kind, status, scheduled_for) values ('${staleVisitId}'::uuid, '${staleVisit.rows[0].patient_id}'::uuid, '1h', 'pending', now() - interval '3 hours') returning id`,
    );
    const staleId = staleInsert.rows[0].id;
    await db.query(`select expire_stale_whatsapp_reminders()`);
    const staleAfter = await db.query(`select status, error_message from whatsapp_reminders where id = '${staleId}'::uuid`);
    record(
      "expire_stale_whatsapp_reminders cancels a reminder >2h past scheduled_for (Addendum 12, A2b)",
      staleAfter.rows[0].status === "cancelled" && staleAfter.rows[0].error_message === "expired, not sent",
      JSON.stringify(staleAfter.rows[0]),
    );

    // A2c: claim_whatsapp_reminders atomically flips pending -> sending and
    // returns the claimed row; a second claim call does not re-claim it.
    const freshInsert = await db.query(
      `insert into whatsapp_reminders (visit_id, patient_id, kind, status, scheduled_for) values ('${staleVisitId}'::uuid, '${staleVisit.rows[0].patient_id}'::uuid, '24h', 'pending', now() - interval '1 minute') returning id`,
    );
    const freshId = freshInsert.rows[0].id;
    const claim1 = await db.query(`select * from claim_whatsapp_reminders(25)`);
    const claimedIds = claim1.rows.map((r) => r.id);
    record("claim_whatsapp_reminders claims the due pending row and flips it to 'sending'", claimedIds.includes(freshId));
    const afterClaim1 = await db.query(`select status from whatsapp_reminders where id = '${freshId}'::uuid`);
    record("claimed row's status is 'sending' after claim (Addendum 12, A2c)", afterClaim1.rows[0].status === "sending");
    const claim2 = await db.query(`select * from claim_whatsapp_reminders(25)`);
    record("a second claim call does not re-claim the already-claimed row (no double-send)", !claim2.rows.map((r) => r.id).includes(freshId));

    // A row stuck in 'sending' for >15 minutes becomes 'failed', not retried.
    await db.query(`update whatsapp_reminders set claimed_at = now() - interval '20 minutes' where id = '${freshId}'::uuid`);
    await db.query(`select fail_stuck_whatsapp_reminders()`);
    const stuckAfter = await db.query(`select status, error_message from whatsapp_reminders where id = '${freshId}'::uuid`);
    record(
      "fail_stuck_whatsapp_reminders fails a row stuck in 'sending' for >15min (Addendum 12, A2c)",
      stuckAfter.rows[0].status === "failed" && stuckAfter.rows[0].error_message === "stuck, not auto-retried",
      JSON.stringify(stuckAfter.rows[0]),
    );
    // Confirm it is not picked up again by a subsequent claim (no auto-retry).
    const claim3 = await db.query(`select * from claim_whatsapp_reminders(25)`);
    record("a 'failed' row is never re-claimed (no automatic retry)", !claim3.rows.map((r) => r.id).includes(freshId));

    // A2e: claim_whatsapp_reminders respects its limit argument (cap enforcement).
    // Each needs its own visit/patient — unique(visit_id, kind) would otherwise
    // collapse same-visit same-kind inserts down to one row each.
    const manyIds = [];
    for (let i = 0; i < 5; i++) {
      const v = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('Cap Count Patient ${i}', '0300-500000${i}', 33, 'male', 'CapCount', '${doctorUserId}'::uuid, 50)`),
      );
      const r = await db.query(
        `insert into whatsapp_reminders (visit_id, patient_id, kind, status, scheduled_for) values ('${v.rows[0].visit_id}'::uuid, '${v.rows[0].patient_id}'::uuid, '1h', 'pending', now() - interval '1 minute') returning id`,
      );
      manyIds.push(r.rows[0].id);
    }
    const limitedClaim = await db.query(`select * from claim_whatsapp_reminders(2)`);
    const claimedFromBatch = limitedClaim.rows.filter((r) => manyIds.includes(r.id));
    record(
      "claim_whatsapp_reminders(2) claims at most 2 of 5 eligible rows (Addendum 12, A2e cap, checked via the limit arg)",
      limitedClaim.rows.length <= 2 && claimedFromBatch.length <= 2 && claimedFromBatch.length > 0,
      `claimed ${limitedClaim.rows.length} total, ${claimedFromBatch.length} from this batch of 5`,
    );

    // Only admin-only RLS select is allowed — reception/doctor cannot select whatsapp_reminders either.
    const { threw: receptionSelectThrew } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from whatsapp_reminders limit 1`)));
    const receptionSelect = receptionSelectThrew ? { rows: [] } : await asRole(receptionUserId, () => db.query(`select * from whatsapp_reminders limit 1`));
    record("reception cannot SELECT whatsapp_reminders (admin-only RLS, Addendum 12, D)", receptionSelectThrew || receptionSelect.rows.length === 0);
    const { threw: doctorSelectThrew } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from whatsapp_reminders limit 1`)));
    const doctorSelect = doctorSelectThrew ? { rows: [] } : await asRole(doctorUserId, () => db.query(`select * from whatsapp_reminders limit 1`));
    record("doctor cannot SELECT whatsapp_reminders (admin-only RLS, Addendum 12, D)", doctorSelectThrew || doctorSelect.rows.length === 0);
  }

  // =======================================================================
  // pharmacy_patient_view: zero rows for a pharmacy-invisible patient, correct projection otherwise.
  // =======================================================================
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_patient_view where id = '${patientId}'::uuid`));
    const cols = Object.keys(res.rows[0] ?? {});
    const noSensitive = !cols.includes("phone") && !cols.includes("age") && !cols.includes("address") && !cols.includes("gender");
    record("pharmacy_patient_view exposes only id/patient_code/full_name (Addendum 9, correction B)", res.rows.length === 1 && noSensitive, cols.join(","));
  }
  {
    const otherPatient = await createAuthUser(); // reuse as a throwaway patient id source isn't valid; create a real patient with no pharmacy-visible visit
    const freshVisit = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('No Pharmacy Visit', '0303-1234567', 50, 'male', 'X', '${doctorUserId}'::uuid, 500)`),
    );
    const freshPatientId = freshVisit.rows[0].patient_id;
    const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_patient_view where id = '${freshPatientId}'::uuid`));
    record("pharmacy_patient_view returns zero rows for a patient with no pharmacy-visible visit", res.rows.length === 0);
  }
  {
    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`update visits set status = 'in_consultation' where id = '${visitId}'::uuid`)));
    record("a direct UPDATE cannot move a dispensed visit back (BEFORE UPDATE trigger, terminal-state lock)", threw);
  }

  // =======================================================================
  // Ledger CHECKs pinned by type (Addendum 7, correction D).
  // =======================================================================
  {
    const { threw } = await expectThrow(() => db.query(`insert into stock_movements (medicine_id, movement_type, quantity, actor_id) values ('${medicineId}'::uuid, 'adjustment', 0, '${adminUserId}'::uuid)`));
    record("stock_movements CHECK rejects a zero-quantity adjustment", threw);
  }
  {
    const { threw } = await expectThrow(() => db.query(`insert into stock_movements (medicine_id, movement_type, quantity, actor_id) values ('${medicineId}'::uuid, 'sale', 5, '${adminUserId}'::uuid)`));
    record("stock_movements CHECK rejects a positive sale quantity", threw);
  }
  {
    const { threw } = await expectThrow(() => db.query(`insert into stock_movements (medicine_id, movement_type, quantity, actor_id) values ('${medicineId}'::uuid, 'stock_in', -5, '${adminUserId}'::uuid)`));
    record("stock_movements CHECK rejects a negative stock_in quantity", threw);
  }
  {
    const { threw } = await expectThrow(() => db.query(`insert into stock_movements (medicine_id, movement_type, quantity, actor_id) values ('${medicineId}'::uuid, 'adjustment', -5, '${adminUserId}'::uuid)`));
    // adjustment without a reason should fail the CHECK (reason is not null required).
    record("stock_movements CHECK rejects an adjustment with no reason", threw);
  }

  // =======================================================================
  // Column lockdown: a direct UPDATE of stock_on_hand/price_per_unit is rejected.
  // =======================================================================
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`update medicines set stock_on_hand = 999 where id = '${medicineId}'::uuid`)));
    record("direct UPDATE of medicines.stock_on_hand is rejected (column lockdown trigger)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`update medicines set price_per_unit = 1 where id = '${medicineId}'::uuid`)));
    record("direct UPDATE of medicines.price_per_unit is rejected even for admin (column lockdown trigger)", threw);
  }

  // =======================================================================
  // Illegal status transition rejected directly against the table.
  // =======================================================================
  {
    const res2 = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Test Patient', '0301-1234567', 30, 'male', 'X', '${doctorUserId}'::uuid, 500)`),
    );
    const v2 = res2.rows[0].visit_id;
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`update visits set status = 'dispensed' where id = '${v2}'::uuid`)));
    record("illegal transition waiting -> dispensed rejected by BEFORE UPDATE trigger", threw);
  }

  // =======================================================================
  // profiles.username lowercase CHECK.
  // =======================================================================
  {
    const u = await createAuthUser();
    const { threw } = await expectThrow(() => db.query(`insert into profiles (id, username, full_name, role) values ('${u}', 'ADMIN2', 'Test', 'admin')`));
    record("profiles.username CHECK rejects a non-lowercase username", threw);
  }

  // =======================================================================
  // Addendum 12, C1: direct writes to patients/medicines are rejected; the
  // RPC paths (update_patient, admin_update_medicine, admin_create_medicine,
  // autosave_visit_vitals) work for the intended caller.
  // =======================================================================
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`update patients set full_name = 'Hacked' where id = '${patientId}'::uuid`)));
    record("reception cannot UPDATE patients directly anymore (Addendum 12, C1 — must use update_patient RPC)", threw);
  }
  {
    const before = await db.query(`select full_name from patients where id = '${patientId}'::uuid`);
    await asRole(receptionUserId, () => db.query(`select update_patient('${patientId}'::uuid, 'Ahmed Raza Updated')`));
    const after = await db.query(`select full_name from patients where id = '${patientId}'::uuid`);
    record("update_patient RPC successfully renames a patient for reception", after.rows[0].full_name === "Ahmed Raza Updated", `before=${before.rows[0].full_name}, after=${after.rows[0].full_name}`);
  }
  {
    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select update_patient('${patientId}'::uuid, 'Doctor Should Not')`)));
    record("update_patient RPC rejects a doctor caller (FORBIDDEN)", threw);
  }
  {
    const { threw } = await expectThrow(() => db.query(`insert into patients (patient_code, full_name, phone, phone_display, created_by) values ('SMC-999999', 'Bad Phone', '12345', '12345', '${receptionUserId}'::uuid)`));
    record("patients.phone CHECK rejects a non-canonical phone value (Addendum 12, C1)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`update medicines set name = 'Hacked Name' where id = '${medicineId}'::uuid`)));
    record("pharmacy cannot UPDATE medicines directly anymore (Addendum 12, C1 — must use rename_list_item RPC)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select rename_list_item('medicine', '${medicineId}'::uuid, 'Pharmacy Should Not')`)));
    record("rename_list_item RPC still rejects a pharmacy caller for medicines (FORBIDDEN)", threw);
  }
  {
    const before = await db.query(`select name from medicines where id = '${medicineId}'::uuid`);
    await asRole(adminUserId, () => db.query(`select rename_list_item('medicine', '${medicineId}'::uuid, 'Panadol Renamed')`));
    const after = await db.query(`select name from medicines where id = '${medicineId}'::uuid`);
    record("rename_list_item RPC still renames a medicine for admin now that the direct-write policy is gone", after.rows[0].name === "Panadol Renamed", `before=${before.rows[0].name}, after=${after.rows[0].name}`);
  }
  {
    const created = await asRole(adminUserId, () => db.query(`select create_medicine('New Medicine Via RPC', 'Acme', 10, 5)`));
    record("create_medicine RPC still creates a new medicine row now that the direct-insert policy is gone", created.rows.length === 1);
  }
  {
    // autosave_visit_vitals: create a fresh visit in_consultation, confirm the
    // assigned doctor can autosave vitals and a different doctor cannot.
    const v = await asRole(receptionUserId, () => db.query(`select * from register_patient_and_visit('Vitals Test Patient', '0308-1234567', 29, 'male', 'V', '${doctorUserId}'::uuid, 50)`));
    const vId = v.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () => db.query(`select autosave_visit_vitals('${vId}'::uuid, '{"temperatureC": 37.5}'::jsonb)`));
    const after = await db.query(`select vitals from visits where id = '${vId}'::uuid`);
    record("autosave_visit_vitals RPC persists vitals for the assigned doctor", after.rows[0].vitals?.temperatureC === 37.5, JSON.stringify(after.rows[0].vitals));
    const { threw } = await expectThrow(() => asRole(doctor2UserId, () => db.query(`select autosave_visit_vitals('${vId}'::uuid, '{"temperatureC": 99}'::jsonb)`)));
    record("autosave_visit_vitals RPC rejects a different doctor (FORBIDDEN)", threw);
  }

  // =======================================================================
  // Addendum 12, C2: pharmacy_bill_view — no consultation_fee/grand_total;
  // pharmacy has no direct SELECT on bills at all anymore.
  // =======================================================================
  {
    const anyBill = await db.query(`select id from bills limit 1`);
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from bills where id = '${anyBill.rows[0].id}'::uuid`)));
    const res = threw ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select * from bills where id = '${anyBill.rows[0].id}'::uuid`));
    record("pharmacy direct SELECT on bills returns nothing or permission denied (Addendum 12, C2)", threw || res.rows.length === 0, threw ? "threw" : `rows=${res.rows.length}`);

    const viewRes = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_bill_view where id = '${anyBill.rows[0].id}'::uuid`));
    record("pharmacy_bill_view returns the bill for pharmacy", viewRes.rows.length === 1);
    const cols = Object.keys(viewRes.rows[0] ?? {});
    const noMoneyLeak = !cols.includes("consultation_fee") && !cols.includes("grand_total");
    record("pharmacy_bill_view exposes no consultation_fee/grand_total (Addendum 12, C2)", noMoneyLeak, cols.join(","));

    const { threw: billItemsThrew, message: billItemsMessage } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from bill_items where bill_id = '${anyBill.rows[0].id}'::uuid`)),
    );
    record(
      "pharmacy can still read bill_items directly after bills_select excludes pharmacy (own policy, not a bills subquery)",
      !billItemsThrew,
      billItemsThrew ? billItemsMessage : "no error",
    );
  }

  // =======================================================================
  // Addendum 13, item 1: role-simulated pharmacy flow, end to end, as the
  // pharmacy role itself — proves the is_pharmacy_visible_visit() fix (the
  // visit_medicines_select_pharmacy_scoped regression from migration 0017)
  // and that pharmacy gets zero rows from every other medical child table.
  // =======================================================================
  {
    const symptomRes = await db.query(`insert into symptoms (code, name) values ('SYM001', 'Fever') returning id`);
    const symptomId = symptomRes.rows[0].id;
    const diagnosisRes = await db.query(`insert into diagnoses (code, name) values ('DX001', 'Viral fever') returning id`);
    const diagnosisId = diagnosisRes.rows[0].id;
    const pMedRes = await db.query(
      `insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED013', 'Augmentin', 10, 50, 100) returning id`,
    );
    const pMedId = pMedRes.rows[0].id;

    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Pharmacy Flow Patient', '0307-1234567', 29, 'female', 'G-9, Islamabad', '${doctorUserId}'::uuid, 600)`),
    );
    const pVisitId = visitRes.rows[0].visit_id;
    const pPatientId = visitRes.rows[0].patient_id;

    // --- status = waiting: pharmacy sees zero rows everywhere, including visit_medicines (none exist yet). ---
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from visit_medicines where visit_id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy sees zero visit_medicines rows while visit is 'waiting'", res.rows.length === 0);
    }

    await asRole(doctorUserId, () => db.query(`select start_consultation('${pVisitId}'::uuid)`));

    // --- status = in_consultation: still zero visit_medicines rows (none added yet), and zero on every other child table. ---
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from visit_medicines where visit_id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy sees zero visit_medicines rows while visit is 'in_consultation'", res.rows.length === 0);
    }

    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${pVisitId}'::uuid, '{"bp": "120/80"}'::jsonb, array['${symptomId}']::uuid[], array['${diagnosisId}']::uuid[], '{}'::uuid[], '[{"medicineId": "${pMedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`,
      ),
    );

    // --- status = prescribed: pharmacy now sees the visit_medicines row for this visit. ---
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from visit_medicines where visit_id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy sees visit_medicines rows once visit is 'prescribed' (is_pharmacy_visible_visit fix)", res.rows.length === 1, JSON.stringify(res.rows));
    }

    // --- pharmacy gets zero rows from every other medical/identity table, by role, not by view. ---
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from visit_symptoms where visit_id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy gets zero rows directly from visit_symptoms", res.rows.length === 0);
    }
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from visit_diagnoses where visit_id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy gets zero rows directly from visit_diagnoses", res.rows.length === 0);
    }
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from visit_tests where visit_id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy gets zero rows directly from visit_tests", res.rows.length === 0);
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${pVisitId}'::uuid`)));
      const res = threw ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy gets zero rows (or denied) directly from visits", threw || res.rows.length === 0);
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from patients where id = '${pPatientId}'::uuid`)));
      const res = threw ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select * from patients where id = '${pPatientId}'::uuid`));
      record("item 1d: pharmacy gets zero rows (or denied) directly from patients", threw || res.rows.length === 0);
    }

    // --- finalize charges, read the queue via pharmacy_visit_view, dispense, read the bill via pharmacy_bill_view. ---
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${pVisitId}'::uuid)`));
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_visit_view where id = '${pVisitId}'::uuid`));
      record("item 1d: pharmacy reads the queue via pharmacy_visit_view", res.rows.length === 1);
    }
    let pBillId;
    {
      const vmRes = await asRole(pharmacyUserId, () => db.query(`select id from visit_medicines where visit_id = '${pVisitId}'::uuid`));
      const vmId = vmRes.rows[0].id;
      const dispenseRes = await asRole(pharmacyUserId, () =>
        db.query(`select * from dispense_visit('${pVisitId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb)`),
      );
      record("item 1d: pharmacy calls dispense_visit successfully", dispenseRes.rows.length === 1, JSON.stringify(dispenseRes.rows[0]));
      pBillId = dispenseRes.rows[0].bill_id;
    }
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_bill_view where id = '${pBillId}'::uuid`));
      record("item 1d: pharmacy reads the resulting bill via pharmacy_bill_view", res.rows.length === 1);
    }
  }

  // =======================================================================
  // Addendum 12, C3: Realtime — visits is a member of the real
  // supabase_realtime publication (the only one Realtime's Postgres Changes
  // feature reads per the official docs), and the old non-functional custom
  // publication is gone.
  // =======================================================================
  {
    const pubExists = await db.query(`select 1 from pg_publication where pubname = 'supabase_realtime'`);
    if (pubExists.rows.length === 0) {
      // supabase_realtime is created automatically by the Supabase platform
      // and does not exist on local PGlite at all — nothing to check here;
      // the migration's own `do $$ ... $$` block already logged a NOTICE and
      // skipped the ADD TABLE call for exactly this reason.
      record("visits would be added to supabase_realtime if that publication existed (it doesn't on local PGlite, as expected)", true);
    } else {
      const res = await db.query(`select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'visits'`);
      record("visits is a member of the real supabase_realtime publication (Addendum 12, C3)", res.rows.length === 1);
    }
  }
  {
    const res = await db.query(`select 1 from pg_publication where pubname = 'supabase_realtime_visits'`);
    record("the old non-functional supabase_realtime_visits publication no longer exists (Addendum 12, C3)", res.rows.length === 0);
  }

  // =======================================================================
  // Phone normalizer parity: normalize_pk_phone() (SQL) vs normalizePkPhone() (TS).
  // Catches drift between the two implementations over time.
  // =======================================================================
  for (const { input, expected } of PHONE_FIXTURES) {
    const res = await db.query(`select normalize_pk_phone($1) as result`, [input]);
    const sqlResult = res.rows[0].result;
    record(`normalize_pk_phone("${input}") matches TS (expected ${expected})`, sqlResult === expected, `got ${sqlResult}`);
  }

  console.log(`\n${passCount} passed, ${failCount} failed, ${passCount + failCount} total.`);
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Harness error:", err);
  process.exit(1);
});
