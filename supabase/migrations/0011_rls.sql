-- RLS policies — Step 7. All tables: RLS enabled, anon has no table access at all
-- (REVOKE ALL from anon); real access is either RLS-scoped authenticated reads
-- or through the RPCs (which are SECURITY DEFINER and bypass RLS internally,
-- but still perform their own role checks against current_profile_role()).

alter table profiles enable row level security;
alter table patients enable row level security;
alter table symptoms enable row level security;
alter table diagnoses enable row level security;
alter table tests enable row level security;
alter table clinical_signs enable row level security;
alter table medicines enable row level security;
alter table visits enable row level security;
alter table visit_symptoms enable row level security;
alter table visit_diagnoses enable row level security;
alter table visit_tests enable row level security;
alter table visit_medicines enable row level security;
alter table visit_charges enable row level security;
alter table stock_movements enable row level security;
alter table bills enable row level security;
alter table bill_items enable row level security;
alter table app_settings enable row level security;
alter table audit_log enable row level security;

revoke all on all tables in schema public from anon;
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated; -- narrowed per-table by RLS below
grant usage, select on all sequences in schema public to authenticated;

-- ---------------------------------------------------------------------------
-- profiles: each user reads their own row; admin reads all. No client writes
-- (user management goes through server actions using the service-role client).
-- ---------------------------------------------------------------------------
create policy profiles_select_own_or_admin on profiles for select
  using (id = auth.uid() or current_profile_role() = 'admin');

-- ---------------------------------------------------------------------------
-- patients: receptionist/admin read all; doctor reads only patients they have
-- a visit with (via doctor_patient_visit_history, not a blanket policy here);
-- pharmacy's column-restricted view is defined separately below.
-- Writes: receptionist/admin (via RPCs; direct UPDATE also allowed to match
-- updatePatient's shape, still role-gated).
-- ---------------------------------------------------------------------------
create policy patients_select_reception_admin on patients for select
  using (current_profile_role() in ('receptionist', 'admin'));

create policy patients_select_doctor_own on patients for select
  using (current_profile_role() = 'doctor' and exists (
    select 1 from visits v where v.patient_id = patients.id and v.doctor_id = auth.uid()
  ));

-- Needed because pharmacy_patient_view is security_invoker (Addendum 9, correction
-- B) — the view enforces, rather than bypasses, this base-table policy, so pharmacy
-- needs its own scoped SELECT grant on patients, matching the view's own condition.
-- Pharmacy sees a visit's patient as soon as the doctor finishes it — in parallel
-- with reception, not gated on reception having finalized charges first.
create policy patients_select_pharmacy_scoped on patients for select
  using (current_profile_role() = 'pharmacy' and exists (
    select 1 from visits v
    where v.patient_id = patients.id
      and (v.status = 'prescribed' or v.status = 'dispensed')
  ));

create policy patients_write_reception_admin on patients for update
  using (current_profile_role() in ('receptionist', 'admin'));

create policy patients_insert_reception_admin on patients for insert
  with check (current_profile_role() in ('receptionist', 'admin'));

-- Pharmacy's patient visibility — only full_name/patient_code, via a security_invoker
-- view (Addendum 9, correction B), scoped to patients who have a pharmacy-visible visit.
create view pharmacy_patient_view with (security_invoker = true) as
  select p.id, p.patient_code, p.full_name
  from patients p
  where exists (
    select 1 from visits v
    where v.patient_id = p.id
      and (v.status = 'prescribed' or v.status = 'dispensed')
  );
grant select on pharmacy_patient_view to authenticated;

-- ---------------------------------------------------------------------------
-- symptoms / diagnoses / tests / clinical_signs: every authenticated staff
-- role reads all (active + inactive, so history still resolves names); writes
-- go through RPCs only (no direct table write policy for any role).
-- ---------------------------------------------------------------------------
create policy symptoms_select_all on symptoms for select using (current_profile_role() is not null);
create policy diagnoses_select_all on diagnoses for select using (current_profile_role() is not null);
create policy tests_select_all on tests for select using (current_profile_role() is not null);
create policy clinical_signs_select_all on clinical_signs for select using (current_profile_role() is not null);

-- ---------------------------------------------------------------------------
-- medicines: pharmacy/admin/doctor/receptionist can all read (search, pricing
-- display where allowed); writes to stock_on_hand/price_per_unit are further
-- locked down at the column/trigger level (migration 0009) regardless of RLS.
-- ---------------------------------------------------------------------------
create policy medicines_select_all on medicines for select using (current_profile_role() is not null);
create policy medicines_write_pharmacy_admin on medicines for update using (current_profile_role() in ('pharmacy', 'admin'));
create policy medicines_insert_admin on medicines for insert with check (current_profile_role() = 'admin');

-- ---------------------------------------------------------------------------
-- visits: receptionist/admin read all; doctor reads only their own visits;
-- pharmacy's visibility is enforced in RLS itself (Addendum 7/9, correction C),
-- not only in application code: SELECT where status = 'prescribed' OR 'dispensed'.
-- Pharmacy sees a visit as soon as the doctor finishes it — in parallel with
-- reception's charges-finalize step, not gated behind it.
-- Writes route through RPCs; the BEFORE UPDATE trigger (migration 0005) enforces
-- the transition matrix regardless of which policy allowed the UPDATE through.
-- ---------------------------------------------------------------------------
create policy visits_select_reception_admin on visits for select
  using (current_profile_role() in ('receptionist', 'admin'));

create policy visits_select_doctor_own on visits for select
  using (current_profile_role() = 'doctor' and doctor_id = auth.uid());

create policy visits_select_pharmacy_scoped on visits for select
  using (
    current_profile_role() = 'pharmacy'
    and (status = 'prescribed' or status = 'dispensed')
  );

create policy visits_write_staff on visits for update
  using (current_profile_role() in ('receptionist', 'admin', 'doctor', 'pharmacy'));

create policy visits_insert_reception_admin on visits for insert
  with check (current_profile_role() in ('receptionist', 'admin'));

-- Pharmacy must not receive money or vitals through visits either (Addendum 8/9,
-- correction C) — pharmacy reads visits only through this column-restricted view,
-- never the base table directly in the TS adapter's pharmacy-facing queries.
create view pharmacy_visit_view with (security_invoker = true) as
  select id, patient_id, doctor_id, status, prescribed_at, charges_finalized_at, dispensed_at, created_at, updated_at
  from visits
  where status = 'prescribed' or status = 'dispensed';
grant select on pharmacy_visit_view to authenticated;

-- ---------------------------------------------------------------------------
-- visit_symptoms / visit_diagnoses / visit_tests: readable by whoever can
-- read the parent visit; writes only via finish_visit (SECURITY DEFINER, so
-- no direct insert/update/delete policy is needed for any role).
-- ---------------------------------------------------------------------------
create policy visit_symptoms_select on visit_symptoms for select
  using (exists (select 1 from visits v where v.id = visit_symptoms.visit_id));
create policy visit_diagnoses_select on visit_diagnoses for select
  using (exists (select 1 from visits v where v.id = visit_diagnoses.visit_id));
create policy visit_tests_select on visit_tests for select
  using (exists (select 1 from visits v where v.id = visit_tests.visit_id));

-- ---------------------------------------------------------------------------
-- visit_medicines: pharmacy's read is gated the same way as visits — any
-- 'prescribed' or 'dispensed' visit, not behind reception's finalize step —
-- this table carries its own policy referencing the parent visit, not a blanket read.
-- ---------------------------------------------------------------------------
create policy visit_medicines_select_reception_admin on visit_medicines for select
  using (current_profile_role() in ('receptionist', 'admin'));
create policy visit_medicines_select_doctor_own on visit_medicines for select
  using (current_profile_role() = 'doctor' and exists (
    select 1 from visits v where v.id = visit_medicines.visit_id and v.doctor_id = auth.uid()
  ));
create policy visit_medicines_select_pharmacy_scoped on visit_medicines for select
  using (current_profile_role() = 'pharmacy' and exists (
    select 1 from visits v where v.id = visit_medicines.visit_id
      and (v.status = 'prescribed' or v.status = 'dispensed')
  ));

-- ---------------------------------------------------------------------------
-- visit_charges: read split from write (Addendum 7/9, correction B) —
-- reception/admin read unconditionally (any status, finalized or not, for
-- reprinting/history); doctor reads only their own visits' lines; pharmacy
-- has NO select grant on this table at all (only the finalized boolean via
-- the visits/pharmacy_visit_view columns it can already read).
-- Writes (insert/update/delete, routed through save_visit_charges) are
-- allowed for reception/admin only while the parent visit is prescribed AND
-- charges_finalized_at IS NULL — false for every role once finalized or once
-- the visit leaves prescribed, so the record becomes immutable at the RLS layer.
-- ---------------------------------------------------------------------------
create policy visit_charges_select_reception_admin on visit_charges for select
  using (current_profile_role() in ('receptionist', 'admin'));

create policy visit_charges_select_doctor_own on visit_charges for select
  using (current_profile_role() = 'doctor' and exists (
    select 1 from visits v where v.id = visit_charges.visit_id and v.doctor_id = auth.uid()
  ));

create policy visit_charges_write_reception_admin on visit_charges for all
  using (
    current_profile_role() in ('receptionist', 'admin')
    and exists (select 1 from visits v where v.id = visit_charges.visit_id and v.status = 'prescribed' and v.charges_finalized_at is null)
  )
  with check (
    current_profile_role() in ('receptionist', 'admin')
    and exists (select 1 from visits v where v.id = visit_charges.visit_id and v.status = 'prescribed' and v.charges_finalized_at is null)
  );

-- ---------------------------------------------------------------------------
-- stock_movements / bills / bill_items / audit_log: no UPDATE/DELETE policy
-- exists for any role, including admin — append-only through the RPCs.
-- ---------------------------------------------------------------------------
create policy stock_movements_select on stock_movements for select
  using (current_profile_role() in ('pharmacy', 'admin'));
create policy bills_select on bills for select
  using (current_profile_role() in ('receptionist', 'admin', 'pharmacy'));
create policy bill_items_select on bill_items for select
  using (exists (select 1 from bills b where b.id = bill_items.bill_id));
create policy audit_log_select_admin on audit_log for select
  using (current_profile_role() = 'admin');

-- ---------------------------------------------------------------------------
-- app_settings: every authenticated staff role reads it; writes only via update_settings.
-- ---------------------------------------------------------------------------
create policy app_settings_select_all on app_settings for select using (current_profile_role() is not null);
