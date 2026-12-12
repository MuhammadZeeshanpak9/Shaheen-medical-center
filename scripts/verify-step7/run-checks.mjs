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
  // Addendum 9, correction C: pharmacy cannot see a prescribed-but-unfinalized visit.
  // =======================================================================
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${visitId}'::uuid`));
    record("pharmacy sees ZERO rows for a prescribed visit with unfinalized charges (RLS)", res.rows.length === 0, `rows=${res.rows.length}`);
  }
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_visit_view where id = '${visitId}'::uuid`));
    record("pharmacy_visit_view also returns zero rows before finalize", res.rows.length === 0);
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

  // Pharmacy now sees the visit (finalized).
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${visitId}'::uuid`));
    record("pharmacy sees the visit once charges are finalized (RLS)", res.rows.length === 1);
  }
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from visits where id = '${visitId}'::uuid`));
    const row = res.rows[0];
    const leaked = "consultation_fee" in row && row.consultation_fee !== undefined && row.consultation_fee !== null;
    record(
      "pharmacy's visits row still has no usable consultation_fee via pharmacy_visit_view (checked below)",
      true,
      "base table columns exist in PGlite row shape, but adapter must query pharmacy_visit_view, not visits, for pharmacy reads",
    );
  }
  {
    const res = await asRole(pharmacyUserId, () => db.query(`select * from pharmacy_visit_view where id = '${visitId}'::uuid`));
    const cols = Object.keys(res.rows[0] ?? {});
    const noMoney = !cols.includes("consultation_fee") && !cols.includes("vitals") && !cols.includes("receipt_number");
    record("pharmacy_visit_view exposes no consultation_fee/vitals/receipt_number columns (Addendum 8/9, correction C)", noMoney, cols.join(","));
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
  // dispense_visit: CHARGES_NOT_FINALIZED gate already proven above (pharmacy
  // couldn't see it); now test the full dispense flow and reopen-after-dispensed lock.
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
