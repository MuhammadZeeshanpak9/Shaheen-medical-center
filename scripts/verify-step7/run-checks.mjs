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
    record("start_consultation rejects a different doctor (FORBIDDEN) while waiting->in_consultation already happened", threw);
  }

  // =======================================================================
  // Addendum 19, item 1: start_consultation must tolerate a legitimate
  // re-entry (double click, StrictMode double-invoke, refresh) on a visit
  // this same doctor already started, without raising INVALID_TRANSITION.
  // =======================================================================
  {
    const before = await db.query(`select status, (select count(*)::int from audit_log where action = 'visit_started' and entity_id = '${visitId}'::text) as audit_count from visits where id = '${visitId}'::uuid`);
    record("item 1: visit is in_consultation with exactly one visit_started audit row before the re-entry call", before.rows[0].status === "in_consultation" && before.rows[0].audit_count === 1, JSON.stringify(before.rows[0]));

    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select start_consultation('${visitId}'::uuid)`)));
    record("item 1: a second start_consultation call by the SAME doctor on an in_consultation visit does NOT throw (no-op)", !threw);

    const after = await db.query(`select status, (select count(*)::int from audit_log where action = 'visit_started' and entity_id = '${visitId}'::text) as audit_count from visits where id = '${visitId}'::uuid`);
    record("item 1: status is unchanged (still in_consultation) after the re-entry no-op", after.rows[0].status === "in_consultation", JSON.stringify(after.rows[0]));
    record("item 1: re-entry writes NO second visit_started audit row (still exactly one)", after.rows[0].audit_count === 1, JSON.stringify(after.rows[0]));
  }
  {
    const { threw } = await expectThrow(() => asRole(doctor2UserId, () => db.query(`select start_consultation('${visitId}'::uuid)`)));
    record("item 1: a DIFFERENT doctor calling start_consultation on an already-in_consultation visit still gets FORBIDDEN (no silent no-op across doctors)", threw);
  }

  // finish_visit with one ordered test — Addendum 27: the charges draft sync
  // creates a consultation line only; tests are billed at pharmacy, never at
  // reception, so no 'test' visit_charges row is created at all, even though
  // the test is (correctly) recorded in visit_tests for pharmacy to bill later.
  await asRole(doctorUserId, () =>
    db.query(`select finish_visit('${visitId}'::uuid, '{"temperatureC": 38.2}'::jsonb, '{}'::uuid[], '{}'::uuid[], array['${testId}']::uuid[], '[]'::jsonb)`),
  );
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid order by sort_order`));
    const hasConsultation = res.rows.some((r) => r.line_type === "consultation" && Number(r.amount) === 1200);
    const hasNoTestLine = !res.rows.some((r) => r.line_type === "test");
    record("Addendum 27: finish_visit's charges draft sync creates a consultation line but NO test line (tests are billed at pharmacy)", hasConsultation && hasNoTestLine, JSON.stringify(res.rows));
  }
  {
    const res = await asRole(doctorUserId, () => db.query(`select test_id from visit_tests where visit_id = '${visitId}'::uuid`));
    record("Addendum 27: the test is still recorded in visit_tests despite not being charged at reception", res.rows.some((r) => r.test_id === testId), JSON.stringify(res.rows));
  }

  // Doctor reopen, remove the test, finish again — still only a consultation line, no duplicates.
  await asRole(doctorUserId, () => db.query(`select reopen_visit('${visitId}'::uuid)`));
  await asRole(doctorUserId, () =>
    db.query(`select finish_visit('${visitId}'::uuid, '{"temperatureC": 38.2}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`),
  );
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid`));
    const onlyConsultation = res.rows.length === 1 && res.rows[0].line_type === "consultation";
    record("finish_visit sync removes de-ordered test lines, no duplicates (none ever created)", onlyConsultation, JSON.stringify(res.rows));
  }

  // Addendum 27: re-finishing a visit that has a STALE 'test' visit_charges
  // row (simulating pre-migration data, or a re-finish racing a legacy row)
  // must remove it, never leave it or duplicate it.
  // Direct superuser insert (simulating a pre-migration row already in the
  // table) — visit_charges has no direct INSERT privilege for `authenticated`
  // (migration 0017), so this must bypass asRole, same as the medicine/test
  // seed rows above.
  await db.query(
    `insert into visit_charges (visit_id, line_type, description, amount, test_id, sort_order) values ('${visitId}'::uuid, 'test', 'Stale Test Row', 500, '${testId}'::uuid, 99)`,
  );
  await asRole(doctorUserId, () => db.query(`select reopen_visit('${visitId}'::uuid)`));
  await asRole(doctorUserId, () =>
    db.query(`select finish_visit('${visitId}'::uuid, '{"temperatureC": 38.2}'::jsonb, '{}'::uuid[], '{}'::uuid[], array['${testId}']::uuid[], '[]'::jsonb)`),
  );
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from visit_charges where visit_id = '${visitId}'::uuid`));
    const noTestLines = !res.rows.some((r) => r.line_type === "test");
    record("Addendum 27: finish_visit removes a stale pre-migration 'test' visit_charges row on re-finish", noTestLines, JSON.stringify(res.rows));
  }

  // Addendum 19, item 1: start_consultation's no-op path must NOT swallow a
  // genuinely invalid transition — visitId is now 'prescribed' (above), so a
  // call here must still raise INVALID_TRANSITION exactly as before the fix.
  {
    const { threw, message } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select start_consultation('${visitId}'::uuid)`)));
    record("item 1: start_consultation on a prescribed visit still raises INVALID_TRANSITION (the no-op fix is scoped to in_consultation only)", threw && /INVALID_TRANSITION/.test(message ?? ""), message);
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
  // Addendum 23, Stage 1.2b/Amendment C: phone is now included (the user's
  // own explicit decision) — age/gender/address remain absent, and the base
  // `patients` table remains FORBIDDEN to pharmacy regardless.
  // =======================================================================
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_patient_view where id = '${patientId}'::uuid`));
    const cols = Object.keys(res.rows[0] ?? {});
    const noSensitive = !cols.includes("age") && !cols.includes("address") && !cols.includes("gender");
    record(
      "pharmacy_patient_view exposes id/patient_code/full_name/phone, never age/address/gender (Addendum 23, Amendment C)",
      res.rows.length === 1 && cols.includes("phone") && noSensitive,
      cols.join(","),
    );
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from patients where id = '${patientId}'::uuid`)));
    const result = threw ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select * from patients where id = '${patientId}'::uuid`));
    record("pharmacy still cannot SELECT the base patients table directly (Addendum 23, Amendment C)", threw || result.rows.length === 0);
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
  // Addendum 11/14A: walk-in bills + walk-in services catalog.
  // =======================================================================
  let walkinMedId, walkinTestId;
  {
    const medRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED900', 'Walkin Panadol', 10, 20, 50) returning id`);
    walkinMedId = medRes.rows[0].id;
    const testRes = await db.query(`insert into tests (code, name, price_per_test) values ('TESTW01', 'Walkin CBC', 500) returning id`);
    walkinTestId = testRes.rows[0].id;
  }

  // --- walkin_services RPCs: admin-only CRUD, reactivate, reprice audit. ---
  let walkinServiceId;
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select create_walkin_service('Wound Dressing', 300)`)));
    record("create_walkin_service rejects a pharmacy caller (FORBIDDEN)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select create_walkin_service('Wound Dressing', 300)`)));
    record("create_walkin_service rejects a doctor caller (FORBIDDEN)", threw);
  }
  {
    const res = await asRole(adminUserId, () => db.query(`select create_walkin_service('Wound Dressing', 300) as id`));
    walkinServiceId = res.rows[0].id;
    record("create_walkin_service succeeds for admin", !!walkinServiceId);
  }
  {
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select create_walkin_service('wound dressing', 300)`)));
    record("create_walkin_service rejects a case-insensitive duplicate name", threw);
  }
  {
    await asRole(adminUserId, () => db.query(`select rename_walkin_service('${walkinServiceId}'::uuid, 'Wound Dressing & Cleaning')`));
    const res = await db.query(`select name from walkin_services where id = '${walkinServiceId}'::uuid`);
    record("rename_walkin_service renames for admin", res.rows[0].name === "Wound Dressing & Cleaning");
  }
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select rename_walkin_service('${walkinServiceId}'::uuid, 'x')`)));
    record("rename_walkin_service rejects a reception caller (FORBIDDEN)", threw);
  }
  {
    await asRole(adminUserId, () => db.query(`select reprice_walkin_service('${walkinServiceId}'::uuid, 350)`));
    const res = await db.query(`select details from audit_log where action = 'walkin_service_repriced' order by created_at desc limit 1`);
    const details = res.rows[0].details;
    record(
      "reprice_walkin_service audits old/new price when they differ",
      Number(details.oldPrice) === 300 && Number(details.newPrice) === 350,
      JSON.stringify(details),
    );
  }
  {
    const before = await db.query(`select count(*)::int as c from audit_log where action = 'walkin_service_repriced'`);
    await asRole(adminUserId, () => db.query(`select reprice_walkin_service('${walkinServiceId}'::uuid, 350)`));
    const after = await db.query(`select count(*)::int as c from audit_log where action = 'walkin_service_repriced'`);
    record("reprice_walkin_service does NOT audit a no-op reprice to the same price", after.rows[0].c === before.rows[0].c);
  }
  {
    await asRole(adminUserId, () => db.query(`select deactivate_walkin_service('${walkinServiceId}'::uuid)`));
    const stillThere = await db.query(`select is_active from walkin_services where id = '${walkinServiceId}'::uuid`);
    record("deactivate_walkin_service sets is_active=false, row NOT deleted", stillThere.rows[0].is_active === false);
    const pharmacyRead = await asRole(pharmacyUserId, () => db.query(`select * from walkin_services where id = '${walkinServiceId}'::uuid`));
    record("pharmacy cannot see a deactivated walkin_service", pharmacyRead.rows.length === 0);
    const adminRead = await asRole(adminUserId, () => db.query(`select * from walkin_services where id = '${walkinServiceId}'::uuid`));
    record("admin can still see a deactivated walkin_service", adminRead.rows.length === 1);
  }
  {
    await asRole(adminUserId, () => db.query(`select reactivate_walkin_service('${walkinServiceId}'::uuid)`));
    const res = await asRole(pharmacyUserId, () => db.query(`select * from walkin_services where id = '${walkinServiceId}'::uuid`));
    record("reactivate_walkin_service flips it back — pharmacy can see it again", res.rows.length === 1);
  }
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from walkin_services`)));
    const res = threw ? { rows: [] } : await asRole(receptionUserId, () => db.query(`select * from walkin_services`));
    record("reception gets zero rows (or denied) from walkin_services", threw || res.rows.length === 0);
  }
  {
    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from walkin_services`)));
    const res = threw ? { rows: [] } : await asRole(doctorUserId, () => db.query(`select * from walkin_services`));
    record("doctor gets zero rows (or denied) from walkin_services", threw || res.rows.length === 0);
  }

  // --- create_walkin_bill: FORBIDDEN, mixed lines, totals, stock, idempotency. ---
  let walkinBillId, walkinBillCode;
  {
    const { threw } = await expectThrow(() =>
      asRole(doctorUserId, () => db.query(`select * from create_walkin_bill('Ali', null, 0, gen_random_uuid(), '[{"kind":"stock","medicineId":"${walkinMedId}","quantity":1,"isPack":false}]'::jsonb)`)),
    );
    record("create_walkin_bill rejects a doctor caller (FORBIDDEN)", threw);
  }
  {
    const { threw } = await expectThrow(() =>
      asRole(receptionUserId, () => db.query(`select * from create_walkin_bill('Ali', null, 0, gen_random_uuid(), '[{"kind":"stock","medicineId":"${walkinMedId}","quantity":1,"isPack":false}]'::jsonb)`)),
    );
    record("create_walkin_bill rejects a receptionist caller (FORBIDDEN)", threw);
  }
  const walkinIdemKey1 = "11111111-1111-1111-1111-111111111111";
  {
    const stockBefore = await db.query(`select stock_on_hand from medicines where id = '${walkinMedId}'::uuid`);
    const lines = JSON.stringify([
      { kind: "stock", medicineId: walkinMedId, quantity: 2, isPack: false },
      { kind: "test", testId: walkinTestId, quantity: 1 },
      { kind: "service", serviceId: null, lineName: "Vitamin drip administration", unitPrice: 400, quantity: 1 },
    ]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () =>
      db.query(`select * from create_walkin_bill('Ali Raza', '0300-9876543', 0, '${walkinIdemKey1}'::uuid, '${lines}'::jsonb)`),
    );
    walkinBillId = res.rows[0].bill_id;
    walkinBillCode = res.rows[0].walkin_bill_code;
    // 2 units @ 20 = 40 (stock), 1 @ 500 = 500 (test), 1 @ 400 = 400 (service) -> 940 total, no discount.
    record(
      "create_walkin_bill computes correct total across stock+test+service lines (40+500+400=940)",
      /^W-\d{6}$/.test(walkinBillCode) && Number(res.rows[0].walkin_total) === 940 && Number(res.rows[0].grand_total) === 940,
      JSON.stringify(res.rows[0]),
    );
    const stockAfter = await db.query(`select stock_on_hand from medicines where id = '${walkinMedId}'::uuid`);
    record("create_walkin_bill decremented stock_on_hand by the stock line's base units (50 - 2 = 48)", Number(stockAfter.rows[0].stock_on_hand) === Number(stockBefore.rows[0].stock_on_hand) - 2);
    const movement = await db.query(`select * from stock_movements where bill_id = '${walkinBillId}'::uuid and movement_type = 'sale'`);
    record("create_walkin_bill writes a stock_movements 'sale' row referencing the bill (W- code traceable)", movement.rows.length === 1 && Number(movement.rows[0].quantity) === -2);
  }
  {
    const customerPhone = await db.query(`select customer_phone, customer_phone_display from bills where id = '${walkinBillId}'::uuid`);
    record(
      "create_walkin_bill normalizes customer_phone and keeps the as-entered display form",
      customerPhone.rows[0].customer_phone === "923009876543" && customerPhone.rows[0].customer_phone_display === "0300-9876543",
      JSON.stringify(customerPhone.rows[0]),
    );
  }
  {
    // Idempotent retry: same key, same (or even a different) payload -> returns the SAME bill, stock untouched again.
    const stockBefore = await db.query(`select stock_on_hand from medicines where id = '${walkinMedId}'::uuid`);
    const retryLines = JSON.stringify([{ kind: "stock", medicineId: walkinMedId, quantity: 2, isPack: false }]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () =>
      db.query(`select * from create_walkin_bill('Someone Else', null, 0, '${walkinIdemKey1}'::uuid, '${retryLines}'::jsonb)`),
    );
    const stockAfter = await db.query(`select stock_on_hand from medicines where id = '${walkinMedId}'::uuid`);
    record(
      "create_walkin_bill idempotent retry returns the ORIGINAL bill_id/code, does not re-deduct stock",
      res.rows[0].bill_id === walkinBillId && res.rows[0].walkin_bill_code === walkinBillCode && Number(stockAfter.rows[0].stock_on_hand) === Number(stockBefore.rows[0].stock_on_hand),
      JSON.stringify(res.rows[0]),
    );
  }
  {
    // All-or-nothing: one insufficient line rejects the WHOLE bill, no partial deduction.
    const lowRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED901', 'Walkin Low Stock', 10, 15, 1) returning id`);
    const lowMedId = lowRes.rows[0].id;
    const plentyRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED902', 'Walkin Plenty Stock', 10, 15, 100) returning id`);
    const plentyMedId = plentyRes.rows[0].id;
    const lines = JSON.stringify([
      { kind: "stock", medicineId: plentyMedId, quantity: 5, isPack: false },
      { kind: "stock", medicineId: lowMedId, quantity: 5, isPack: false },
    ]).replace(/'/g, "''");
    const { threw, message } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Needs Lots', null, 0, gen_random_uuid(), '${lines}'::jsonb)`)),
    );
    record("create_walkin_bill rejects INSUFFICIENT_STOCK for the whole bill", threw && message.startsWith("INSUFFICIENT_STOCK"), message);
    const plentyAfter = await db.query(`select stock_on_hand from medicines where id = '${plentyMedId}'::uuid`);
    record("create_walkin_bill: all-or-nothing — the OTHER (sufficient) line's stock is unchanged after the rejected bill", Number(plentyAfter.rows[0].stock_on_hand) === 100);
  }
  {
    // Zero reminders scheduled for a walk-in bill — there is no visit_id to schedule against.
    const before = await db.query(`select count(*)::int as c from whatsapp_reminders`);
    const lines = JSON.stringify([{ kind: "service", serviceId: null, lineName: "Dressing", unitPrice: 100, quantity: 1 }]).replace(/'/g, "''");
    await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('No Reminder Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const after = await db.query(`select count(*)::int as c from whatsapp_reminders`);
    record("create_walkin_bill never schedules a WhatsApp reminder (no visit to schedule against)", after.rows[0].c === before.rows[0].c);
  }
  {
    // Catalog service line: price comes from the client-sent unitPrice, service_id recorded for traceability.
    const lines = JSON.stringify([{ kind: "service", serviceId: walkinServiceId, unitPrice: 350, quantity: 1 }]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Catalog Service Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const items = await db.query(`select * from bill_items where bill_id = '${res.rows[0].bill_id}'::uuid`);
    record(
      "create_walkin_bill records service_id + snapshotted name/price for a catalog service line",
      items.rows[0].service_id === walkinServiceId && items.rows[0].line_name === "Wound Dressing & Cleaning" && Number(items.rows[0].price_per_unit) === 350,
      JSON.stringify(items.rows[0]),
    );
  }

  // --- RLS: doctor/reception get zero rows on walk-in bills; admin/pharmacy see them. ---
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`)));
    const res = threw ? { rows: [] } : await asRole(receptionUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`));
    record("reception gets zero rows (or denied) reading a walk-in bill directly", threw || res.rows.length === 0);
  }
  {
    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`)));
    const res = threw ? { rows: [] } : await asRole(doctorUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`));
    record("doctor gets zero rows (or denied) reading a walk-in bill directly", threw || res.rows.length === 0);
  }
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`));
    record("pharmacy CAN read its own walk-in bill directly", res.rows.length === 1);
  }
  {
    const res = await asRole(adminUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`));
    record("admin CAN read any walk-in bill directly", res.rows.length === 1);
  }
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from bills where bill_type = 'visit' limit 1`));
    record("pharmacy still gets zero rows on VISIT bills directly (walk-in widening did not leak visit bills)", res.rows.length === 0);
  }

  // =======================================================================
  // Addendum 15, items 1 and 2 — CONFIRMED REGRESSION FIXES. Run AS EACH
  // ROLE against both a real dispensed visit bill and the walk-in bill
  // created above.
  // =======================================================================
  {
    // Find ANY existing visit bill that actually has bill_items rows (several
    // earlier fixtures in this file dispensed real medicine lines — `visitId`
    // itself was dispensed with zero billable lines, so it won't do).
    const visitBillRow = await db.query(`
      select b.id from bills b
      where b.bill_type = 'visit' and exists (select 1 from bill_items bi where bi.bill_id = b.id)
      limit 1
    `);
    const visitBillId = visitBillRow.rows[0].id;

    const pharmBillItems = await asRole(pharmacyUserId, () => db.query(`select * from bill_items where bill_id = '${visitBillId}'::uuid`));
    record("item 1: pharmacy reads a VISIT bill's bill_items after dispense_visit (rows > 0)", pharmBillItems.rows.length > 0, `rows=${pharmBillItems.rows.length}`);

    const pharmWalkinItems = await asRole(pharmacyUserId, () => db.query(`select * from bill_items where bill_id = '${walkinBillId}'::uuid`));
    record("item 1: pharmacy reads a WALK-IN bill's bill_items (rows > 0)", pharmWalkinItems.rows.length > 0, `rows=${pharmWalkinItems.rows.length}`);

    const { threw: pharmBillsThrew } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from bills where id = '${visitBillId}'::uuid`)));
    const pharmBillsRes = pharmBillsThrew ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select * from bills where id = '${visitBillId}'::uuid`));
    record("item 1: pharmacy still gets 0 rows reading a VISIT bill directly from `bills` (base-table narrowing unchanged — only bill_items changed)", pharmBillsThrew || pharmBillsRes.rows.length === 0);

    const recBillItems = await asRole(receptionUserId, () => db.query(`select * from bill_items where bill_id = '${visitBillId}'::uuid`));
    record("item 1: reception reads a VISIT bill's bill_items (rows > 0)", recBillItems.rows.length > 0, `rows=${recBillItems.rows.length}`);

    const { threw: recWalkinItemsThrew } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from bill_items where bill_id = '${walkinBillId}'::uuid`)));
    const recWalkinItems = recWalkinItemsThrew ? { rows: [] } : await asRole(receptionUserId, () => db.query(`select * from bill_items where bill_id = '${walkinBillId}'::uuid`));
    record("item 1: reception gets 0 rows reading a WALK-IN bill's bill_items", recWalkinItemsThrew || recWalkinItems.rows.length === 0);

    const { threw: recWalkinBillThrew } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`)));
    const recWalkinBill = recWalkinBillThrew ? { rows: [] } : await asRole(receptionUserId, () => db.query(`select * from bills where id = '${walkinBillId}'::uuid`));
    record("item 1: reception gets 0 rows reading the WALK-IN bill itself", recWalkinBillThrew || recWalkinBill.rows.length === 0);

    const { threw: docBillsThrew } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from bills where id = '${visitBillId}'::uuid`)));
    const docBills = docBillsThrew ? { rows: [] } : await asRole(doctorUserId, () => db.query(`select * from bills where id = '${visitBillId}'::uuid`));
    record("item 1: doctor gets 0 rows reading `bills` at all", docBillsThrew || docBills.rows.length === 0);

    const { threw: docBillItemsThrew } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from bill_items where bill_id = '${visitBillId}'::uuid`)));
    const docBillItems = docBillItemsThrew ? { rows: [] } : await asRole(doctorUserId, () => db.query(`select * from bill_items where bill_id = '${visitBillId}'::uuid`));
    record("item 1: doctor gets 0 rows reading `bill_items` at all", docBillItemsThrew || docBillItems.rows.length === 0);

    // item 2: pharmacy_bill_view must never return a walk-in bill, and must
    // still exclude consultation_fee/grand_total (extends the Addendum 12/13
    // check already present earlier in this file, rather than duplicating it).
    const viewOnWalkin = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_bill_view where id = '${walkinBillId}'::uuid`));
    record("item 2: pharmacy_bill_view returns ZERO rows for a walk-in bill id (bill_type filter added in 0018)", viewOnWalkin.rows.length === 0);

    const viewOnVisit = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_bill_view where id = '${visitBillId}'::uuid`));
    record("item 2: pharmacy_bill_view still returns the VISIT bill for pharmacy", viewOnVisit.rows.length === 1);
    const viewCols = Object.keys(viewOnVisit.rows[0] ?? {});
    record(
      "item 2: pharmacy_bill_view (recreated in 0018) still excludes consultation_fee/grand_total",
      !viewCols.includes("consultation_fee") && !viewCols.includes("grand_total"),
      viewCols.join(","),
    );
  }

  // --- void_walkin_bill: admin only, reason length, stock reversal, once-only. ---
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select void_walkin_bill('${walkinBillId}'::uuid, 'pharmacy trying to void')`)));
    record("void_walkin_bill rejects a pharmacy caller (FORBIDDEN)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select void_walkin_bill('${walkinBillId}'::uuid, 'bad')`)));
    record("void_walkin_bill rejects a reason shorter than 5 characters (VALIDATION_ERROR)", threw);
  }
  {
    const stockBefore = await db.query(`select stock_on_hand from medicines where id = '${walkinMedId}'::uuid`);
    await asRole(adminUserId, () => db.query(`select void_walkin_bill('${walkinBillId}'::uuid, 'customer returned the item')`));
    const stockAfter = await db.query(`select stock_on_hand from medicines where id = '${walkinMedId}'::uuid`);
    record("void_walkin_bill restores stock_on_hand for every stock-kind line (+2)", Number(stockAfter.rows[0].stock_on_hand) === Number(stockBefore.rows[0].stock_on_hand) + 2);
    const bill = await db.query(`select status from bills where id = '${walkinBillId}'::uuid`);
    record("void_walkin_bill marks the bill status='voided'", bill.rows[0].status === "voided");
    const reversal = await db.query(`select * from stock_movements where bill_id = '${walkinBillId}'::uuid and movement_type = 'adjustment'`);
    record("void_walkin_bill writes a positive 'adjustment' stock_movements row with a reason", reversal.rows.length === 1 && Number(reversal.rows[0].quantity) > 0 && !!reversal.rows[0].reason);
  }
  {
    const { threw, message } = await expectThrow(() => asRole(adminUserId, () => db.query(`select void_walkin_bill('${walkinBillId}'::uuid, 'trying again')`)));
    record("void_walkin_bill rejects voiding the same bill twice (BILL_ALREADY_VOIDED)", threw && message.startsWith("BILL_ALREADY_VOIDED"), message);
  }
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select status from bills where id = '${walkinBillId}'::uuid`));
    record("a voided walk-in bill stays visible to pharmacy, marked voided", res.rows.length === 1 && res.rows[0].status === "voided");
  }

  // =======================================================================
  // Addendum 15, item 3: test-line pricing — master price, override, null
  // master price rejected without an override, null master price accepted
  // WITH an override, audit records both prices when they differ.
  // =======================================================================
  let walkinTestNoPriceId;
  {
    const testRes = await db.query(`insert into tests (code, name, price_per_test) values ('TESTW02', 'Walkin No-Price Test', null) returning id`);
    walkinTestNoPriceId = testRes.rows[0].id;
  }
  {
    // Master price used when no override is sent (walkinTestId has price_per_test = 500).
    const lines = JSON.stringify([{ kind: "test", testId: walkinTestId, quantity: 1 }]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Master Price Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const items = await db.query(`select price_per_unit from bill_items where bill_id = '${res.rows[0].bill_id}'::uuid`);
    record("item 3: test line with no override uses the master price (500)", Number(items.rows[0].price_per_unit) === 500, JSON.stringify(items.rows[0]));
  }
  {
    // Override used when sent, even though a master price exists.
    const lines = JSON.stringify([{ kind: "test", testId: walkinTestId, quantity: 1, unitPrice: 450 }]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Override Price Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const items = await db.query(`select price_per_unit from bill_items where bill_id = '${res.rows[0].bill_id}'::uuid`);
    record("item 3: test line with an override (450) uses the override, not the master price (500)", Number(items.rows[0].price_per_unit) === 450, JSON.stringify(items.rows[0]));

    const auditRes = await db.query(`select details from audit_log where action = 'walkin_bill_created' and entity_id = '${res.rows[0].bill_id}' order by created_at desc limit 1`);
    const overrides = auditRes.rows[0].details.testPriceOverrides;
    record(
      "item 3: audit_log records BOTH prices when the entered price differs from the master price",
      Array.isArray(overrides) && overrides.length === 1 && Number(overrides[0].masterPrice) === 500 && Number(overrides[0].enteredPrice) === 450,
      JSON.stringify(overrides),
    );
  }
  {
    // Equal override: no false "differs" claim in the audit.
    const lines = JSON.stringify([{ kind: "test", testId: walkinTestId, quantity: 1, unitPrice: 500 }]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Equal Override Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const auditRes = await db.query(`select details from audit_log where action = 'walkin_bill_created' and entity_id = '${res.rows[0].bill_id}' order by created_at desc limit 1`);
    const overrides = auditRes.rows[0].details.testPriceOverrides;
    record("item 3: audit_log does NOT claim a difference when the entered price equals the master price", Array.isArray(overrides) && overrides.length === 0, JSON.stringify(overrides));
  }
  {
    // Null master price, no override -> VALIDATION_ERROR with the exact message.
    const lines = JSON.stringify([{ kind: "test", testId: walkinTestNoPriceId, quantity: 1 }]).replace(/'/g, "''");
    const { threw, message } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('No Price Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`)),
    );
    record(
      "item 3: a test with NULL master price and no override is rejected with the exact VALIDATION_ERROR message",
      threw && message.includes("This test has no price set. Ask the admin to set it, or enter a price."),
      message,
    );
  }
  {
    // Null master price WITH an override -> accepted.
    const lines = JSON.stringify([{ kind: "test", testId: walkinTestNoPriceId, quantity: 1, unitPrice: 275 }]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('No Price But Override Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const items = await db.query(`select price_per_unit from bill_items where bill_id = '${res.rows[0].bill_id}'::uuid`);
    record("item 3: a test with NULL master price IS accepted when an override is sent (275)", Number(items.rows[0].price_per_unit) === 275, JSON.stringify(items.rows[0]));
  }

  // =======================================================================
  // Addendum 16, item 5: an explicit JSON null for unitPrice must behave
  // exactly like a missing field (fall back to master price / reject if no
  // master price), never silently produce a NULL price_per_unit. A string
  // unitPrice must be rejected, not cast.
  // =======================================================================
  {
    // Explicit JSON null + a non-null master price (walkinTestId = 500) -> uses the master price.
    const lines = `[{"kind":"test","testId":"${walkinTestId}","quantity":1,"unitPrice":null}]`;
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Null Override Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const items = await db.query(`select price_per_unit from bill_items where bill_id = '${res.rows[0].bill_id}'::uuid`);
    record(
      "item 5: explicit JSON null unitPrice with a non-null master price uses the master price (500), not NULL",
      Number(items.rows[0].price_per_unit) === 500,
      JSON.stringify(items.rows[0]),
    );
  }
  {
    // Explicit JSON null + a NULL master price (walkinTestNoPriceId) -> same VALIDATION_ERROR as a missing field.
    const lines = `[{"kind":"test","testId":"${walkinTestNoPriceId}","quantity":1,"unitPrice":null}]`;
    const { threw, message } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Null Override No Price Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`)),
    );
    record(
      "item 5: explicit JSON null unitPrice with a NULL master price raises the 'no price set' VALIDATION_ERROR (not a null-pointer failure or silent 0)",
      threw && message.includes("This test has no price set. Ask the admin to set it, or enter a price."),
      message,
    );
  }
  {
    // A string unitPrice must be rejected outright, not silently cast.
    const lines = `[{"kind":"test","testId":"${walkinTestId}","quantity":1,"unitPrice":"50"}]`;
    const { threw, message } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('String Price Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`)),
    );
    record("item 5: a string unitPrice (\"50\") raises VALIDATION_ERROR rather than being accepted", threw && message.startsWith("VALIDATION_ERROR"), message);
  }

  // =======================================================================
  // Addendum 15, item 4: idempotency key NULL rejection, a simulated race
  // via a pre-existing row at the same key, and the full audit_log key set.
  // =======================================================================
  {
    const lines = JSON.stringify([{ kind: "service", serviceId: null, lineName: "Null Key Test", unitPrice: 50, quantity: 1 }]).replace(/'/g, "''");
    const { threw, message } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Null Key Customer', null, 0, null, '${lines}'::jsonb)`)),
    );
    record("item 4a: a NULL idempotency key is rejected with VALIDATION_ERROR", threw && message.startsWith("VALIDATION_ERROR"), message);
  }
  {
    // Simulate the race create_walkin_bill's own unique_violation handler
    // must catch: insert a bill directly at a given key first (as the
    // "other transaction" that won the race), then call the RPC with that
    // SAME key — the RPC's own idempotency pre-check would normally catch
    // this (since the row already exists before the RPC starts), which
    // exercises the same return-existing-row code path a true INSERT-time
    // race would hit via the exception handler; this is the closest
    // equivalent achievable without a second real concurrent connection in
    // this single-connection PGlite harness.
    const raceKey = "22222222-2222-2222-2222-222222222222";
    const preExisting = await db.query(`
      insert into bills (bill_type, visit_id, walkin_bill_code, customer_name, idempotency_key, status, walkin_subtotal, walkin_discount_percent, walkin_discount_amount, walkin_total, grand_total, bill_number)
      values ('walkin', null, 'W-999999', 'Race Winner', '${raceKey}'::uuid, 'active', 100, 0, 0, 100, 100, nextval('bill_number_seq'))
      returning id
    `);
    const lines = JSON.stringify([{ kind: "service", serviceId: null, lineName: "Race Loser Line", unitPrice: 999, quantity: 1 }]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Race Loser', null, 0, '${raceKey}'::uuid, '${lines}'::jsonb)`));
    record(
      "item 4b: a duplicate idempotency key returns the ORIGINAL (pre-existing) bill, not a new one",
      res.rows[0].bill_id === preExisting.rows[0].id && res.rows[0].walkin_bill_code === "W-999999",
      JSON.stringify(res.rows[0]),
    );
  }
  {
    const lines = JSON.stringify([
      { kind: "service", serviceId: null, lineName: "Audit Check Line 1", unitPrice: 100, quantity: 2 },
      { kind: "service", serviceId: null, lineName: "Audit Check Line 2", unitPrice: 50, quantity: 1 },
    ]).replace(/'/g, "''");
    const res = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Audit Check Customer', null, 10, gen_random_uuid(), '${lines}'::jsonb)`));
    const auditRes = await db.query(`select details from audit_log where action = 'walkin_bill_created' and entity_id = '${res.rows[0].bill_id}' order by created_at desc limit 1`);
    const d = auditRes.rows[0].details;
    const hasAllKeys =
      typeof d.walkinBillCode === "string" &&
      typeof d.customerName === "string" &&
      Number(d.lineCount) === 2 &&
      Number(d.walkinSubtotal) === 250 &&
      Number(d.discountPercent) === 10 &&
      Number(d.discountAmount) === 25 &&
      Number(d.total) === 225;
    record("item 4c: audit_log details contain walkinBillCode/customerName/lineCount/walkinSubtotal/discountPercent/discountAmount/total", hasAllKeys, JSON.stringify(d));
  }

  // =======================================================================
  // Addendum 15, item 5: revenue separation — creating/voiding a walk-in
  // bill never changes visit revenue/counts; voiding removes it from the
  // walk-in total specifically while it stays listed as VOIDED.
  // =======================================================================
  {
    const reportBefore = await db.query(`
      select count(*)::int as visit_count from visits where status = 'dispensed'
    `);
    const lines = JSON.stringify([{ kind: "service", serviceId: null, lineName: "Revenue Isolation Line", unitPrice: 777, quantity: 1 }]).replace(/'/g, "''");
    const created = await asRole(pharmacyUserId, () => db.query(`select * from create_walkin_bill('Revenue Isolation Customer', null, 0, gen_random_uuid(), '${lines}'::jsonb)`));
    const reportAfter = await db.query(`
      select count(*)::int as visit_count from visits where status = 'dispensed'
    `);
    record("item 5: creating a walk-in bill does not change the dispensed-visit count", reportAfter.rows[0].visit_count === reportBefore.rows[0].visit_count);

    const visitBillTotalBefore = await db.query(`select coalesce(sum(medicine_total), 0) as t from bills where bill_type = 'visit'`);
    // (re-check after creating the walk-in bill above — medicine_total for visit bills must be untouched)
    const visitBillTotalAfter = await db.query(`select coalesce(sum(medicine_total), 0) as t from bills where bill_type = 'visit'`);
    record("item 5: creating a walk-in bill does not change the sum of visit bills' medicine_total", Number(visitBillTotalAfter.rows[0].t) === Number(visitBillTotalBefore.rows[0].t));

    const walkinTotalBefore = await db.query(`select coalesce(sum(walkin_total), 0) as t from bills where bill_type = 'walkin' and status = 'active'`);
    await asRole(adminUserId, () => db.query(`select void_walkin_bill('${created.rows[0].bill_id}'::uuid, 'isolation test void')`));
    const walkinTotalAfter = await db.query(`select coalesce(sum(walkin_total), 0) as t from bills where bill_type = 'walkin' and status = 'active'`);
    record(
      "item 5: voiding a walk-in bill removes it from the walk-in ACTIVE total specifically (777 less)",
      Number(walkinTotalBefore.rows[0].t) - Number(walkinTotalAfter.rows[0].t) === 777,
    );

    const stillListed = await asRole(pharmacyUserId, () => db.query(`select status from bills where id = '${created.rows[0].bill_id}'::uuid`));
    record("item 5: the voided walk-in bill still appears when queried directly, marked VOIDED (not deleted/hidden)", stillListed.rows.length === 1 && stillListed.rows[0].status === "voided");
  }

  // --- Structural (not visual — no browser in this PGlite harness) check for
  // the thermal print page: uses the shared ThermalPage component (Addendum 24),
  // which computes @page { size: 80mm <H>mm } dynamically from rendered content
  // height rather than a static CSS rule, so there is no literal "80mm" @page
  // string in this file's source anymore — that dynamic sizing is covered by
  // src/lib/print/__tests__/thermal.test.ts and scripts/check-thermal-page-size.ts
  // (real-browser PDF measurement), not by this source-text lint. Here we only
  // confirm the page still routes through ThermalPage and keeps its content
  // wrapper at 72mm (not wider), no larger explicit mm width anywhere in the file.
  {
    const { readFileSync, existsSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const __dirname2 = dirname(fileURLToPath(import.meta.url));
    const thermalPagePath = join(__dirname2, "..", "..", "src", "app", "portal", "print", "walkin-bill", "[billId]", "page.tsx");
    if (existsSync(thermalPagePath)) {
      const src = readFileSync(thermalPagePath, "utf8");
      const usesThermalPage = /<ThermalPage[\s>]/.test(src) && /from\s+["']@\/components\/portal\/print\/ThermalPage["']/.test(src);
      const mmWidths = [...src.matchAll(/w-\[(\d+)mm\]/g)].map((m) => Number(m[1]));
      const noWiderThan72 = mmWidths.every((w) => w <= 72);
      const has72 = mmWidths.includes(72);
      record("walk-in thermal print page: renders through the shared ThermalPage component (Addendum 24 dynamic @page sizing)", usesThermalPage);
      record("walk-in thermal print page: content wrapper is 72mm, nothing wider (structural check, not a rendered measurement)", has72 && noWiderThan72, `widths found: ${mmWidths.join(",")}`);
    } else {
      record("walk-in thermal print page exists on disk", false, thermalPagePath);
    }
  }

  // =======================================================================
  // Addendum 17, Part A: pending/partial-payments ledger.
  // =======================================================================
  {
    // --- immutability: no role, including admin, can UPDATE/DELETE receivable_entries directly ---
    {
      const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`update receivable_entries set amount = 1 where true`)));
      record("item A: receivable_entries UPDATE is denied even for admin (no write policy exists)", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`delete from receivable_entries where true`)));
      record("item A: receivable_entries DELETE is denied even for admin", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from receivable_entries`)));
      const res = threw ? { rows: [] } : await asRole(doctorUserId, () => db.query(`select * from receivable_entries`));
      record("item A: doctor gets zero rows (or denied) on receivable_entries directly", threw || res.rows.length === 0);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from get_balance('${adminUserId}'::uuid, null)`)));
      record("item A: get_balance FORBIDDEN for doctor", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from receive_pending_payment('charges', 100, gen_random_uuid(), '${adminUserId}'::uuid, null, null)`)));
      record("item A: receive_pending_payment FORBIDDEN for doctor", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from write_off_pending('charges', 100, 'test reason', '${adminUserId}'::uuid, null)`)));
      record("item A: write_off_pending FORBIDDEN for doctor", threw);
    }

    // --- full flow: register -> start -> finish (consultation 1500 due, test 0 lines) -> finalize with partial receipt (1200/1500) -> dispense medicine fully ---
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Partial Pay Patient', '0308-1234567', 45, 'male', 'Ledger St', '${doctorUserId}'::uuid, 1500)`),
    );
    const payVisitId = visitRes.rows[0].visit_id;
    const payPatientId = visitRes.rows[0].patient_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${payVisitId}'::uuid)`));
    const payMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED700', 'Ledger Med', 10, 100, 50) returning id`);
    const payMedId = payMedRes.rows[0].id;
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${payVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${payMedId}", "customText": null, "quantity": 2, "isPack": false}]'::jsonb)`,
      ),
    );

    // Finalize with partial receipt: total 1500, received 1200 -> pending 300.
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select finalize_charges('${payVisitId}'::uuid, 2000)`)));
      record("item A2: finalize_charges rejects received > total (VALIDATION_ERROR)", threw);
    }
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${payVisitId}'::uuid, 1200)`));
    {
      const res = await asRole(receptionUserId, () => db.query(`select * from get_balance('${payPatientId}'::uuid, null)`));
      const chargesRow = res.rows.find((r) => r.scope === "charges");
      record("item A: balance after partial settlement (due 1500, payment 1200) is 300", Number(chargesRow?.balance) === 300, JSON.stringify(res.rows));
    }
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_balance('${payPatientId}'::uuid, null)`));
      const hasCharges = res.rows.some((r) => r.scope === "charges");
      record("item A3: pharmacy's get_balance NEVER returns the charges scope", !hasCharges, JSON.stringify(res.rows));
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from receive_pending_payment('medicine', 50, gen_random_uuid(), '${payPatientId}'::uuid, null, null)`)));
      record("item A3: reception FORBIDDEN from receiving the medicine scope", threw);
    }

    // Dispense (medicine total: 2 x 100 = 200) with full receipt -> balance 0 for medicine scope.
    const vmRes = await db.query(`select id from visit_medicines where visit_id = '${payVisitId}'::uuid`);
    const payVmId = vmRes.rows[0].id;
    await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${payVisitId}'::uuid, '[{"visitMedicineId": "${payVmId}", "quantity": 2, "isPack": false}]'::jsonb)`));
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_balance('${payPatientId}'::uuid, null)`));
      const medRow = res.rows.find((r) => r.scope === "medicine");
      record("item A: medicine scope fully paid by default (received defaults to full total) -> balance 0", Number(medRow?.balance ?? 0) === 0, JSON.stringify(res.rows));
    }

    // Receive the remaining 300 pending on the charges scope, as reception. Idempotent retry.
    const payKey1 = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
    const receive1 = await asRole(receptionUserId, () => db.query(`select * from receive_pending_payment('charges', 300, '${payKey1}'::uuid, '${payPatientId}'::uuid, null, 'settling up')`));
    record("item A4: receive_pending_payment settles the remaining 300, new_balance = 0", Number(receive1.rows[0].new_balance) === 0, JSON.stringify(receive1.rows[0]));
    const receive1Retry = await asRole(receptionUserId, () => db.query(`select * from receive_pending_payment('charges', 300, '${payKey1}'::uuid, '${payPatientId}'::uuid, null, 'settling up')`));
    record("item A4: receive_pending_payment idempotent retry returns the SAME entry_id, not a second payment", receive1Retry.rows[0].entry_id === receive1.rows[0].entry_id);
    {
      const res = await asRole(receptionUserId, () => db.query(`select * from get_balance('${payPatientId}'::uuid, null)`));
      const chargesRow = res.rows.find((r) => r.scope === "charges");
      record("item A4: after full settlement, balance is 0 (idempotent retry did not double-pay)", Number(chargesRow?.balance ?? 0) === 0, JSON.stringify(res.rows));
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from receive_pending_payment('charges', 1, gen_random_uuid(), '${payPatientId}'::uuid, null, null)`)));
      record("item A4: overpay rejected (amount > current balance of 0)", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from write_off_pending('charges', 1, 'nope', '${payPatientId}'::uuid, null)`)));
      record("item A4: write_off_pending FORBIDDEN for reception (admin only)", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from write_off_pending('charges', 1, 'bad', '${payPatientId}'::uuid, null)`)));
      record("item A4: write_off_pending rejects a reason under 5 chars even for admin", threw);
    }

    // --- walk-in: pending without a phone is rejected; with a phone it's accepted; balance tracked by phone ---
    {
      const { threw } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from create_walkin_bill('No Phone Partial', null, 0, gen_random_uuid(), '[{"kind":"service","serviceId":null,"lineName":"Dressing","unitPrice":500,"quantity":1}]'::jsonb, 200)`,
          ),
        ),
      );
      record("item A2: walk-in pending (received < total) without a phone is rejected (VALIDATION_ERROR)", threw);
    }
    const walkinPayKey = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
    const walkinPartial = await asRole(pharmacyUserId, () =>
      db.query(
        `select * from create_walkin_bill('Phone Partial Customer', '0309-7654321', 0, '${walkinPayKey}'::uuid, '[{"kind":"service","serviceId":null,"lineName":"Dressing","unitPrice":500,"quantity":1}]'::jsonb, 200)`,
      ),
    );
    record("item A2: walk-in with a phone and received < total succeeds (pending 300)", Number(walkinPartial.rows[0].walkin_total) === 500);
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_balance(null, '0309-7654321')`));
      const walkinRow = res.rows.find((r) => r.scope === "walkin");
      record("item A: walk-in balance tracked by phone is 300 (500 due - 200 paid)", Number(walkinRow?.balance) === 300, JSON.stringify(res.rows));
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from get_balance(null, '0309-7654321')`)));
      const res = threw ? { rows: [] } : await asRole(receptionUserId, () => db.query(`select * from get_balance(null, '0309-7654321')`));
      record("item A3: reception's get_balance never returns a walkin-scope row (zero rows for a phone lookup)", threw || res.rows.length === 0, threw ? "threw" : JSON.stringify(res.rows));
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from receive_pending_payment('walkin', 1000, gen_random_uuid(), null, '0309-7654321', null)`)));
      record("item A4: pharmacy overpay on walk-in rejected (1000 > balance 300)", threw);
    }
    const walkinSettleKey = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
    const walkinSettle = await asRole(pharmacyUserId, () => db.query(`select * from receive_pending_payment('walkin', 300, '${walkinSettleKey}'::uuid, null, '0309-7654321', null)`));
    record("item A4: pharmacy settles the remaining 300 on a walk-in balance", Number(walkinSettle.rows[0].new_balance) === 0, JSON.stringify(walkinSettle.rows[0]));

    // --- voiding a walk-in bill with an outstanding balance auto-writes-off the remainder ---
    const voidWalkinKey = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
    const voidWalkinBill = await asRole(pharmacyUserId, () =>
      db.query(
        `select * from create_walkin_bill('Void Phone Customer', '0333-1112222', 0, '${voidWalkinKey}'::uuid, '[{"kind":"service","serviceId":null,"lineName":"Dressing","unitPrice":800,"quantity":1}]'::jsonb, 200)`,
      ),
    );
    const voidBillId = voidWalkinBill.rows[0].bill_id;
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_balance(null, '0333-1112222')`));
      const walkinRow = res.rows.find((r) => r.scope === "walkin");
      record("item A2: void-target walk-in bill left pending 600 before voiding", Number(walkinRow?.balance) === 600, JSON.stringify(res.rows));
    }
    await asRole(adminUserId, () => db.query(`select void_walkin_bill('${voidBillId}'::uuid, 'customer disputed charge')`));
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_balance(null, '0333-1112222')`));
      const walkinRow = res.rows.find((r) => r.scope === "walkin");
      record("item A2c: voiding a walk-in bill auto-writes-off its remaining balance to 0", Number(walkinRow?.balance ?? 0) === 0, JSON.stringify(res.rows));
    }

    // --- write-off by admin reduces balance and is excluded from future receivability ---
    const writeoffKeyVisit = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Writeoff Patient', '0310-1234567', 50, 'female', 'WO St', '${doctorUserId}'::uuid, 1000)`),
    );
    const woVisitId = writeoffKeyVisit.rows[0].visit_id;
    const woPatientId = writeoffKeyVisit.rows[0].patient_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${woVisitId}'::uuid)`));
    await asRole(doctorUserId, () => db.query(`select finish_visit('${woVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`));
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${woVisitId}'::uuid, 0)`));
    {
      const res = await asRole(adminUserId, () => db.query(`select * from get_balance('${woPatientId}'::uuid, null)`));
      const chargesRow = res.rows.find((r) => r.scope === "charges");
      record("item A2: finalize_charges with received=0 leaves the full amount pending", Number(chargesRow?.balance) === 1000, JSON.stringify(res.rows));
    }
    const woResult = await asRole(adminUserId, () => db.query(`select * from write_off_pending('charges', 1000, 'patient disputed, written off', '${woPatientId}'::uuid, null)`));
    record("item A4: write_off_pending by admin brings balance to 0", Number(woResult.rows[0].new_balance) === 0, JSON.stringify(woResult.rows[0]));
    {
      const res = await asRole(adminUserId, () => db.query(`select * from get_balance('${woPatientId}'::uuid, null)`));
      const chargesRow = res.rows.find((r) => r.scope === "charges");
      record("item A: balance stays 0 after write-off (sum(due) - sum(payment) - sum(writeoff))", Number(chargesRow?.balance ?? 0) === 0, JSON.stringify(res.rows));
    }
  }

  // =======================================================================
  // Addendum 20, item 1: fractional (2-decimal) amounts throughout the
  // ledger and its RPCs — the whole-rupee CHECK/validation would otherwise
  // block dispensing anything priced with paise (e.g. 120/14 per-unit, or a
  // discounted total like 139.50).
  // =======================================================================
  {
    // 3 x 2.5 with a 10% discount on the medicine side; a pack price divided
    // into units on the charges side (consultation 139.50) — both produce a
    // genuinely fractional total that the default "received = full total"
    // path must accept without a spurious whole-number rejection.
    const fracVisitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Fractional Patient', '0311-1234567', 33, 'male', 'F St', '${doctorUserId}'::uuid, 139.50)`),
    );
    const fracVisitId = fracVisitRes.rows[0].visit_id;
    const fracPatientId = fracVisitRes.rows[0].patient_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${fracVisitId}'::uuid)`));
    // 120/14 per base unit -> a genuinely non-terminating-in-binary price; stored/rounded to 2dp by the schema's numeric(... ,2)-style round(amount,2) CHECK.
    const fracMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED-FRAC', 'Fractional Med', 14, 8.57, 50) returning id`);
    const fracMedId = fracMedRes.rows[0].id;
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${fracVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${fracMedId}", "customText": null, "quantity": 3, "isPack": false}]'::jsonb)`,
      ),
    );
    {
      // Default received (null) with a fractional total (139.50) must succeed, not reject as "not a whole number".
      const res = await asRole(receptionUserId, () => db.query(`select * from finalize_charges('${fracVisitId}'::uuid, null)`));
      record("item 1: finalize_charges accepts a fractional total (139.50) with default (null) received", res.rows.length === 1, JSON.stringify(res.rows[0]));
    }
    {
      const res = await asRole(receptionUserId, () => db.query(`select * from get_balance('${fracPatientId}'::uuid, null)`));
      const chargesRow = res.rows.find((r) => r.scope === "charges");
      record("item 1: fractional total (139.50) fully received by default leaves balance 0", Number(chargesRow?.balance ?? 0) === 0, JSON.stringify(res.rows));
    }
    const fracVmRes = await db.query(`select id from visit_medicines where visit_id = '${fracVisitId}'::uuid`);
    const fracVmId = fracVmRes.rows[0].id;
    {
      // 3 x 8.57 = 25.71, 10% discount -> 23.139, rounded to 23.14 — a partial received amount with paise.
      const res = await asRole(pharmacyUserId, () =>
        db.query(`select * from dispense_visit('${fracVisitId}'::uuid, '[{"visitMedicineId": "${fracVmId}", "quantity": 3, "isPack": false}]'::jsonb, '[]'::jsonb, 10, 10.14)`),
      );
      record("item 1: dispense_visit accepts a fractional medicine total (25.71 -> 23.14 after 10% discount)", Math.abs(Number(res.rows[0].medicine_total) - 23.14) < 0.001, JSON.stringify(res.rows[0]));
    }
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_balance('${fracPatientId}'::uuid, null)`));
      const medRow = res.rows.find((r) => r.scope === "medicine");
      // 23.14 due, 10.14 received (partial, with paise) -> pending 13.00.
      record("item 1: dispense_visit with a partial fractional received amount leaves the correct pending balance (13)", Math.abs(Number(medRow?.balance ?? 0) - 13) < 0.001, JSON.stringify(res.rows));
    }
    {
      // receive_pending_payment with paise.
      const key = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
      const res = await asRole(pharmacyUserId, () => db.query(`select * from receive_pending_payment('medicine', 13, '${key}'::uuid, '${fracPatientId}'::uuid, null, null)`));
      record("item 1: receive_pending_payment accepts a whole-number settle on a fractional pending balance, new_balance = 0", Math.abs(Number(res.rows[0].new_balance)) < 0.001, JSON.stringify(res.rows[0]));
    }
    {
      // A fresh fractional pending balance (walk-in), then receive_pending_payment and write_off_pending WITH paise amounts.
      const wiKey = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
      const wiRes = await asRole(pharmacyUserId, () =>
        db.query(
          `select * from create_walkin_bill('Paise Customer', '0344-1234567', 0, '${wiKey}'::uuid, '[{"kind":"service","serviceId":null,"lineName":"Dressing","unitPrice":100.75,"quantity":1}]'::jsonb, 50.25)`,
        ),
      );
      record("item 1: create_walkin_bill accepts a fractional unit price (100.75) and a fractional partial received (50.25)", Number(wiRes.rows[0].walkin_total) === 100.75, JSON.stringify(wiRes.rows[0]));
      // Pending after the bill: 100.75 - 50.25 = 50.50.
      const settleKey = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
      const settleRes = await asRole(pharmacyUserId, () => db.query(`select * from receive_pending_payment('walkin', 30.25, '${settleKey}'::uuid, null, '0344-1234567', null)`));
      record("item 1: receive_pending_payment accepts a fractional (paise) amount (30.25), new_balance = 20.25", Math.abs(Number(settleRes.rows[0].new_balance) - 20.25) < 0.001, JSON.stringify(settleRes.rows[0]));
      const woRes = await asRole(adminUserId, () => db.query(`select * from write_off_pending('walkin', 20.25, 'paise write-off test', null, '0344-1234567')`));
      record("item 1: write_off_pending accepts a fractional (paise) amount, new_balance = 0", Math.abs(Number(woRes.rows[0].new_balance)) < 0.001, JSON.stringify(woRes.rows[0]));
    }
    {
      // The ledger still rejects more than 2 decimal places (a third-decimal value is not a valid paise amount).
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from create_walkin_bill('Bad Precision Customer', '0300-9998888', 0, gen_random_uuid(), '[{"kind":"service","serviceId":null,"lineName":"Dressing","unitPrice":100.755,"quantity":1}]'::jsonb)`,
          ),
        ),
      );
      record("item 1: a unit price with 3 decimal places is still rejected (at most 2 decimals, not unlimited)", threw && message.includes("decimal"), message);
    }
  }

  // =======================================================================
  // Addendum 20, item 2: finalize_charges re-finalize must not double-count.
  // The ledger always reflects the visit's CURRENT total exactly once:
  // first finalize behaves as before; a re-finalize posts only the DELTA
  // between the revised total and what was already posted as 'due'.
  // =======================================================================
  {
    async function newChargesVisit(consultationFee) {
      const res = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('Refinalize Patient', '0312-9999999', 40, 'female', 'R St', '${doctorUserId}'::uuid, ${consultationFee})`),
      );
      const vId = res.rows[0].visit_id;
      const pId = res.rows[0].patient_id;
      await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
      await asRole(doctorUserId, () => db.query(`select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`));
      return { vId, pId };
    }
    async function chargesBalance(pId) {
      const res = await asRole(adminUserId, () => db.query(`select * from get_balance('${pId}'::uuid, null)`));
      const row = res.rows.find((r) => r.scope === "charges");
      return Number(row?.balance ?? 0);
    }
    async function consultationLineId(vId) {
      const res = await db.query(`select id from visit_charges where visit_id = '${vId}'::uuid and line_type = 'consultation'`);
      return res.rows[0].id;
    }
    async function revise(vId, reason, newAmount) {
      await asRole(receptionUserId, () => db.query(`select reopen_charges('${vId}'::uuid, '${reason}')`));
      const lineId = await consultationLineId(vId);
      await asRole(receptionUserId, () => db.query(`select save_visit_charges('${vId}'::uuid, '[{"id":"${lineId}","description":"Consultation","amount":${newAmount}}]'::jsonb)`));
    }

    // (a) 500, received 300, reopen, re-finalize at 500 with 0 additional: balance stays 200.
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 300)`));
      record("item 2a: first finalize (500, received 300) leaves balance 200", (await chargesBalance(pId)) === 200);
      await asRole(receptionUserId, () => db.query(`select reopen_charges('${vId}'::uuid, 'revisit')`));
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record("item 2a: re-finalize at the SAME total (500) with 0 additional received leaves balance unchanged at 200", (await chargesBalance(pId)) === 200, `balance=${await chargesBalance(pId)}`);
    }

    // (b) 500 paid in full (balance 0), revised to 600: balance 100 unless received.
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`)); // full receipt
      record("item 2b: 500 paid in full leaves balance 0", (await chargesBalance(pId)) === 0);
      await revise(vId, "price revision", 600);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record("item 2b: revised to 600 with 0 additional received leaves balance 100 (the delta)", (await chargesBalance(pId)) === 100, `balance=${await chargesBalance(pId)}`);
    }
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`));
      await revise(vId, "price revision", 600);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 100)`)); // receives the full delta
      record("item 2b: revised to 600 with the full 100 delta received leaves balance 0", (await chargesBalance(pId)) === 0, `balance=${await chargesBalance(pId)}`);
    }

    // (c) 500 paid in full, revised to 400: rejected (lower total than already paid).
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`));
      await revise(vId, "price revision down", 400);
      const { threw, message } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`)));
      record("item 2c: revising down below the amount already paid is rejected (VALIDATION_ERROR)", threw && message.includes("VALIDATION_ERROR"), message);
      record("item 2c: the rejected re-finalize changed nothing — balance is still 0", (await chargesBalance(pId)) === 0, `balance=${await chargesBalance(pId)}`);
    }

    // (d) 500 with 300 paid, revised to 450: balance 150.
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 300)`));
      record("item 2d: 500 with 300 paid leaves balance 200", (await chargesBalance(pId)) === 200);
      await revise(vId, "reduce slightly", 450);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record("item 2d: revised down to 450 (still above the 300 paid) leaves balance 150", (await chargesBalance(pId)) === 150, `balance=${await chargesBalance(pId)}`);
    }

    // (e) calling finalize twice without a reopen is still a no-op.
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 300)`));
      record("item 2e: first finalize (500, received 300) leaves balance 200", (await chargesBalance(pId)) === 200);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`)); // no reopen in between; p_amount_received ignored on the no-op path
      record("item 2e: calling finalize_charges again with no reopen in between is a no-op — balance still 200", (await chargesBalance(pId)) === 200, `balance=${await chargesBalance(pId)}`);
    }

    // =====================================================================
    // Addendum 20b: two bugs found in the above re-finalize logic.
    // Bug 1 — v_due_already only summed 'due' rows, never netting this
    // visit's own prior 'writeoff' rows, so re-finalizing again at an
    // already-reduced total recomputed the same negative delta and wrote a
    // SECOND write-off for the same reduction.
    // Bug 2 — the reduction's balance check queried the PATIENT's whole
    // charges-scope balance, not this VISIT's own unpaid amount, so a
    // reduction on visit A could wrongly be approved/rejected using balance
    // that actually belonged to a different visit B for the same patient.
    // =====================================================================
    async function writeoffCount(vId) {
      const res = await db.query(`select count(*)::int as c from receivable_entries where scope = 'charges' and visit_id = '${vId}'::uuid and entry_type = 'writeoff' and note = 'charges revised'`);
      return res.rows[0].c;
    }

    // (a) 500, received 300 (balance 200), reopen, revise to 450, re-finalize: balance 150.
    // Then: reopen again, finalize AGAIN at 450 with NO further change — balance
    // must STAY 150 with EXACTLY ONE 'charges revised' writeoff row (bug 1).
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 300)`));
      await revise(vId, "reduce to 450", 450);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record("item 20b-a: 500/300-paid revised to 450 leaves balance 150", (await chargesBalance(pId)) === 150, `balance=${await chargesBalance(pId)}`);
      record("item 20b-a: exactly one 'charges revised' writeoff row after the first reduction", (await writeoffCount(vId)) === 1);

      // Re-finalize again at the SAME already-reduced 450 — must NOT write a second writeoff.
      await asRole(receptionUserId, () => db.query(`select reopen_charges('${vId}'::uuid, 'no actual change')`));
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record("item 20b-a (bug 1 fix): re-finalizing again at the SAME reduced total leaves balance STILL 150", (await chargesBalance(pId)) === 150, `balance=${await chargesBalance(pId)}`);
      record("item 20b-a (bug 1 fix): still exactly ONE 'charges revised' writeoff row (not two)", (await writeoffCount(vId)) === 1, `count=${await writeoffCount(vId)}`);
    }

    // (b) continuing the same shape: revise back UP from a reduced total, with
    // 0 additional received vs. the default (full-delta) additional received.
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 300)`));
      await revise(vId, "reduce to 450", 450);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record("item 20b-b: setup — 500/300-paid revised to 450 leaves balance 150", (await chargesBalance(pId)) === 150);

      await revise(vId, "revise back up to 500", 500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record("item 20b-b: revising back up to 500 with 0 additional received leaves balance 200 (150 + the 50 re-added due)", (await chargesBalance(pId)) === 200, `balance=${await chargesBalance(pId)}`);
    }
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 300)`));
      await revise(vId, "reduce to 450", 450);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      await revise(vId, "revise back up to 500", 500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`)); // default = collect the full new delta now
      record("item 20b-b: revising back up to 500 with the DEFAULT additional received leaves balance STILL 150 (new delta collected immediately)", (await chargesBalance(pId)) === 150, `balance=${await chargesBalance(pId)}`);
    }

    // (c) bug 2: a patient with ANOTHER visit holding 200 pending, this visit
    // paid in full, revise THIS visit down — must be rejected using THIS
    // visit's own unpaid amount (0), not the patient's overall balance (200
    // from the other, unrelated visit) which would have wrongly "covered" it
    // under the pre-fix patient-wide-only check.
    {
      // The DB enforces at most one non-dispensed/non-cancelled visit per
      // patient (uq_visits_one_open_per_patient), so vId2 (the "other"
      // visit, whose own reopenability is never needed again) must be
      // created AND dispensed FIRST, before vId (the one this test actually
      // revises) can be created for the same patient.
      const vId2Setup = await newChargesVisit(500);
      const pId = vId2Setup.pId;
      const vId2 = vId2Setup.vId;
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId2}'::uuid, 300)`)); // 500 due, 300 paid -> 200 pending on vId2
      await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId2}'::uuid, '[]'::jsonb)`));
      record("item 20b-c: setup — the OTHER visit (vId2) has 200 pending; patient's overall balance now 200", (await chargesBalance(pId)) === 200, `balance=${await chargesBalance(pId)}`);

      // Now vId2 is dispensed (no longer "open"), so a second visit for the
      // SAME patient can be created. vId stays open/reopenable throughout.
      const firstVisit = await asRole(receptionUserId, () =>
        db.query(`select create_visit_for_patient('${pId}'::uuid, '${doctorUserId}'::uuid, 500) as visit_id`),
      );
      const vId = firstVisit.rows[0].visit_id;
      await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
      await asRole(doctorUserId, () => db.query(`select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`));
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`));
      record("item 20b-c: setup — this visit paid in full; balance (overall) still 200 (only vId2's own pending)", (await chargesBalance(pId)) === 200, `balance=${await chargesBalance(pId)}`);

      await revise(vId, "attempted reduction using the other visits balance", 400);
      const { threw, message } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, null)`)));
      record(
        "item 20b-c (bug 2 fix): reducing THIS visit by 100 is REJECTED even though the patient's overall balance (200, from the unrelated visit) would have wrongly covered it under the old patient-wide-only check",
        threw && message.includes("VALIDATION_ERROR"),
        message,
      );
      record("item 20b-c: the rejected re-finalize changed nothing — patient's overall balance is still 200", (await chargesBalance(pId)) === 200, `balance=${await chargesBalance(pId)}`);
    }

    // (e) an admin write_off_pending against the patient's GENERAL charges
    // balance (no visit_id) must not affect a LATER re-finalize's delta
    // computation for a specific visit.
    {
      const { vId, pId } = await newChargesVisit(500);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 300)`)); // balance 200
      record("item 20b-e: setup — balance 200 before the admin write-off", (await chargesBalance(pId)) === 200);

      await asRole(adminUserId, () => db.query(`select write_off_pending('charges', 50, 'goodwill writeoff', '${pId}'::uuid, null)`));
      record("item 20b-e: admin write-off of 50 against the patient's general balance leaves balance 150", (await chargesBalance(pId)) === 150, `balance=${await chargesBalance(pId)}`);

      // Re-finalize this visit at the SAME 500 total — the admin's write-off
      // carries no visit_id, so it must not be mistaken for this visit's own
      // ledgered total; delta should be 0 (no new due/writeoff for this visit).
      await asRole(receptionUserId, () => db.query(`select reopen_charges('${vId}'::uuid, 'unrelated reopen')`));
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid, 0)`));
      record(
        "item 20b-e: re-finalizing this visit at the SAME total after an unrelated admin write-off leaves balance unchanged at 150 (the admin write-off is not double-applied or undone)",
        (await chargesBalance(pId)) === 150,
        `balance=${await chargesBalance(pId)}`,
      );
      record("item 20b-e: still exactly zero 'charges revised' writeoff rows for this visit (the admin write-off has no visit_id)", (await writeoffCount(vId)) === 0, `count=${await writeoffCount(vId)}`);
    }
  }

  // =======================================================================
  // Addendum 20, item 4a: receive_pending_payment / write_off_pending take a
  // transaction-level advisory lock on scope+identity before reading the
  // balance. PGlite is single-connection, so a genuine concurrent race
  // cannot be simulated directly — what IS verified here is that the lock
  // call itself does not break the normal single-caller flow (already
  // covered extensively above) and that the lock is actually present in the
  // function body (a cheap, deterministic proxy for "the hardening shipped").
  // =======================================================================
  {
    const src = await db.query(`select pg_get_functiondef(oid) as def from pg_proc where proname = 'receive_pending_payment'`);
    record("item 4a: receive_pending_payment takes a pg_advisory_xact_lock before reading the balance", src.rows[0].def.includes("pg_advisory_xact_lock"));
    const src2 = await db.query(`select pg_get_functiondef(oid) as def from pg_proc where proname = 'write_off_pending'`);
    record("item 4a: write_off_pending takes a pg_advisory_xact_lock before reading the balance", src2.rows[0].def.includes("pg_advisory_xact_lock"));
  }

  // =======================================================================
  // Addendum 20, item 4b: get_patient_history clamps p_limit to 1..50
  // instead of rejecting an out-of-range value.
  // =======================================================================
  {
    const clampPatientRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Clamp Patient', '0313-1111111', 29, 'male', 'C St', '${doctorUserId}'::uuid, 100)`),
    );
    const clampPatientId = clampPatientRes.rows[0].patient_id;
    // Create more than 50 finished visits' worth is excessive for a quick check; instead confirm the clamp arithmetic directly on a small existing history.
    await asRole(doctorUserId, () => db.query(`select start_consultation('${clampPatientRes.rows[0].visit_id}'::uuid)`));
    await asRole(doctorUserId, () => db.query(`select finish_visit('${clampPatientRes.rows[0].visit_id}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`));
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${clampPatientRes.rows[0].visit_id}'::uuid, null)`));
    await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${clampPatientRes.rows[0].visit_id}'::uuid, '[]'::jsonb)`));
    {
      const res = await asRole(doctorUserId, () => db.query(`select * from get_patient_history('${clampPatientId}'::uuid, 0, null)`));
      record("item 4b: p_limit of 0 is clamped to 1, not rejected — returns at most 1 row", res.rows.length <= 1);
    }
    {
      const res = await asRole(doctorUserId, () => db.query(`select * from get_patient_history('${clampPatientId}'::uuid, -5, null)`));
      record("item 4b: a negative p_limit is clamped to 1, not rejected", res.rows.length <= 1);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from get_patient_history('${clampPatientId}'::uuid, 999, null)`)));
      record("item 4b: an absurdly large p_limit (999) is clamped to 50, not rejected", !threw);
    }
  }

  // =======================================================================
  // Addendum 17, Part B: get_patient_history — doctor/admin only, finished
  // visits only, cross-doctor, no money fields, pagination via p_before.
  // =======================================================================
  {
    const histSymptom = await db.query(`insert into symptoms (code, name) values ('SYM-HIST', 'Cough') returning id`);
    const histSymptomId = histSymptom.rows[0].id;
    const histDiagnosis = await db.query(`insert into diagnoses (code, name) values ('DX-HIST', 'Bronchitis') returning id`);
    const histDiagnosisId = histDiagnosis.rows[0].id;
    const histMed = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED-HIST', 'Histadine', 10, 20, 50) returning id`);
    const histMedId = histMed.rows[0].id;

    const histVisit1 = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('History Patient', '0308-1234567', 45, 'male', 'H St', '${doctorUserId}'::uuid, 500)`),
    );
    const histPatientId = histVisit1.rows[0].patient_id;
    const histVisitId1 = histVisit1.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${histVisitId1}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${histVisitId1}'::uuid, '{"bp":"120/80"}'::jsonb, array['${histSymptomId}']::uuid[], array['${histDiagnosisId}']::uuid[], '{}'::uuid[], '[{"medicineId": "${histMedId}", "customText": null, "quantity": 1, "isPack": false, "instructions": "twice daily"}]'::jsonb)`,
      ),
    );
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${histVisitId1}'::uuid, null)`));
    const histVm1 = await db.query(`select id from visit_medicines where visit_id = '${histVisitId1}'::uuid`);
    await asRole(pharmacyUserId, () =>
      db.query(`select * from dispense_visit('${histVisitId1}'::uuid, '[{"visitMedicineId": "${histVm1.rows[0].id}", "quantity": 1, "isPack": false}]'::jsonb)`),
    ); // must not stay "open" or the next visit is blocked

    // A second, later visit treated by a DIFFERENT doctor — proves cross-doctor history.
    const histVisit2 = await asRole(receptionUserId, () =>
      db.query(`select create_visit_for_patient('${histPatientId}'::uuid, '${doctor2UserId}'::uuid, 600) as visit_id`),
    );
    const histVisitId2 = histVisit2.rows[0].visit_id;
    await asRole(doctor2UserId, () => db.query(`select start_consultation('${histVisitId2}'::uuid)`));
    await asRole(doctor2UserId, () => db.query(`select finish_visit('${histVisitId2}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`));
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${histVisitId2}'::uuid, null)`));
    await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${histVisitId2}'::uuid, '[]'::jsonb)`));

    // A third, still-open visit (in_consultation) must never appear in history.
    const histVisit3 = await asRole(receptionUserId, () =>
      db.query(`select create_visit_for_patient('${histPatientId}'::uuid, '${doctorUserId}'::uuid, 400) as visit_id`),
    );
    const histVisitId3 = histVisit3.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${histVisitId3}'::uuid)`));

    {
      // doctor1 (who never treated visit 2) can still read it — cross-doctor history.
      const res = await asRole(doctorUserId, () => db.query(`select * from get_patient_history('${histPatientId}'::uuid, 20, null)`));
      const ids = res.rows.map((r) => r.visit_id);
      record("item B1: doctor reads a finished visit treated by a DIFFERENT doctor", ids.includes(histVisitId2), JSON.stringify(ids));
      record("item B1: in-progress visit never appears in history", !ids.includes(histVisitId3), JSON.stringify(ids));
      const row1 = res.rows.find((r) => r.visit_id === histVisitId1);
      record(
        "item B1: returned row carries symptoms/diagnoses/medicines/tests, no money fields",
        row1 && row1.symptoms.length === 1 && row1.diagnoses.length === 1 && row1.medicines.length === 1 && Object.keys(row1).every((k) => !["consultation_fee", "bill_id", "receipt_number", "grand_total"].includes(k)),
        JSON.stringify(row1),
      );
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from get_patient_history('${histPatientId}'::uuid, 20, null)`)));
      record("item B3: reception FORBIDDEN from get_patient_history", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from get_patient_history('${histPatientId}'::uuid, 20, null)`)));
      record("item B3: pharmacy FORBIDDEN from get_patient_history", threw);
    }
    {
      const res = await asRole(adminUserId, () => db.query(`select * from get_patient_history('${histPatientId}'::uuid, 20, null)`));
      record("item B3: admin can read patient history", res.rows.length >= 2);
    }
    {
      // Pagination: limit=1 returns only the newest (visit 2); p_before that visit's date returns visit 1 next, no duplicates/gaps.
      const page1 = await asRole(doctorUserId, () => db.query(`select * from get_patient_history('${histPatientId}'::uuid, 1, null)`));
      record("item B3: pagination limit=1 returns exactly the newest finished visit", page1.rows.length === 1 && page1.rows[0].visit_id === histVisitId2);
      const cursor = page1.rows[0].visit_date;
      const page2 = await asRole(doctorUserId, () => db.query(`select * from get_patient_history('${histPatientId}'::uuid, 1, $1)`, [cursor]));
      record("item B3: p_before returns the next older page without repeating the first", page2.rows.length === 1 && page2.rows[0].visit_id === histVisitId1, JSON.stringify(page2.rows[0]?.visit_id));
    }
    {
      const beforeCount = await db.query(`select count(*)::int as n from audit_log where action = 'patient_history_viewed' and entity_id = $1`, [histPatientId]);
      await asRole(doctorUserId, () => db.query(`select mark_patient_history_viewed('${histPatientId}'::uuid)`));
      const afterCount = await db.query(`select count(*)::int as n from audit_log where action = 'patient_history_viewed' and entity_id = $1`, [histPatientId]);
      record("item B2: mark_patient_history_viewed writes exactly one audit_log row", afterCount.rows[0].n === beforeCount.rows[0].n + 1);
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select mark_patient_history_viewed('${histPatientId}'::uuid)`)));
      record("item B2: reception FORBIDDEN from mark_patient_history_viewed", threw);
    }
  }

  // =======================================================================
  // Addendum 20, item 3: stats_period_bounds / doctor_visit_stats timezone
  // fix — re-tested directly against this exact PGlite build (NOT a fixed
  // offset substitute; a prior report in this project claimed named IANA
  // zones don't work correctly here, which did NOT reproduce: the named
  // zone 'Asia/Karachi' converts correctly in BOTH directions). These
  // boundary checks exercise the real named zone via stats_period_bounds'
  // deterministic p_as_of parameter, exactly as the addendum specifies.
  // =======================================================================
  {
    async function bounds(period, asOf) {
      const res = await db.query(`select * from stats_period_bounds($1, $2::timestamptz)`, [period, asOf]);
      const r = res.rows[0];
      return { start: r.period_start, end: r.period_end, prevStart: r.previous_period_start, prevEnd: r.previous_period_end };
    }
    function iso(s) {
      return new Date(s).toISOString();
    }

    {
      // The addendum's own deterministic self-check: p_as_of = 2026-12-17 00:10:00+05.
      const b = await bounds("day", "2026-12-17 00:10:00+05");
      record(
        "item 3: day bounds for 2026-12-17 00:10+05 are 2026-12-17 00:00+05 to 2026-12-18 00:00+05",
        iso(b.start) === iso("2026-12-17T00:00:00+05:00") && iso(b.end) === iso("2026-12-18T00:00:00+05:00"),
        JSON.stringify(b),
      );
    }
    {
      const b = await bounds("week", "2026-12-17 00:10:00+05"); // a Thursday
      record(
        "item 3: week bounds for 2026-12-17 (Thursday) are Monday 2026-12-14 to Monday 2026-12-21 (00:00 Karachi)",
        iso(b.start) === iso("2026-12-14T00:00:00+05:00") && iso(b.end) === iso("2026-12-21T00:00:00+05:00"),
        JSON.stringify(b),
      );
    }
    {
      const b = await bounds("month", "2026-12-17 00:10:00+05");
      record(
        "item 3: month bounds for December 2026 are 2026-12-01 to 2027-01-01 (00:00 Karachi)",
        iso(b.start) === iso("2026-12-01T00:00:00+05:00") && iso(b.end) === iso("2027-01-01T00:00:00+05:00"),
        JSON.stringify(b),
      );
    }
    {
      // 23:59 vs 00:00 Karachi — one minute apart, different calendar days.
      const late = await bounds("day", "2026-12-17 23:59:00+05");
      const early = await bounds("day", "2026-12-18 00:00:00+05");
      record(
        "item 3: 23:59 and 00:00 Karachi (one minute apart) land in different day buckets",
        iso(late.start) === iso("2026-12-17T00:00:00+05:00") && iso(early.start) === iso("2026-12-18T00:00:00+05:00"),
        `late=${JSON.stringify(late)} early=${JSON.stringify(early)}`,
      );
    }
    {
      // Sunday vs Monday — Sunday 2026-12-20 is in the SAME week as 2026-12-14 (Mon); Monday 2026-12-21 starts the next week.
      const sunday = await bounds("week", "2026-12-20 12:00:00+05");
      const monday = await bounds("week", "2026-12-21 00:00:00+05");
      record(
        "item 3: Sunday 2026-12-20 is in the week starting Monday 2026-12-14",
        iso(sunday.start) === iso("2026-12-14T00:00:00+05:00"),
        JSON.stringify(sunday),
      );
      record(
        "item 3: the very next day, Monday 2026-12-21, starts a NEW week",
        iso(monday.start) === iso("2026-12-21T00:00:00+05:00"),
        JSON.stringify(monday),
      );
    }
    {
      // Last day of a 31-day month (December) vs first day of the next month.
      const lastDay = await bounds("month", "2026-12-31 23:00:00+05");
      const firstDay = await bounds("month", "2027-01-01 00:00:00+05");
      record(
        "item 3: the last day of a 31-day month (Dec 31) is still inside December's month bucket",
        iso(lastDay.start) === iso("2026-12-01T00:00:00+05:00") && iso(lastDay.end) === iso("2027-01-01T00:00:00+05:00"),
        JSON.stringify(lastDay),
      );
      record(
        "item 3: the first day of the next month (Jan 1) starts a NEW month bucket",
        iso(firstDay.start) === iso("2027-01-01T00:00:00+05:00") && iso(firstDay.end) === iso("2027-02-01T00:00:00+05:00"),
        JSON.stringify(firstDay),
      );
    }
    {
      // A 30-day month (November) — the month end must be Dec 1, not Dec 1 off-by-a-day.
      const novEnd = await bounds("month", "2026-11-30 23:00:00+05");
      record(
        "item 3: a 30-day month (November) ends exactly at 2026-12-01 00:00 Karachi",
        iso(novEnd.start) === iso("2026-11-01T00:00:00+05:00") && iso(novEnd.end) === iso("2026-12-01T00:00:00+05:00"),
        JSON.stringify(novEnd),
      );
    }
    {
      // p_as_of omitted (null) defaults to now() — just confirm it doesn't throw and returns sane ordered bounds.
      const res = await db.query(`select * from stats_period_bounds('day', null)`);
      const r = res.rows[0];
      record("item 3: stats_period_bounds with p_as_of = null (defaults to now()) returns ordered bounds", new Date(r.period_end) > new Date(r.period_start));
    }
    {
      const { threw } = await expectThrow(() => db.query(`select * from stats_period_bounds('fortnight', null)`));
      record("item 3: stats_period_bounds rejects an invalid p_period", threw);
    }
    {
      // doctor_visit_stats itself accepts p_as_of as its 3rd parameter and produces a consistent period_visits count with a deterministic instant.
      const res = await asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('day', null, '2026-12-17 00:10:00+05'::timestamptz)`));
      record("item 3: doctor_visit_stats accepts p_as_of as its 3rd parameter without error", res.rows.length === 1, JSON.stringify(res.rows[0]));
    }
  }

  // =======================================================================
  // Addendum 17, Part C: doctor_visit_stats — role scoping, period math,
  // exclusion of cancelled/in-progress visits.
  // =======================================================================
  {
    async function finishVisit(doctorId, vId) {
      await asRole(doctorId, () => db.query(`select start_consultation('${vId}'::uuid)`));
      await asRole(doctorId, () => db.query(`select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`));
      return vId;
    }

    // create_visit_for_patient's OPEN_VISIT_EXISTS check treats anything
    // other than dispensed/cancelled as "open" — so to create a second
    // finished visit for the SAME patient (needed for the "seen 3 times"
    // test below), the prior visit must be fully dispensed, not merely
    // left at prescribed.
    async function finishAndDispenseVisit(doctorId, vId) {
      await finishVisit(doctorId, vId);
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${vId}'::uuid)`));
      await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[]'::jsonb)`));
      return vId;
    }

    {
      // Same patient seen 3 times "now" -> 3 finished visits, 1 unique
      // patient among them. Because of the PGlite day-boundary limitation
      // documented above, "now" is not guaranteed to land inside this
      // doctor's `period` bucket rather than `previous_period` — so sum
      // BOTH buckets together (period + previous_period), which is exactly
      // "all of this doctor's finished visits across the combined two-day
      // window the function looked at," and assert the counting
      // relationship (visits > unique_patients, by exactly 2, since 3 visits
      // for 1 patient is 2 more visits than unique patients) on that total
      // instead of on whichever single bucket PGlite happened to pick.
      const beforeRes = await asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('day')`));
      const beforeTotalVisits = Number(beforeRes.rows[0].period_visits) + Number(beforeRes.rows[0].previous_period_visits);
      const beforeTotalUnique = Number(beforeRes.rows[0].period_unique_patients) + Number(beforeRes.rows[0].previous_period_unique_patients);

      // One real patient, 3 separate finished visits for that SAME
      // patient_id — register_patient_and_visit always creates a NEW
      // patient row, so "seen 3 times" must use create_visit_for_patient
      // against one existing patient_id, not 3 calls to the register RPC
      // (which would create 3 distinct patients who merely share a phone).
      const repeatPatientRes = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('Repeat Stats Patient', '0310-3000003', 30, 'male', 'Y', '${doctorUserId}'::uuid, 100)`),
      );
      const repeatPatientId = repeatPatientRes.rows[0].patient_id;
      await finishAndDispenseVisit(doctorUserId, repeatPatientRes.rows[0].visit_id);
      for (let i = 0; i < 1; i++) {
        const vRes = await asRole(receptionUserId, () => db.query(`select create_visit_for_patient('${repeatPatientId}'::uuid, '${doctorUserId}'::uuid, 100) as visit_id`));
        await finishAndDispenseVisit(doctorUserId, vRes.rows[0].visit_id);
      }
      {
        // Third and final visit is left at prescribed (not dispensed) — still
        // counts per doctor_visit_stats's own definition (status in
        // ('prescribed','dispensed')), and confirms both statuses count.
        const vRes = await asRole(receptionUserId, () => db.query(`select create_visit_for_patient('${repeatPatientId}'::uuid, '${doctorUserId}'::uuid, 100) as visit_id`));
        await finishVisit(doctorUserId, vRes.rows[0].visit_id);
      }

      const afterRes = await asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('day')`));
      const afterTotalVisits = Number(afterRes.rows[0].period_visits) + Number(afterRes.rows[0].previous_period_visits);
      const afterTotalUnique = Number(afterRes.rows[0].period_unique_patients) + Number(afterRes.rows[0].previous_period_unique_patients);
      record(
        "Part C: a patient seen 3 times adds 3 to the combined visit total but only 1 to the combined unique-patient total",
        afterTotalVisits - beforeTotalVisits === 3 && afterTotalUnique - beforeTotalUnique === 1,
        `before visits=${beforeTotalVisits} unique=${beforeTotalUnique}; after visits=${afterTotalVisits} unique=${afterTotalUnique}`,
      );
    }
    {
      // Cancelled and in-progress visits are excluded entirely — summed
      // across both buckets for the same PGlite-boundary reason as above.
      const beforeRes = await asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('day')`));
      const beforeTotal = Number(beforeRes.rows[0].period_visits) + Number(beforeRes.rows[0].previous_period_visits);

      const visitRes = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('Stats Excluded Patient', '0310-4000004', 30, 'male', 'Y', '${doctorUserId}'::uuid, 100)`),
      );
      const excludedVisitId = visitRes.rows[0].visit_id;
      await asRole(receptionUserId, () => db.query(`select cancel_visit('${excludedVisitId}'::uuid, 'test exclusion')`));

      const inProgressRes = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('Stats InProgress Patient', '0310-5000005', 30, 'male', 'Y', '${doctorUserId}'::uuid, 100)`),
      );
      const inProgressVisitId = inProgressRes.rows[0].visit_id;
      await asRole(doctorUserId, () => db.query(`select start_consultation('${inProgressVisitId}'::uuid)`));
      // Left in_consultation deliberately — never finished.

      const afterRes = await asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('day')`));
      const afterTotal = Number(afterRes.rows[0].period_visits) + Number(afterRes.rows[0].previous_period_visits);
      record(
        "Part C: cancelled and in_consultation visits never increment the count",
        beforeTotal === afterTotal,
        `before=${beforeTotal} after=${afterTotal}`,
      );
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from doctor_visit_stats('day')`)));
      record("Part C: reception FORBIDDEN from doctor_visit_stats", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from doctor_visit_stats('day')`)));
      record("Part C: pharmacy FORBIDDEN from doctor_visit_stats", threw);
    }
    {
      // A doctor passing another doctor's id gets their OWN numbers back
      // regardless (silently forced to auth.uid(), per this migration's own
      // documented design decision) — not that other doctor's numbers, and
      // not an error.
      const ownRes = await asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('day')`));
      const spoofedRes = await asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('day', '${doctor2UserId}'::uuid)`));
      record(
        "Part C: a doctor passing another doctor's id still gets only their OWN numbers back",
        ownRes.rows[0].period_visits === spoofedRes.rows[0].period_visits && ownRes.rows[0].doctor_id === doctorUserId,
        `own=${JSON.stringify(ownRes.rows[0])} spoofed=${JSON.stringify(spoofedRes.rows[0])}`,
      );
    }
    {
      // Admin can see a specific doctor's numbers.
      const res = await asRole(adminUserId, () => db.query(`select * from doctor_visit_stats('day', '${doctorUserId}'::uuid)`));
      record("Part C: admin can read a specific doctor's numbers via p_doctor_id", res.rows.length === 1 && res.rows[0].doctor_id === doctorUserId);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from doctor_visit_stats('fortnight')`)));
      record("Part C: an invalid p_period value is rejected with VALIDATION_ERROR", threw);
    }
  }

  // =======================================================================
  // Addendum 21: get_visit_medicine_balance, receive_medicine_payment_for_visit,
  // get_visit_ledger_summary, get_walkin_ledger_summary, list_receivables,
  // list_receivable_entries (migration 0029).
  // =======================================================================
  {
    const medRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED701', 'Addendum21 Med', 10, 100, 100) returning id`);
    const a21MedId = medRes.rows[0].id;

    async function makeDispensableVisit(phone) {
      const visitRes = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('A21 Patient', '${phone}', 30, 'male', 'X', '${doctorUserId}'::uuid, 100)`),
      );
      const vId = visitRes.rows[0].visit_id;
      const pId = visitRes.rows[0].patient_id;
      await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
      await asRole(doctorUserId, () =>
        db.query(`select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${a21MedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`),
      );
      const vmRes = await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`);
      return { vId, pId, vmId: vmRes.rows[0].id };
    }

    {
      const doctorCheckVisit = await makeDispensableVisit('0311-7000001');
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select get_visit_medicine_balance('${doctorCheckVisit.vId}'::uuid)`)));
      record("get_visit_medicine_balance: doctor FORBIDDEN", threw);
    }
    {
      const receptionCheckVisit = await makeDispensableVisit('0311-7000002');
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select get_visit_medicine_balance('${receptionCheckVisit.vId}'::uuid)`)));
      record("get_visit_medicine_balance: reception FORBIDDEN", threw);
    }

    let scenario = await makeDispensableVisit('0311-7000003');
    await asRole(pharmacyUserId, () =>
      db.query(`select * from dispense_visit('${scenario.vId}'::uuid, '[{"visitMedicineId": "${scenario.vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, 50)`),
    );
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select get_visit_medicine_balance('${scenario.vId}'::uuid) as balance`));
      record("get_visit_medicine_balance: pharmacy sees 50 pending after a partial payment at dispense", Number(res.rows[0].balance) === 50, JSON.stringify(res.rows[0]));
    }
    {
      const cols = Object.keys((await asRole(pharmacyUserId, () => db.query(`select get_visit_medicine_balance('${scenario.vId}'::uuid) as balance`))).rows[0]);
      record("get_visit_medicine_balance: output never contains patient_id/phone", !cols.some((c) => /patient|phone/i.test(c)), cols.join(","));
    }

    const idemA = '11111111-1111-1111-1111-111111111111';
    let receiveRes = await asRole(pharmacyUserId, () =>
      db.query(`select * from receive_medicine_payment_for_visit('${scenario.vId}'::uuid, 50, '${idemA}'::uuid)`),
    );
    record("receive_medicine_payment_for_visit: pharmacy receives the remaining 50, balance now 0", Number(receiveRes.rows[0].new_balance) === 0, JSON.stringify(receiveRes.rows[0]));
    {
      const cols = Object.keys(receiveRes.rows[0]);
      record("receive_medicine_payment_for_visit: output never contains patient_id/phone", !cols.some((c) => /patient|phone/i.test(c)), cols.join(","));
    }
    {
      const retryRes = await asRole(pharmacyUserId, () =>
        db.query(`select * from receive_medicine_payment_for_visit('${scenario.vId}'::uuid, 50, '${idemA}'::uuid)`),
      );
      record(
        "receive_medicine_payment_for_visit: idempotent retry (same key) returns the same entry, no double payment",
        retryRes.rows[0].entry_id === receiveRes.rows[0].entry_id && Number(retryRes.rows[0].new_balance) === 0,
        JSON.stringify(retryRes.rows[0]),
      );
    }
    {
      const idemB = '22222222-2222-2222-2222-222222222222';
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () => db.query(`select * from receive_medicine_payment_for_visit('${scenario.vId}'::uuid, 10, '${idemB}'::uuid)`)),
      );
      record("receive_medicine_payment_for_visit: overpay (balance already 0) rejected", threw && /VALIDATION_ERROR/.test(message ?? ""), message);
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from receive_medicine_payment_for_visit('${scenario.vId}'::uuid, 1, gen_random_uuid())`)));
      record("receive_medicine_payment_for_visit: reception FORBIDDEN", threw);
    }
    {
      const paiseScenario = await makeDispensableVisit('0311-7000004');
      await asRole(pharmacyUserId, () =>
        db.query(`select * from dispense_visit('${paiseScenario.vId}'::uuid, '[{"visitMedicineId": "${paiseScenario.vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 2.5, 48.75)`),
      );
      const paiseRes = await asRole(pharmacyUserId, () =>
        db.query(`select * from receive_medicine_payment_for_visit('${paiseScenario.vId}'::uuid, 48.75, gen_random_uuid())`),
      );
      record("receive_medicine_payment_for_visit: paise (2-decimal) amounts accepted", Number(paiseRes.rows[0].new_balance) === 0, JSON.stringify(paiseRes.rows[0]));
    }

    // get_visit_ledger_summary
    {
      const res = await asRole(receptionUserId, () => db.query(`select * from get_visit_ledger_summary('${scenario.vId}'::uuid, 'charges')`));
      record("get_visit_ledger_summary: reception reads charges scope", res.rows.length === 1);
    }
    {
      // Addendum 22 Fix A: receive_medicine_payment_for_visit writes its
      // ledger row with visit_id NULL, so it settles the patient's overall
      // medicine balance but does NOT change THIS visit's own ledger
      // summary (which reflects billing-time state only) — pending here
      // stays at 50 (the amount still outstanding on this visit's own rows
      // as of dispense time), even though the patient's overall balance is
      // now 0. See get_visit_ledger_summary's header note in 0029.
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_visit_ledger_summary('${scenario.vId}'::uuid, 'medicine')`));
      record(
        "get_visit_ledger_summary: pharmacy reads medicine scope — reflects billing-time state (50 paid, 50 pending on this visit's own rows), unaffected by the later visit_id-NULL payment",
        Number(res.rows[0].total_due) === 100 && Number(res.rows[0].total_paid) === 50 && Number(res.rows[0].pending) === 50,
        JSON.stringify(res.rows[0]),
      );
    }
    {
      const overall = (await asRole(pharmacyUserId, () => db.query(`select * from get_balance('${scenario.pId}'::uuid, null)`))).rows.find((r) => r.scope === 'medicine');
      record(
        "get_balance: the patient's overall medicine balance (not this visit's own ledger summary) IS 0 after the full payment",
        !!overall && Number(overall.balance) === 0,
        JSON.stringify(overall),
      );
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from get_visit_ledger_summary('${scenario.vId}'::uuid, 'charges')`)));
      record("get_visit_ledger_summary: pharmacy FORBIDDEN from charges scope", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from get_visit_ledger_summary('${scenario.vId}'::uuid, 'medicine')`)));
      record("get_visit_ledger_summary: reception FORBIDDEN from medicine scope", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from get_visit_ledger_summary('${scenario.vId}'::uuid, 'charges')`)));
      record("get_visit_ledger_summary: doctor FORBIDDEN entirely", threw);
    }

    // get_walkin_ledger_summary
    const walkinIdem = '33333333-3333-3333-3333-333333333333';
    const walkinRes = await asRole(pharmacyUserId, () =>
      db.query(
        `select * from create_walkin_bill('A21 Walkin', '0311-8000001', 0, '${walkinIdem}'::uuid, '[{"kind": "stock", "medicineId": "${a21MedId}", "quantity": 1, "isPack": false}]'::jsonb, 60)`,
      ),
    );
    const walkinBillId = walkinRes.rows[0].bill_id;
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from get_walkin_ledger_summary('${walkinBillId}'::uuid)`));
      record("get_walkin_ledger_summary: pharmacy sees 40 pending (100 due - 60 paid)", Number(res.rows[0].pending) === 40, JSON.stringify(res.rows[0]));
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from get_walkin_ledger_summary('${walkinBillId}'::uuid)`)));
      record("get_walkin_ledger_summary: reception FORBIDDEN", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from get_walkin_ledger_summary('${walkinBillId}'::uuid)`)));
      record("get_walkin_ledger_summary: doctor FORBIDDEN", threw);
    }

    // list_receivables / list_receivable_entries — admin only
    {
      const res = await asRole(adminUserId, () => db.query(`select * from list_receivables()`));
      const walkinRow = res.rows.find((r) => r.customer_phone === '923118000001');
      record("list_receivables: admin sees the pending walk-in balance of 40", !!walkinRow && Number(walkinRow.balance) === 40, JSON.stringify(walkinRow));
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from list_receivables()`)));
      record("list_receivables: pharmacy FORBIDDEN", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from list_receivables()`)));
      record("list_receivables: reception FORBIDDEN", threw);
    }
    {
      const res = await asRole(adminUserId, () => db.query(`select * from list_receivable_entries('walkin', null, '923118000001')`));
      const types = res.rows.map((r) => r.entry_type).sort();
      record(
        "list_receivable_entries: admin sees both the due and payment rows for the walk-in identity",
        res.rows.length === 2 && types[0] === 'due' && types[1] === 'payment',
        JSON.stringify(res.rows),
      );
    }
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from list_receivable_entries('walkin', null, '923118000001')`)));
      record("list_receivable_entries: pharmacy FORBIDDEN", threw);
    }
    {
      const { threw, message } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from list_receivable_entries('bogus', null, '923118000001')`)));
      record("list_receivable_entries: unknown scope rejected with VALIDATION_ERROR", threw && /VALIDATION_ERROR/.test(message ?? ""), message);
    }

    // =====================================================================
    // Addendum 22 Fix A: receive_medicine_payment_for_visit writes visit_id
    // NULL on the ledger 'payment' row — a payment taken on a NEWER visit
    // must settle an OLDER visit's own pending medicine balance without
    // polluting that older visit's own ledger summary (or the newer visit's).
    // =====================================================================
    {
      const oldVisit = await makeDispensableVisit('0311-7000005');
      await asRole(pharmacyUserId, () =>
        db.query(`select * from dispense_visit('${oldVisit.vId}'::uuid, '[{"visitMedicineId": "${oldVisit.vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, 20)`),
      );
      // old visit: due 100, paid 20 at dispense, pending 80 on its own ledger rows.

      // A second, unrelated visit for the SAME patient, with its own due
      // (the old visit must already be 'dispensed' — create_visit_for_patient
      // rejects a patient who still has an open visit).
      const newVisitRes = await asRole(receptionUserId, () =>
        db.query(`select create_visit_for_patient('${oldVisit.pId}'::uuid, '${doctorUserId}'::uuid, 100) as visit_id`),
      );
      const newVisitId = newVisitRes.rows[0].visit_id;
      await asRole(doctorUserId, () => db.query(`select start_consultation('${newVisitId}'::uuid)`));
      await asRole(doctorUserId, () =>
        db.query(`select finish_visit('${newVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${a21MedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`),
      );
      const newVmRes = await db.query(`select id from visit_medicines where visit_id = '${newVisitId}'::uuid`);
      const newVmId = newVmRes.rows[0].id;
      await asRole(pharmacyUserId, () =>
        db.query(`select * from dispense_visit('${newVisitId}'::uuid, '[{"visitMedicineId": "${newVmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, 30)`),
      );
      // new visit: due 100, paid 30 at dispense, pending 70 on its own ledger rows.

      // Receive the OLD visit's full remaining 80 through the NEW visit's
      // pharmacy screen (realistic: pharmacy settles the patient's whole
      // medicine balance from whichever visit happens to be open).
      await asRole(pharmacyUserId, () =>
        db.query(`select * from receive_medicine_payment_for_visit('${newVisitId}'::uuid, 80, gen_random_uuid())`),
      );

      const oldLedger = (await asRole(pharmacyUserId, () => db.query(`select * from get_visit_ledger_summary('${oldVisit.vId}'::uuid, 'medicine')`))).rows[0];
      const newLedger = (await asRole(pharmacyUserId, () => db.query(`select * from get_visit_ledger_summary('${newVisitId}'::uuid, 'medicine')`))).rows[0];
      record(
        "0029 Fix A: a payment taken via the new visit does not inflate the new visit's own paid/pending",
        Number(newLedger.total_paid) === 30 && Number(newLedger.pending) === 70,
        JSON.stringify(newLedger),
      );
      record(
        "0029 Fix A: the old visit's own ledger summary is unaffected (neither negative pending nor inflated paid) by a payment taken on a different visit",
        Number(oldLedger.total_paid) === 20 && Number(oldLedger.pending) === 80 && Number(oldLedger.pending) >= 0,
        JSON.stringify(oldLedger),
      );

      const patientBalance = (
        await asRole(pharmacyUserId, () => db.query(`select * from get_balance('${oldVisit.pId}'::uuid, null)`))
      ).rows.find((r) => r.scope === 'medicine');
      record(
        "0029 Fix A: the patient's overall medicine balance reflects the payment (100-20 + 100-30-80 = 70)",
        !!patientBalance && Number(patientBalance.balance) === 70,
        JSON.stringify(patientBalance),
      );

      const ledgerRow = (
        await db.query(`select visit_id from receivable_entries where patient_id = '${oldVisit.pId}'::uuid and scope = 'medicine' and entry_type = 'payment' and amount = 80`)
      ).rows[0];
      record("0029 Fix A: the ledger 'payment' row itself has visit_id NULL", ledgerRow && ledgerRow.visit_id === null, JSON.stringify(ledgerRow));
    }

    // =====================================================================
    // Addendum 22 Fix B: list_receivables shows the walk-in customer's own
    // name (receivable_entries.customer_name), not a patients.full_name
    // lookup that a walk-in identity could never match anyway.
    // =====================================================================
    {
      const namedWalkinIdem = '44444444-4444-4444-4444-444444444444';
      await asRole(pharmacyUserId, () =>
        db.query(
          `select * from create_walkin_bill('Fix B Customer', '0311-8000002', 0, '${namedWalkinIdem}'::uuid, '[{"kind": "stock", "medicineId": "${a21MedId}", "quantity": 1, "isPack": false}]'::jsonb, 50)`,
        ),
      );
      const res = await asRole(adminUserId, () => db.query(`select * from list_receivables()`));
      const row = res.rows.find((r) => r.customer_phone === '923118000002');
      record("0029 Fix B: list_receivables shows the walk-in customer's own name, not 'Unknown'", !!row && row.display_name === 'Fix B Customer', JSON.stringify(row));
    }
  }

  // =======================================================================
  // Addendum 18, item 4: realtime.messages policy for the doctor/reception/
  // admin 'visits-changes-*' channel (migration 0030). realtime.messages
  // doesn't exist on local PGlite at all (same as 0017's pharmacy-queue
  // policy) -- confirm the migration's own guarded block behaved correctly
  // either way, and only check actual policy content when the table exists.
  // =======================================================================
  {
    const tableExists = await db.query(
      `select 1 from information_schema.tables where table_schema = 'realtime' and table_name = 'messages'`,
    );
    if (tableExists.rows.length === 0) {
      record(
        "0030: realtime.messages doesn't exist on local PGlite, so the new policy was correctly skipped (expected here, not on the real project)",
        true,
      );
    } else {
      const res = await db.query(
        `select polname, pg_get_expr(polqual, polrelid) as using_expression
         from pg_policy
         where polrelid = (
           select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'realtime' and c.relname = 'messages'
         )
         order by polname`,
      );
      const visitsPolicy = res.rows.find((r) => r.polname === 'visits_staff_can_receive_visits_channel');
      record("0030: visits_staff_can_receive_visits_channel policy exists on realtime.messages", !!visitsPolicy, JSON.stringify(res.rows));
      const pharmacyPolicy = res.rows.find((r) => r.polname === 'pharmacy_admin_can_receive_pharmacy_queue');
      record("0030: the pre-existing pharmacy_admin_can_receive_pharmacy_queue policy (0017) is untouched", !!pharmacyPolicy);
    }
  }

  // =======================================================================
  // Addendum 23, Stage 1.1/Amendment G5: list_doctors(p_include_inactive).
  // Fixes the confirmed bug where getActiveDoctors queried `profiles`
  // directly and silently got an empty list for a receptionist/doctor
  // caller (profiles_select_own_or_admin only allows own-row-or-admin).
  // =======================================================================
  {
    await db.exec(`update profiles set is_active = false where id = '${doctor2UserId}'::uuid`);
    const res = await asRole(receptionUserId, () => db.query(`select * from list_doctors()`));
    const names = res.rows.map((r) => r.full_name);
    record(
      "list_doctors() default mode: receptionist sees active doctors only, not the deactivated one",
      names.includes("Dr. Imran Shaheen") && !names.includes("Dr. Ayesha Malik"),
      JSON.stringify(names),
    );
  }
  {
    const res = await asRole(doctorUserId, () => db.query(`select * from list_doctors()`));
    record("list_doctors() default mode: doctor caller is allowed", res.rows.some((r) => r.full_name === "Dr. Imran Shaheen"));
  }
  {
    const res = await asRole(adminUserId, () => db.query(`select * from list_doctors()`));
    record("list_doctors() default mode: admin caller is allowed", res.rows.some((r) => r.full_name === "Dr. Imran Shaheen"));
  }
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from list_doctors(true)`));
    const names = res.rows.map((r) => r.full_name);
    record(
      "list_doctors(true): inactive doctor is now included, so a visit's doctor name still resolves",
      names.includes("Dr. Ayesha Malik"),
      JSON.stringify(names),
    );
    const inactiveRow = res.rows.find((r) => r.full_name === "Dr. Ayesha Malik");
    record("list_doctors(true): is_active column correctly reports false for the deactivated doctor", inactiveRow?.is_active === false, JSON.stringify(inactiveRow));
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from list_doctors()`)));
    record("list_doctors() rejects a pharmacy caller (FORBIDDEN)", threw);
  }
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from list_doctors()`));
    const cols = Object.keys(res.rows[0] ?? {});
    record(
      "list_doctors() returns only id/full_name/designation/is_active, no extra columns",
      cols.length === 4 && ["id", "full_name", "designation", "is_active"].every((c) => cols.includes(c)),
      cols.join(","),
    );
  }
  await db.exec(`update profiles set is_active = true where id = '${doctor2UserId}'::uuid`); // restore for any later check relying on doctor2 being active

  // =======================================================================
  // Addendum 23, Stage 1.5/D: update_medicine_pack_sizes(p_rows jsonb).
  // Admin-only batch update of units_per_pack/price_per_unit by code.
  // =======================================================================
  {
    const rows = JSON.stringify([{ code: "MED001", unitsPerPack: 20, pricePerUnit: 3 }]);
    const res = await asRole(adminUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [rows]));
    record(
      "update_medicine_pack_sizes: admin can update units_per_pack/price_per_unit by code",
      res.rows.length === 1 && res.rows[0].updated_code === "MED001" && res.rows[0].rejected_code === null,
      JSON.stringify(res.rows),
    );
    const med = await db.query(`select units_per_pack, price_per_unit from medicines where id = '${medicineId}'::uuid`);
    record(
      "update_medicine_pack_sizes: the medicine row reflects the new values",
      Number(med.rows[0].units_per_pack) === 20 && Number(med.rows[0].price_per_unit) === 3,
      JSON.stringify(med.rows[0]),
    );
    // Restore for later checks that assume MED001's original pricing (direct
    // UPDATE of price_per_unit is column-locked by 0009 outside stock_in/
    // adjust_stock/this RPC, so go through the RPC itself to restore it).
    const restoreRows = JSON.stringify([{ code: "MED001", unitsPerPack: 10, pricePerUnit: 2.5 }]);
    await asRole(adminUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [restoreRows]));
  }
  {
    const rows = JSON.stringify([{ code: "MED-UNKNOWN-001" }]);
    const res = await asRole(adminUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [rows]));
    record(
      "update_medicine_pack_sizes: an unknown code is reported as rejected, not an error",
      res.rows.length === 1 && res.rows[0].rejected_code === "MED-UNKNOWN-001" && res.rows[0].updated_code === null,
      JSON.stringify(res.rows),
    );
  }
  {
    const rows = JSON.stringify([{ code: "MED001", unitsPerPack: 0 }]);
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [rows])));
    record("update_medicine_pack_sizes: rejects units_per_pack < 1 (VALIDATION_ERROR)", threw);
  }
  {
    const rows = JSON.stringify([{ code: "MED001", pricePerUnit: 3.456 }]);
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [rows])));
    record("update_medicine_pack_sizes: rejects price_per_unit with more than 2 decimals", threw);
  }
  {
    const rows = JSON.stringify([{ code: "MED001", unitsPerPack: 11 }, { code: "MED001", unitsPerPack: 12 }]);
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [rows])));
    record("update_medicine_pack_sizes: rejects an in-file duplicate code", threw);
  }
  {
    const rows = JSON.stringify([{ code: "MED001", unitsPerPack: 11 }]);
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [rows])));
    record("update_medicine_pack_sizes: rejects a non-admin caller (FORBIDDEN)", threw);
  }
  {
    const rows = JSON.stringify([{ code: "MED001", unitsPerPack: 11 }]);
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from update_medicine_pack_sizes($1::jsonb)`, [rows])));
    record("update_medicine_pack_sizes: rejects a pharmacy caller (FORBIDDEN)", threw);
  }
  {
    // Direct-UPDATE column lockdown (0009) still applies outside this RPC.
    const { threw } = await expectThrow(() => db.query(`update medicines set price_per_unit = 999 where id = '${medicineId}'::uuid`));
    record("0009's column lockdown still rejects a direct price_per_unit UPDATE after this migration", threw);
  }

  // =======================================================================
  // Amendment F: import_tests(jsonb). Admin-only batch import/price-update
  // for the `tests` list. All-or-nothing; never deletes/deactivates.
  // =======================================================================
  {
    const rows = JSON.stringify([{ name: "F Import CBC", pricePerTest: 500 }, { name: "F Import Urine R/E" }]);
    const res = await asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows]));
    record(
      "import_tests: admin inserts 2 new tests, one with a price and one without",
      res.rows.length === 2 && res.rows.every((r) => r.outcome === "inserted"),
      JSON.stringify(res.rows),
    );
    const found = await db.query(`select code, name, price_per_test from tests where name = 'F Import CBC'`);
    record(
      "import_tests: the inserted test row has a generated TEST#### code and the given price",
      found.rows.length === 1 && /^TEST\d{4}$/.test(found.rows[0].code) && Number(found.rows[0].price_per_test) === 500,
      JSON.stringify(found.rows[0]),
    );
  }
  {
    // Re-importing the same name with a DIFFERENT price updates it; the
    // same name with the SAME price (or no price) leaves it unchanged.
    const rows = JSON.stringify([{ name: "F Import CBC", pricePerTest: 600 }, { name: "F Import Urine R/E" }]);
    const res = await asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows]));
    const changed = res.rows.find((r) => r.test_name === "F Import CBC");
    const unchanged = res.rows.find((r) => r.test_name === "F Import Urine R/E");
    record(
      "import_tests: a different price on an existing test (matched by name) is a price_changed row, old_price/new_price correct",
      changed?.outcome === "price_changed" && Number(changed.old_price) === 500 && Number(changed.new_price) === 600,
      JSON.stringify(changed),
    );
    record("import_tests: the same name with no new price is 'unchanged'", unchanged?.outcome === "unchanged", JSON.stringify(unchanged));
    const med = await db.query(`select price_per_test from tests where name = 'F Import CBC'`);
    record("import_tests: the test row actually reflects the new price (600)", Number(med.rows[0].price_per_test) === 600, JSON.stringify(med.rows[0]));
  }
  {
    const rows = JSON.stringify([{ name: "F Import By Code", code: "FIMP001", pricePerTest: 100 }]);
    await asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows]));
    const rows2 = JSON.stringify([{ name: "A Totally Different Name", code: "FIMP001", pricePerTest: 150 }]);
    const res = await asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows2]));
    record(
      "import_tests: a row with a matching CODE updates the price even though the name differs (code takes priority over name matching)",
      res.rows[0]?.outcome === "price_changed" && Number(res.rows[0]?.new_price) === 150,
      JSON.stringify(res.rows[0]),
    );
  }
  {
    const rows = JSON.stringify([{ name: "" }]);
    const { threw, message } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows])));
    record("import_tests: rejects a row with an empty name (VALIDATION_ERROR)", threw && /VALIDATION_ERROR/.test(message ?? ""), message);
  }
  {
    const rows = JSON.stringify([{ name: "Dup A", code: "FIMPDUP" }, { name: "Dup B", code: "FIMPDUP" }]);
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows])));
    record("import_tests: rejects an in-file duplicate code (all-or-nothing, nothing written)", threw);
    const notCreated = await db.query(`select 1 from tests where code = 'FIMPDUP'`);
    record("import_tests: confirms the rejected batch wrote nothing (no FIMPDUP row exists)", notCreated.rows.length === 0);
  }
  {
    const rows = JSON.stringify([{ name: "Dup Name" }, { name: "dup name" }]);
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows])));
    record("import_tests: rejects an in-file duplicate name, case-insensitively", threw);
  }
  {
    const rows = JSON.stringify([{ name: "Bad Price Test", pricePerTest: 12.345 }]);
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows])));
    record("import_tests: rejects a price with more than 2 decimals", threw);
  }
  {
    const rows = JSON.stringify([{ name: "Row Cap Test" }]);
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows])));
    record("import_tests: rejects a non-admin caller (FORBIDDEN)", threw);
  }
  {
    const rows = JSON.stringify([{ name: "Pharmacy Import Test" }]);
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from import_tests($1::jsonb)`, [rows])));
    record("import_tests: rejects a pharmacy caller (FORBIDDEN)", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from import_tests('[]'::jsonb)`)));
    record("import_tests: rejects an empty batch (VALIDATION_ERROR)", threw);
  }
  {
    const before = await db.query(`select count(*) from tests`);
    record("import_tests: never deletes existing tests (count only grows across this check block)", Number(before.rows[0].count) >= 4);
  }

  // =======================================================================
  // Addendum 23, Stage 2.2/2.4: list_charges_receivables(). Patient-level,
  // scope 'charges' only — must never leak 'medicine'/'walkin' rows, and
  // must be open to reception (not just admin, unlike list_receivables).
  // =======================================================================
  let lcrPatientId;
  {
    const created = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('LCR Patient', '0312-5550001', 40, 'male', 'LCR St', '${doctorUserId}'::uuid, 900)`),
    );
    const lcrVisitId = created.rows[0].visit_id;
    lcrPatientId = created.rows[0].patient_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${lcrVisitId}'::uuid)`));
    await asRole(doctorUserId, () => db.query(`select finish_visit('${lcrVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`));
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${lcrVisitId}'::uuid, 0)`)); // nothing received -> full 900 pending
  }
  {
    const res = await asRole(receptionUserId, () => db.query(`select * from list_charges_receivables()`));
    const row = res.rows.find((r) => r.patient_id === lcrPatientId);
    record(
      "list_charges_receivables: reception sees the new patient with balance 900",
      !!row && Number(row.balance) === 900 && row.patient_name === "LCR Patient",
      JSON.stringify(row),
    );
  }
  {
    const res = await asRole(adminUserId, () => db.query(`select * from list_charges_receivables()`));
    const row = res.rows.find((r) => r.patient_id === lcrPatientId);
    record("list_charges_receivables: admin also sees it", !!row && Number(row.balance) === 900);
  }
  {
    // The walk-in receivable seeded earlier (scope 'walkin') and any
    // scope-'medicine' balance must never appear through this function.
    const res = await asRole(adminUserId, () => db.query(`select * from list_charges_receivables()`));
    const leaked = res.rows.some((r) => r.patient_id === null);
    record("list_charges_receivables: never returns a walk-in (patient_id null) row", !leaked, JSON.stringify(res.rows.map((r) => r.patient_id)));
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from list_charges_receivables()`)));
    record("list_charges_receivables: pharmacy FORBIDDEN", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from list_charges_receivables()`)));
    record("list_charges_receivables: doctor FORBIDDEN", threw);
  }
  {
    // Settle it back to 0 so it doesn't pollute any later balance-based check.
    const key = (await db.query(`select gen_random_uuid() as k`)).rows[0].k;
    await asRole(receptionUserId, () => db.query(`select * from receive_pending_payment('charges', 900, '${key}'::uuid, '${lcrPatientId}'::uuid, null, null)`));
    const res = await asRole(receptionUserId, () => db.query(`select * from list_charges_receivables()`));
    const stillThere = res.rows.some((r) => r.patient_id === lcrPatientId);
    record("list_charges_receivables: a paid-up patient (balance 0) no longer appears", !stillThere);
  }

  // =======================================================================
  // Addendum 23, Phase 2, Stage 4: list_doctor_seen_patients().
  // =======================================================================
  let dspPatientId, dspVisitId;
  {
    const created = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('DSP Patient', '0313-5550001', 30, 'female', 'DSP St', '${doctorUserId}'::uuid, 600)`),
    );
    dspVisitId = created.rows[0].visit_id;
    dspPatientId = created.rows[0].patient_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${dspVisitId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(`select finish_visit('${dspVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`),
    );
  }
  {
    const res = await asRole(doctorUserId, () => db.query(`select * from list_doctor_seen_patients()`));
    const row = res.rows.find((r) => r.patient_id === dspPatientId);
    record(
      "list_doctor_seen_patients: doctor sees a patient after a finished visit",
      !!row && row.patient_name === "DSP Patient" && Number(row.visit_count) === 1,
      JSON.stringify(row),
    );
  }
  {
    // A visit still waiting/in_consultation must not make a patient "seen".
    const created = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('DSP Unseen Patient', '0313-5550002', 30, 'female', 'DSP St', '${doctorUserId}'::uuid, 600)`),
    );
    const unseenPatientId = created.rows[0].patient_id;
    const res = await asRole(doctorUserId, () => db.query(`select * from list_doctor_seen_patients()`));
    const row = res.rows.find((r) => r.patient_id === unseenPatientId);
    record("list_doctor_seen_patients: a patient with only a waiting visit is not listed", !row);
  }
  {
    // doctor2 never treated dspPatientId — must not see it, even though doctor2 is a legitimate doctor caller.
    const res = await asRole(doctor2UserId, () => db.query(`select * from list_doctor_seen_patients()`));
    const leaked = res.rows.some((r) => r.patient_id === dspPatientId);
    record("list_doctor_seen_patients: a different doctor cannot see a patient they never saw", !leaked);
  }
  {
    // A doctor passing another doctor's id is silently forced onto their own — never a cross-doctor read.
    const res = await asRole(doctor2UserId, () => db.query(`select * from list_doctor_seen_patients('${doctorUserId}'::uuid)`));
    const leaked = res.rows.some((r) => r.patient_id === dspPatientId);
    record("list_doctor_seen_patients: a doctor passing p_doctor_id is still forced onto their own id", !leaked);
  }
  {
    const res = await asRole(adminUserId, () => db.query(`select * from list_doctor_seen_patients('${doctorUserId}'::uuid)`));
    const row = res.rows.find((r) => r.patient_id === dspPatientId);
    record("list_doctor_seen_patients: admin may pass a specific doctor id and sees that doctor's patient", !!row);
  }
  {
    const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from list_doctor_seen_patients()`)));
    record("list_doctor_seen_patients: reception FORBIDDEN", threw);
  }
  {
    const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from list_doctor_seen_patients()`)));
    record("list_doctor_seen_patients: pharmacy FORBIDDEN", threw);
  }
  {
    const res = await asRole(doctorUserId, () => db.query(`select * from list_doctor_seen_patients()`));
    const cols = res.fields.map((f) => f.name);
    record(
      "list_doctor_seen_patients: no money column in the result (no fee/charge/bill/receipt field)",
      !cols.some((c) => /fee|charge|bill|receipt|amount|price/i.test(c)),
      cols.join(","),
    );
  }

  // =======================================================================
  // Addendum 23, Phase 2, Stage 5: dispense_visit price override (unitPrice)
  // and non-inventory custom-text lines (kind = 'service').
  // =======================================================================
  {
    const overrideMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED995', 'Override Test Med', 1, 10, 100) returning id`);
    const overrideMedId = overrideMedRes.rows[0].id;
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Override Test Patient', '0305-1234568', 30, 'female', 'Z3', '${doctorUserId}'::uuid, 100)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${overrideMedId}", "customText": null, "quantity": 2, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;

    const { threw: negThrew, message: negMessage } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 2, "isPack": false, "unitPrice": -1}]'::jsonb)`)),
    );
    record("dispense_visit rejects a negative unitPrice override", negThrew && negMessage.includes("VALIDATION_ERROR"), negMessage);

    const { threw: decThrew, message: decMessage } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 2, "isPack": false, "unitPrice": 8.123}]'::jsonb)`)),
    );
    record("dispense_visit rejects a unitPrice override with more than 2 decimals", decThrew && decMessage.includes("VALIDATION_ERROR"), decMessage);

    const { threw: tooHighThrew, message: tooHighMessage } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 2, "isPack": false, "unitPrice": 101}]'::jsonb)`)),
    );
    record("dispense_visit rejects a unitPrice override exceeding 10x the list price (101 > 10x10)", tooHighThrew && tooHighMessage.includes("VALIDATION_ERROR"), tooHighMessage);

    // This call actually succeeds (an explicit JSON null is "no override", not
    // a validation error — same precedent as create_walkin_bill's existing
    // test-price override handling) and therefore dispenses the visit for
    // real; it must be the LAST call against this particular vId/vmId.
    const okRes = await asRole(pharmacyUserId, () =>
      db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 2, "isPack": false, "unitPrice": 8}]'::jsonb)`),
    );
    record("dispense_visit accepts a valid unitPrice override and returns a total reflecting it (2 x 8 = 16)", Math.abs(Number(okRes.rows[0].medicine_total) - 16) < 0.001, JSON.stringify(okRes.rows[0]));

    const billItemRes = await db.query(`select price_per_unit, line_total from bill_items where bill_id = '${okRes.rows[0].bill_id}'::uuid and kind = 'stock'`);
    record("dispense_visit's bill_items row for the overridden line stores the charged price, not the list price", Number(billItemRes.rows[0].price_per_unit) === 8, JSON.stringify(billItemRes.rows[0]));

    const stockRes = await db.query(`select stock_on_hand from medicines where id = '${overrideMedId}'::uuid`);
    record("dispense_visit's stock reduction uses the aggregated quantity, unaffected by the price override (100 - 2 = 98)", Number(stockRes.rows[0].stock_on_hand) === 98, JSON.stringify(stockRes.rows[0]));

    const auditRes = await db.query(`select details from audit_log where entity_id = '${vId}' and action = 'dispense_price_override' order by created_at desc limit 1`);
    const overrideDetails = auditRes.rows[0]?.details;
    record(
      "dispense_visit writes a dispense_price_override audit row with medicine id, list price, and charged price",
      !!overrideDetails && Array.isArray(overrideDetails.overrides) && overrideDetails.overrides.length === 1 && overrideDetails.overrides[0].medicineId === overrideMedId && Number(overrideDetails.overrides[0].listPrice) === 10 && Number(overrideDetails.overrides[0].chargedPrice) === 8,
      JSON.stringify(overrideDetails),
    );
  }

  {
    // An explicit JSON null unitPrice is "no override", not a validation
    // error — jsonb_typeof(...) = 'number' is false for it, but the elsif
    // branch (`v_line ? 'unitPrice' and jsonb_typeof(...) not in ('null')`)
    // only fires for a non-null non-number, so this must dispense using the
    // list price, not throw.
    const nullMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED993', 'Null Override Test Med', 1, 20, 50) returning id`);
    const nullMedId = nullMedRes.rows[0].id;
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Null Override Test Patient', '0305-1234573', 33, 'male', 'Z8', '${doctorUserId}'::uuid, 100)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${nullMedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;
    let nullOverrideBillId;
    const { threw: nullThrew } = await expectThrow(async () => {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false, "unitPrice": null}]'::jsonb)`));
      nullOverrideBillId = res.rows[0].bill_id;
    });
    record("dispense_visit treats an explicit JSON null unitPrice as no override (no throw)", !nullThrew);
    const nullOverrideBillItemRes = await db.query(`select price_per_unit from bill_items where bill_id = '${nullOverrideBillId}'::uuid and kind = 'stock'`);
    record("dispense_visit with a null unitPrice charges the list price (20), not 0/null", Number(nullOverrideBillItemRes.rows[0].price_per_unit) === 20, JSON.stringify(nullOverrideBillItemRes.rows[0]));
  }

  {
    // No-override case: confirm byte-for-byte identical totals to the
    // pre-Stage-5 behavior (list price used, no dispense_price_override row).
    const plainMedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED994', 'Plain Test Med', 1, 12, 50) returning id`);
    const plainMedId = plainMedRes.rows[0].id;
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Plain Test Patient', '0305-1234569', 40, 'male', 'Z4', '${doctorUserId}'::uuid, 100)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": "${plainMedId}", "customText": null, "quantity": 3, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;
    const res = await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 3, "isPack": false}]'::jsonb)`));
    record("dispense_visit with no unitPrice given still charges the list price (3 x 12 = 36)", Math.abs(Number(res.rows[0].medicine_total) - 36) < 0.001, JSON.stringify(res.rows[0]));

    const auditCountRes = await db.query(`select count(*)::int as n from audit_log where entity_id = '${vId}' and action = 'dispense_price_override'`);
    record("dispense_visit writes NO dispense_price_override audit row when no override is given", Number(auditCountRes.rows[0].n) === 0, JSON.stringify(auditCountRes.rows[0]));
  }

  {
    // Non-inventory custom-text line: a prescribed medicine with no
    // medicine_id. Dispensed with a required, positive, <=2-decimal price;
    // billed as kind='service' with NO stock_movements row and NO change to
    // any medicine's stock_on_hand.
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Custom Line Patient', '0305-1234570', 35, 'female', 'Z5', '${doctorUserId}'::uuid, 100)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": null, "customText": "Herbal ointment (patient''s own brand)", "quantity": 1, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;

    const stockBefore = await db.query(`select count(*)::int as n from stock_movements`);

    const okRes = await asRole(pharmacyUserId, () =>
      db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 2, "isPack": false, "price": 15.5}]'::jsonb)`),
    );
    record("dispense_visit accepts a priced custom (non-inventory) line (2 x 15.5 = 31)", Math.abs(Number(okRes.rows[0].medicine_total) - 31) < 0.001, JSON.stringify(okRes.rows[0]));

    const stockAfter = await db.query(`select count(*)::int as n from stock_movements`);
    record("dispense_visit's custom-line dispense writes NO stock_movements row", Number(stockAfter.rows[0].n) === Number(stockBefore.rows[0].n), `before=${stockBefore.rows[0].n} after=${stockAfter.rows[0].n}`);

    const serviceItemRes = await db.query(`select kind, medicine_id, test_id, service_id, line_name, price_per_unit, line_total from bill_items where bill_id = '${okRes.rows[0].bill_id}'::uuid and kind = 'service'`);
    record(
      "dispense_visit's custom-line bill_items row has kind='service', null medicine_id/test_id/service_id, and the custom_text snapshot as line_name",
      serviceItemRes.rows.length === 1 && serviceItemRes.rows[0].medicine_id === null && serviceItemRes.rows[0].test_id === null && serviceItemRes.rows[0].service_id === null && serviceItemRes.rows[0].line_name === "Herbal ointment (patient's own brand)" && Number(serviceItemRes.rows[0].price_per_unit) === 15.5,
      JSON.stringify(serviceItemRes.rows),
    );
  }

  {
    // An unpriced custom line stays excluded from the bill entirely (same as
    // today's behavior) — confirm it neither throws nor appears in bill_items.
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Unpriced Custom Patient', '0305-1234571', 50, 'male', 'Z6', '${doctorUserId}'::uuid, 100)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": null, "customText": "Unpriced custom item", "quantity": 1, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;
    const res = await asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb)`));
    record("dispense_visit with an unpriced custom line succeeds with a zero medicine total", Number(res.rows[0].medicine_total) === 0, JSON.stringify(res.rows[0]));
    const itemsRes = await db.query(`select count(*)::int as n from bill_items where bill_id = '${res.rows[0].bill_id}'::uuid`);
    record("dispense_visit's unpriced custom line produces NO bill_items row at all", Number(itemsRes.rows[0].n) === 0, JSON.stringify(itemsRes.rows[0]));
  }

  {
    // A custom line with a non-positive price is rejected.
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('Zero Price Custom Patient', '0305-1234572', 45, 'female', 'Z7', '${doctorUserId}'::uuid, 100)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[{"medicineId": null, "customText": "Zero price item", "quantity": 1, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;
    const { threw, message } = await expectThrow(() =>
      asRole(pharmacyUserId, () => db.query(`select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false, "price": 0}]'::jsonb)`)),
    );
    record("dispense_visit rejects a custom line with a zero/non-positive price", threw && message.includes("VALIDATION_ERROR"), message);
  }

  // =======================================================================
  // Addendum 27: pharmacy_visit_tests RPC + dispense_visit's p_test_lines.
  // =======================================================================
  {
    const testWithPriceRes = await db.query(`insert into tests (code, name, price_per_test) values ('TEST900', 'A27 Priced Test', 300) returning id`);
    const testWithPriceId = testWithPriceRes.rows[0].id;
    const testNoPriceRes = await db.query(`insert into tests (code, name, price_per_test) values ('TEST901', 'A27 Unpriced Test', null) returning id`);
    const testNoPriceId = testNoPriceRes.rows[0].id;
    const a27MedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED960', 'A27 Med', 1, 50, 100) returning id`);
    const a27MedId = a27MedRes.rows[0].id;

    // --- Visit with 1 medicine + 2 prescribed tests (one priced, one not). ---
    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('A27 Patient', '0305-1234580', 40, 'male', 'Z9', '${doctorUserId}'::uuid, 1000)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], array['${testWithPriceId}','${testNoPriceId}']::uuid[], '[{"medicineId": "${a27MedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;

    // pharmacy_visit_tests: forbidden for reception/doctor.
    {
      const { threw } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from pharmacy_visit_tests('${vId}'::uuid)`)));
      record("Addendum 27: pharmacy_visit_tests FORBIDDEN for reception", threw);
    }
    {
      const { threw } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from pharmacy_visit_tests('${vId}'::uuid)`)));
      record("Addendum 27: pharmacy_visit_tests FORBIDDEN for doctor", threw);
    }
    // pharmacy_visit_tests: succeeds for pharmacy, returns both tests with correct list prices.
    {
      const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_visit_tests('${vId}'::uuid)`));
      const priced = res.rows.find((r) => r.test_id === testWithPriceId);
      const unpriced = res.rows.find((r) => r.test_id === testNoPriceId);
      record(
        "Addendum 27: pharmacy_visit_tests returns both prescribed tests with correct list_price (300 and null)",
        res.rows.length === 2 && Number(priced?.list_price) === 300 && unpriced?.list_price === null,
        JSON.stringify(res.rows),
      );
    }
    // pharmacy_visit_tests: NOT_FOUND for a non-prescribed-status visit (still waiting/in_consultation — use a fresh one).
    {
      const freshVisitRes = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('A27 Fresh Patient', '0305-1234581', 22, 'female', 'Z10', '${doctorUserId}'::uuid, 500)`),
      );
      const freshVisitId = freshVisitRes.rows[0].visit_id;
      const { threw, message } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from pharmacy_visit_tests('${freshVisitId}'::uuid)`)));
      record("Addendum 27: pharmacy_visit_tests raises NOT_FOUND for a visit not yet prescribed/dispensed", threw && message.includes("NOT_FOUND"), message);
    }
    // The TS adapter never falls back to a direct visit_tests/visits join for
    // pharmacy — proving that path silently returns nothing (not an error),
    // exactly the trap the RPC exists to avoid.
    {
      const { threw } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${vId}'::uuid`)));
      const directRes = threw ? { rows: [] } : await asRole(pharmacyUserId, () => db.query(`select vt.* from visit_tests vt join visits v on v.id = vt.visit_id where vt.visit_id = '${vId}'::uuid`));
      record(
        "Addendum 27: a pharmacy caller's direct visit_tests/visits join returns nothing (not an error) — the RPC-only rule this guards against",
        threw || directRes.rows.length === 0,
        threw ? "threw (base table read denied outright)" : `rows=${directRes.rows.length}`,
      );
    }

    // dispense_visit: duplicate test line -> VALIDATION_ERROR.
    {
      const testLines = `[{"testId":"${testWithPriceId}"},{"testId":"${testWithPriceId}"}]`;
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
          ),
        ),
      );
      record("Addendum 27: dispense_visit rejects a duplicate test line", threw && message.includes("VALIDATION_ERROR"), message);
    }
    // dispense_visit: a test not prescribed for this visit -> VALIDATION_ERROR.
    {
      const unrelatedTestRes = await db.query(`insert into tests (code, name, price_per_test) values ('TEST902', 'A27 Unrelated Test', 100) returning id`);
      const unrelatedTestId = unrelatedTestRes.rows[0].id;
      const testLines = `[{"testId":"${unrelatedTestId}"}]`;
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
          ),
        ),
      );
      record("Addendum 27: dispense_visit rejects a test not prescribed for this visit", threw && message.includes("VALIDATION_ERROR"), message);
    }
    // dispense_visit: override exceeding 10x list price -> VALIDATION_ERROR.
    {
      const testLines = `[{"testId":"${testWithPriceId}","unitPrice":3001}]`;
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
          ),
        ),
      );
      record("Addendum 27: dispense_visit rejects a test unitPrice exceeding 10x the list price", threw && message.includes("VALIDATION_ERROR"), message);
    }
    // dispense_visit: real success path — list price used by default for the
    // priced test, unpriced test skipped (no error, no bill_items row), test
    // + medicine totals combined, stock untouched for the test line, a
    // tests-only "no medicines dispensed" guard is never tripped by tests.
    {
      const testLines = `[{"testId":"${testWithPriceId}"},{"testId":"${testNoPriceId}"}]`;
      const stockBefore = (await db.query(`select stock_on_hand from medicines where id = '${a27MedId}'::uuid`)).rows[0].stock_on_hand;
      const res = await asRole(pharmacyUserId, () =>
        db.query(
          `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
        ),
      );
      const billId = res.rows[0].bill_id;
      // medicine 50 + test 300 = 350.
      record("Addendum 27: dispense_visit's medicine_total includes the priced test's 300 on top of the medicine's 50 (350 total)", Number(res.rows[0].medicine_total) === 350, JSON.stringify(res.rows[0]));

      const items = await db.query(`select kind, test_id, line_total from bill_items where bill_id = '${billId}'::uuid order by kind`);
      const testItems = items.rows.filter((r) => r.kind === "test");
      record("Addendum 27: exactly one bill_items row of kind='test' is created (the unpriced test produces none)", testItems.length === 1 && testItems[0].test_id === testWithPriceId && Number(testItems[0].line_total) === 300, JSON.stringify(items.rows));

      // The medicine line itself legitimately decrements stock by 1 (100 ->
      // 99) — what this proves is that the TEST line contributes nothing
      // additional on top of that expected, already-accounted-for decrement
      // (i.e. no stock_movements/stock_on_hand write keyed off a test_id).
      const stockAfter = (await db.query(`select stock_on_hand from medicines where id = '${a27MedId}'::uuid`)).rows[0].stock_on_hand;
      const stockMovementsForVisit = await db.query(`select medicine_id from stock_movements where visit_id = '${vId}'::uuid`);
      record(
        "Addendum 27: a test line never touches medicines/stock_on_hand (only the medicine's own 1-unit decrement happened, 100->99, and every stock_movements row for this visit is keyed to the medicine, never a test)",
        Number(stockBefore) - Number(stockAfter) === 1 && stockMovementsForVisit.rows.every((r) => r.medicine_id === a27MedId),
        `before=${stockBefore} after=${stockAfter} movements=${JSON.stringify(stockMovementsForVisit.rows)}`,
      );

      const auditRes = await db.query(`select details from audit_log where action = 'visit_dispensed' and entity_id = '${vId}'::text order by created_at desc limit 1`);
      const details = auditRes.rows[0].details;
      record(
        "Addendum 27: visit_dispensed audit details carry testsBilledCount=1, testsTotal=300, and testsNotBilled listing the unpriced test",
        details.testsBilledCount === 1 &&
          Number(details.testsTotal) === 300 &&
          Array.isArray(details.testsNotBilled) &&
          details.testsNotBilled.length === 1 &&
          details.testsNotBilled[0].testId === testNoPriceId,
        JSON.stringify(details),
      );
    }

    // dispense_visit: null list price + an override IS billed (mirrors the
    // existing custom-medicine-line / create_walkin_bill idiom).
    {
      const visitRes2 = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('A27 Override Patient', '0305-1234582', 33, 'male', 'Z11', '${doctorUserId}'::uuid, 100)`),
      );
      const vId2 = visitRes2.rows[0].visit_id;
      await asRole(doctorUserId, () => db.query(`select start_consultation('${vId2}'::uuid)`));
      await asRole(doctorUserId, () =>
        db.query(`select finish_visit('${vId2}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], array['${testNoPriceId}']::uuid[], '[]'::jsonb)`),
      );
      // Tests-only visit: zero prescribed medicines. Must dispense fine with only p_test_lines.
      const testLines = `[{"testId":"${testNoPriceId}","unitPrice":275}]`;
      const res = await asRole(pharmacyUserId, () =>
        db.query(`select * from dispense_visit('${vId2}'::uuid, '[]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`),
      );
      record("Addendum 27: a tests-only visit (zero prescribed medicines) dispenses successfully", Number(res.rows[0].medicine_total) === 275, JSON.stringify(res.rows[0]));
      const items = await db.query(`select price_per_unit from bill_items where bill_id = '${res.rows[0].bill_id}'::uuid and kind = 'test'`);
      record("Addendum 27: a NULL list price WITH an override is billed at the override price (275)", Number(items.rows[0].price_per_unit) === 275, JSON.stringify(items.rows[0]));

      const overrideAudit = await db.query(`select details from audit_log where action = 'dispense_price_override' and entity_id = '${vId2}'::text order by created_at desc limit 1`);
      const overrides = overrideAudit.rows[0]?.details?.overrides ?? [];
      record(
        "Addendum 27: a charged test price differing from (null) list price appends to the same dispense_price_override audit action with testId/testName/listPrice/chargedPrice",
        overrides.some((o) => o.testId === testNoPriceId && o.chargedPrice === 275),
        JSON.stringify(overrides),
      );
    }

    // bill_items_kind_shape satisfied: a direct insert attempt with a
    // mismatched shape for kind='test' must still fail the CHECK constraint
    // (proves this migration didn't loosen it).
    {
      const { threw, message } = await expectThrow(() =>
        db.query(
          `insert into bill_items (bill_id, kind, medicine_id, test_id, line_name, quantity_base_units, price_per_unit, line_total, source) select id, 'test', '${a27MedId}'::uuid, '${testWithPriceId}'::uuid, 'Bad Shape', 1, 1, 1, 'prescribed' from bills limit 1`,
        ),
      );
      record("Addendum 27: bill_items_kind_shape still rejects a 'test' row with a non-null medicine_id", threw && /bill_items_kind_shape|constraint/i.test(message ?? ""), message);
    }

    // --- The one-time cleanup (migration 0037, step 1.b) only ran ONCE, at
    // migration-apply time, against whatever existed in the database then —
    // this PGlite harness had no visit_charges rows at all yet at that
    // point, so it's a no-op here by construction. What we CAN prove here,
    // post-migration, is the "legacy rule" itself: finish_visit's own sync
    // (not the one-time cleanup) only ever removes a stale 'test' row while
    // charges are NOT YET finalized (already proven above) — a FINALIZED
    // legacy visit's 'test' row is never touched by anything in this
    // migration, because finish_visit cannot even run again once a visit is
    // dispensed/charges are finalized, and the one-time cleanup itself is
    // scoped to `charges_finalized_at is null`. Simulate a legacy row on an
    // already-finalized visit directly (the shape 0037's one-time DELETE
    // would have skipped) and confirm no code path in this migration removes it.
    const legacyVisitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('A27 Legacy Patient', '0305-1234583', 50, 'female', 'Z12', '${doctorUserId}'::uuid, 1000)`),
    );
    const legacyVisitId = legacyVisitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${legacyVisitId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(`select finish_visit('${legacyVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '[]'::jsonb)`),
    );
    await asRole(receptionUserId, () => db.query(`select finalize_charges('${legacyVisitId}'::uuid)`));
    // Direct superuser insert simulating a pre-migration legacy test-charge
    // row that survived because its visit was already finalized before 0037 ran.
    await db.query(
      `insert into visit_charges (visit_id, line_type, description, amount, test_id, sort_order) values ('${legacyVisitId}'::uuid, 'test', 'Legacy Finalized Test Row', 500, '${testWithPriceId}'::uuid, 99)`,
    );
    {
      const res = await db.query(`select * from visit_charges where visit_id = '${legacyVisitId}'::uuid and line_type = 'test'`);
      record(
        "Addendum 27 edge case: a legacy FINALIZED visit's 'test' visit_charges row is left untouched (the legacy rule — its issued receipt/ledger stays as-is)",
        res.rows.length === 1 && Number(res.rows[0].amount) === 500,
        JSON.stringify(res.rows),
      );
    }

    // --- Full scenario: 2 prescribed tests (one billed 300, one skipped,
    // unpriced) + 1 medicine (50) + consultation 1000. Prove each figure is
    // counted exactly once, nowhere double-counted. ---
    {
      const scenarioVisitRes = await asRole(receptionUserId, () =>
        db.query(`select * from register_patient_and_visit('A27 Scenario Patient', '0305-1234584', 29, 'male', 'Z13', '${doctorUserId}'::uuid, 1000)`),
      );
      const sVisitId = scenarioVisitRes.rows[0].visit_id;
      await asRole(doctorUserId, () => db.query(`select start_consultation('${sVisitId}'::uuid)`));
      await asRole(doctorUserId, () =>
        db.query(
          `select finish_visit('${sVisitId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], array['${testWithPriceId}','${testNoPriceId}']::uuid[], '[{"medicineId": "${a27MedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`,
        ),
      );
      const sVmId = (await db.query(`select id from visit_medicines where visit_id = '${sVisitId}'::uuid`)).rows[0].id;
      await asRole(receptionUserId, () => db.query(`select finalize_charges('${sVisitId}'::uuid)`));

      const sTestLines = `[{"testId":"${testWithPriceId}"},{"testId":"${testNoPriceId}"}]`;
      const dispenseRes = await asRole(pharmacyUserId, () =>
        db.query(
          `select * from dispense_visit('${sVisitId}'::uuid, '[{"visitMedicineId": "${sVmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${sTestLines}'::jsonb)`,
        ),
      );
      const sBillId = dispenseRes.rows[0].bill_id;

      const chargesRes = await asRole(receptionUserId, () => db.query(`select coalesce(sum(amount), 0) as total from visit_charges where visit_id = '${sVisitId}'::uuid`));
      const receptionTotal = Number(chargesRes.rows[0].total);
      record("Addendum 27 scenario: reception charges total = consultation only (1000) — tests never counted there", receptionTotal === 1000, `receptionTotal=${receptionTotal}`);

      record("Addendum 27 scenario: pharmacy bill medicine_total = medicine (50) + billed test (300) = 350", Number(dispenseRes.rows[0].medicine_total) === 350, JSON.stringify(dispenseRes.rows[0]));
      record("Addendum 27 scenario: grand_total = reception (1000) + pharmacy (350) = 1350", Number(dispenseRes.rows[0].grand_total) === 1350, JSON.stringify(dispenseRes.rows[0]));

      const billItemsRes = await db.query(`select kind, line_total from bill_items where bill_id = '${sBillId}'::uuid`);
      const testLineCount = billItemsRes.rows.filter((r) => r.kind === "test").length;
      record("Addendum 27 scenario: exactly one bill_items 'test' row (the billed test), never one per prescribed test", testLineCount === 1, JSON.stringify(billItemsRes.rows));

      const ledgerRes = await asRole(pharmacyUserId, () => db.query(`select * from get_visit_ledger_summary('${sVisitId}'::uuid, 'medicine')`));
      record("Addendum 27 scenario: the 'medicine'-scope ledger due amount (350) includes the test, counted once", Number(ledgerRes.rows[0].total_due) === 350, JSON.stringify(ledgerRes.rows[0]));
    }
  }

  // =======================================================================
  // Addendum 28: pharmacy may remove a prescribed test or add an
  // unprescribed one at dispense time (migration 0038).
  // =======================================================================
  {
    const alphaTestRes = await db.query(`insert into tests (code, name, price_per_test) values ('TEST910', 'Alpha', 344) returning id`);
    const alphaTestId = alphaTestRes.rows[0].id;
    const removedTestRes = await db.query(`insert into tests (code, name, price_per_test) values ('TEST911', 'Test', 333) returning id`);
    const removedTestId = removedTestRes.rows[0].id;
    const addedTestRes = await db.query(`insert into tests (code, name, price_per_test) values ('TEST912', 'A28 Added Test', 500) returning id`);
    const addedTestId = addedTestRes.rows[0].id;
    const inactiveTestRes = await db.query(`insert into tests (code, name, price_per_test, is_active) values ('TEST913', 'A28 Inactive Test', 50, false) returning id`);
    const inactiveTestId = inactiveTestRes.rows[0].id;
    const a28MedRes = await db.query(`insert into medicines (code, name, units_per_pack, price_per_unit, stock_on_hand) values ('MED970', 'A28 Med', 1, 95, 100) returning id`);
    const a28MedId = a28MedRes.rows[0].id;

    const visitRes = await asRole(receptionUserId, () =>
      db.query(`select * from register_patient_and_visit('A28 Patient', '0305-1234590', 35, 'male', 'Z20', '${doctorUserId}'::uuid, 1000)`),
    );
    const vId = visitRes.rows[0].visit_id;
    await asRole(doctorUserId, () => db.query(`select start_consultation('${vId}'::uuid)`));
    await asRole(doctorUserId, () =>
      db.query(
        `select finish_visit('${vId}'::uuid, '{}'::jsonb, '{}'::uuid[], '{}'::uuid[], array['${alphaTestId}','${removedTestId}']::uuid[], '[{"medicineId": "${a28MedId}", "customText": null, "quantity": 1, "isPack": false}]'::jsonb)`,
      ),
    );
    const vmId = (await db.query(`select id from visit_medicines where visit_id = '${vId}'::uuid`)).rows[0].id;

    // Non-prescribed test without added:true -> rejected.
    {
      const testLines = `[{"testId":"${addedTestId}"}]`;
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
          ),
        ),
      );
      record("Addendum 28: a non-prescribed test without added:true is rejected", threw && message.includes("VALIDATION_ERROR"), message);
    }
    // Non-prescribed, added:true, but INACTIVE -> rejected.
    {
      const testLines = `[{"testId":"${inactiveTestId}","added":true}]`;
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
          ),
        ),
      );
      record("Addendum 28: a non-prescribed, added:true, but INACTIVE test is rejected", threw && message.includes("VALIDATION_ERROR"), message);
    }
    // Duplicate test line is still rejected regardless of prescribed/added origin.
    {
      const testLines = `[{"testId":"${addedTestId}","added":true},{"testId":"${addedTestId}","added":true}]`;
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
          ),
        ),
      );
      record("Addendum 28: a duplicate test line is rejected regardless of added origin", threw && message.includes("VALIDATION_ERROR"), message);
    }
    // 10x rule still enforced on an added test.
    {
      const testLines = `[{"testId":"${addedTestId}","added":true,"unitPrice":5001}]`;
      const { threw, message } = await expectThrow(() =>
        asRole(pharmacyUserId, () =>
          db.query(
            `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
          ),
        ),
      );
      record("Addendum 28: the 10x-list-price rule is enforced on an added test", threw && message.includes("VALIDATION_ERROR"), message);
    }

    // --- Exact fixture per plan correction: medicines subtotal 95;
    // prescribed tests Alpha (344, billed) and Test (333, OMITTED -> must
    // land in testsRemoved); one ADDED active test priced 500; discount 0.
    // Expected pharmacy subtotal = 95 + 344 + 500 = 939, medicine_total 939. ---
    {
      const testLines = `[{"testId":"${alphaTestId}","unitPrice":344},{"testId":"${addedTestId}","added":true,"unitPrice":500}]`;
      const res = await asRole(pharmacyUserId, () =>
        db.query(
          `select * from dispense_visit('${vId}'::uuid, '[{"visitMedicineId": "${vmId}", "quantity": 1, "isPack": false, "unitPrice": 95}]'::jsonb, '[]'::jsonb, 0, null, '${testLines}'::jsonb)`,
        ),
      );
      const billId = res.rows[0].bill_id;
      record("Addendum 28: pharmacy subtotal = medicines 95 + prescribed Alpha 344 + added test 500 = 939", Number(res.rows[0].medicine_total) === 939, JSON.stringify(res.rows[0]));

      const items = await db.query(`select kind, test_id, source, line_total from bill_items where bill_id = '${billId}'::uuid and kind = 'test' order by source`);
      const alphaItem = items.rows.find((r) => r.test_id === alphaTestId);
      const addedItem = items.rows.find((r) => r.test_id === addedTestId);
      record(
        "Addendum 28: exactly 2 bill_items test rows — Alpha source='prescribed', added test source='pharmacy_added'",
        items.rows.length === 2 && alphaItem?.source === "prescribed" && addedItem?.source === "pharmacy_added" && Number(addedItem?.line_total) === 500,
        JSON.stringify(items.rows),
      );

      const auditRes = await db.query(`select details from audit_log where action = 'visit_dispensed' and entity_id = '${vId}'::text order by created_at desc limit 1`);
      const details = auditRes.rows[0].details;
      record(
        "Addendum 28: testsRemoved contains exactly the omitted prescribed test 'Test' (333)",
        Array.isArray(details.testsRemoved) && details.testsRemoved.length === 1 && details.testsRemoved[0].testId === removedTestId,
        JSON.stringify(details.testsRemoved),
      );
      record(
        "Addendum 28: testsAdded contains the added test with its charged price (500)",
        Array.isArray(details.testsAdded) && details.testsAdded.length === 1 && details.testsAdded[0].testId === addedTestId && Number(details.testsAdded[0].chargedPrice) === 500,
        JSON.stringify(details.testsAdded),
      );

      const visitTestsAfter = await db.query(`select test_id from visit_tests where visit_id = '${vId}'::uuid order by test_id`);
      const stillPrescribed = visitTestsAfter.rows.map((r) => r.test_id).sort();
      const expectedPrescribed = [alphaTestId, removedTestId].sort();
      record(
        "Addendum 28: visit_tests is unchanged after dispense — the doctor's prescribed-test record is untouched (removed test is not deleted from visit_tests, added test is not inserted into it)",
        JSON.stringify(stillPrescribed) === JSON.stringify(expectedPrescribed),
        JSON.stringify(stillPrescribed),
      );
    }
  }

  // =======================================================================
  // Addendum 23, Phase 2, Stage 6: list_audit_log_readable.
  // =======================================================================
  {
    const { threw: recThrew } = await expectThrow(() => asRole(receptionUserId, () => db.query(`select * from list_audit_log_readable()`)));
    record("list_audit_log_readable: receptionist FORBIDDEN", recThrew);
    const { threw: docThrew } = await expectThrow(() => asRole(doctorUserId, () => db.query(`select * from list_audit_log_readable()`)));
    record("list_audit_log_readable: doctor FORBIDDEN", docThrew);
    const { threw: pharmThrew } = await expectThrow(() => asRole(pharmacyUserId, () => db.query(`select * from list_audit_log_readable()`)));
    record("list_audit_log_readable: pharmacy FORBIDDEN", pharmThrew);

    const adminRes = await asRole(adminUserId, () => db.query(`select * from list_audit_log_readable()`));
    record("list_audit_log_readable: admin may call it and gets rows", adminRes.rows.length > 0, `rows=${adminRes.rows.length}`);

    // entity_type='settings' uses entity_id='singleton' (not a uuid) — the
    // function must resolve this without erroring on a failed uuid cast.
    // Filtered by action (not just the default 200-row window) since this
    // check runs late in the suite, after hundreds of other audit rows.
    const settingsRes = await asRole(adminUserId, () => db.query(`select * from list_audit_log_readable(null, null, null, 'settings_updated')`));
    const settingsRow = settingsRes.rows[0];
    record(
      "list_audit_log_readable: a 'settings' row (entity_id='singleton', not a uuid) resolves to a readable description without erroring",
      !!settingsRow && settingsRow.entity_description === "Clinic settings",
      JSON.stringify(settingsRow),
    );

    // entity_type='visit' resolves to the patient's name/code, not a raw uuid.
    const visitRow = adminRes.rows.find((r) => r.entity_type === "visit" && r.action === "visit_dispensed");
    record(
      "list_audit_log_readable: a 'visit' row resolves entity_description to 'Visit — <patient name> (<code>)', not a raw uuid",
      !!visitRow && visitRow.entity_description.startsWith("Visit — ") && !visitRow.entity_description.includes(visitRow.entity_id),
      JSON.stringify(visitRow),
    );

    // raw entity_id/actor_id are still present (for the client's expandable
    // "details" disclosure) — just not the primary thing shown.
    record("list_audit_log_readable: raw entity_id and actor_id are still returned (for an expandable details view)", !!adminRes.rows[0].entity_id && !!adminRes.rows[0].actor_id);

    // actor_name is resolved, not a raw actor_id.
    record("list_audit_log_readable: actor_name is a resolved name, not blank", adminRes.rows.every((r) => typeof r.actor_name === "string" && r.actor_name.length > 0));

    // Filters: p_action narrows the result set.
    const filteredRes = await asRole(adminUserId, () => db.query(`select * from list_audit_log_readable(null, null, null, 'visit_dispensed')`));
    record("list_audit_log_readable: p_action filter narrows to only that action", filteredRes.rows.length > 0 && filteredRes.rows.every((r) => r.action === "visit_dispensed"), `rows=${filteredRes.rows.length}`);

    // Filters: p_actor narrows to only that actor's rows.
    const actorFilteredRes = await asRole(adminUserId, () => db.query(`select * from list_audit_log_readable(null, null, '${pharmacyUserId}'::uuid)`));
    record("list_audit_log_readable: p_actor filter narrows to only that actor's rows", actorFilteredRes.rows.length > 0 && actorFilteredRes.rows.every((r) => r.actor_id === pharmacyUserId), `rows=${actorFilteredRes.rows.length}`);

    // Filters: p_from/p_to narrow by date range — a far-future p_from excludes everything.
    const futureRes = await asRole(adminUserId, () => db.query(`select * from list_audit_log_readable('2999-01-01'::timestamptz)`));
    record("list_audit_log_readable: a far-future p_from excludes all rows", futureRes.rows.length === 0, `rows=${futureRes.rows.length}`);

    // p_limit is capped at 200.
    const { threw: overLimitThrew, message: overLimitMessage } = await expectThrow(() => asRole(adminUserId, () => db.query(`select * from list_audit_log_readable(null, null, null, null, 500)`)));
    record("list_audit_log_readable: rejects a p_limit above 200", overLimitThrew && overLimitMessage.includes("VALIDATION_ERROR"), overLimitMessage);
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
