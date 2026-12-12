-- Visit lifecycle RPCs — mirror src/lib/data/mock/adapter.ts exactly.
-- All raise exceptions with a code-like message prefix; the adapter layer
-- (Step 7's TS adapter) maps Postgres error messages back to Result<T> codes.

create or replace function register_patient_and_visit(
  p_full_name text,
  p_phone text,
  p_age int,
  p_gender text,
  p_address text,
  p_doctor_id uuid,
  p_consultation_fee numeric
)
returns table (patient_id uuid, visit_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role staff_role;
  v_normalized_phone text;
  v_patient_id uuid;
  v_visit_id uuid;
  v_code text;
begin
  v_role := current_profile_role();
  if v_role not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may register patients.';
  end if;

  v_normalized_phone := normalize_pk_phone(p_phone);
  if v_normalized_phone is null then
    raise exception 'VALIDATION_ERROR: invalid phone number.';
  end if;
  if trim(p_full_name) = '' then
    raise exception 'VALIDATION_ERROR: full name is required.';
  end if;

  if not exists (select 1 from profiles where id = p_doctor_id and role = 'doctor' and is_active) then
    raise exception 'VALIDATION_ERROR: selected doctor is not available.';
  end if;

  v_code := 'SMC-' || lpad(nextval('patient_code_seq')::text, 6, '0');

  insert into patients (patient_code, full_name, phone, phone_display, age, gender, address, created_by)
  values (v_code, trim(p_full_name), v_normalized_phone, p_phone, p_age, p_gender, p_address, auth.uid())
  returning id into v_patient_id;

  insert into visits (patient_id, doctor_id, created_by, status, consultation_fee)
  values (v_patient_id, p_doctor_id, auth.uid(), 'waiting', p_consultation_fee)
  returning id into v_visit_id;

  perform write_audit_log(auth.uid(), 'patient_created', 'patient', v_patient_id::text, null);
  perform write_audit_log(auth.uid(), 'visit_created', 'visit', v_visit_id::text, null);

  return query select v_patient_id, v_visit_id;
end;
$$;

create or replace function create_visit_for_patient(p_patient_id uuid, p_doctor_id uuid, p_consultation_fee numeric)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role staff_role;
  v_visit_id uuid;
  v_open_visit_id uuid;
begin
  v_role := current_profile_role();
  if v_role not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may create visits.';
  end if;

  if not exists (select 1 from patients where id = p_patient_id) then
    raise exception 'NOT_FOUND: patient not found.';
  end if;

  select id into v_open_visit_id from visits
    where patient_id = p_patient_id and status not in ('dispensed', 'cancelled')
    limit 1;
  if v_open_visit_id is not null then
    raise exception 'OPEN_VISIT_EXISTS: patient already has an open visit (%).', v_open_visit_id;
  end if;

  if not exists (select 1 from profiles where id = p_doctor_id and role = 'doctor' and is_active) then
    raise exception 'VALIDATION_ERROR: selected doctor is not available.';
  end if;

  insert into visits (patient_id, doctor_id, created_by, status, consultation_fee)
  values (p_patient_id, p_doctor_id, auth.uid(), 'waiting', p_consultation_fee)
  returning id into v_visit_id;

  perform write_audit_log(auth.uid(), 'visit_created', 'visit', v_visit_id::text, null);
  return v_visit_id;
end;
$$;

create or replace function start_consultation(p_visit_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
begin
  if current_profile_role() <> 'doctor' then
    raise exception 'FORBIDDEN: only a doctor may start a consultation.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.doctor_id <> auth.uid() then raise exception 'FORBIDDEN: not your visit.'; end if;
  if v_visit.status <> 'waiting' then
    raise exception 'INVALID_TRANSITION: cannot move visit from % to in_consultation.', v_visit.status;
  end if;

  update visits set status = 'in_consultation' where id = p_visit_id;
  perform write_audit_log(auth.uid(), 'visit_started', 'visit', p_visit_id::text, null);
end;
$$;

-- finish_visit: moves in_consultation -> prescribed, sets prescribed_at, writes
-- symptom/diagnosis/test/medicine child rows, and SYNCS the visit_charges draft
-- every time it runs (Addendum 8, correction A) — not only the first time.
create or replace function finish_visit(
  p_visit_id uuid,
  p_vitals jsonb,
  p_symptom_ids uuid[],
  p_diagnosis_ids uuid[],
  p_test_ids uuid[],
  p_medicines jsonb -- array of {medicineId, customText, quantity, isPack, instructions}
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_med jsonb;
  v_max_sort int;
  v_next_sort int;
begin
  if current_profile_role() <> 'doctor' then
    raise exception 'FORBIDDEN: only a doctor may finish a visit.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.doctor_id <> auth.uid() then raise exception 'FORBIDDEN: not your visit.'; end if;
  if v_visit.status <> 'in_consultation' then
    raise exception 'INVALID_TRANSITION: cannot move visit from % to prescribed.', v_visit.status;
  end if;

  update visits set status = 'prescribed', prescribed_at = now(), vitals = p_vitals where id = p_visit_id;

  delete from visit_symptoms where visit_id = p_visit_id;
  insert into visit_symptoms (visit_id, symptom_id) select p_visit_id, unnest(p_symptom_ids) where p_symptom_ids is not null;

  delete from visit_diagnoses where visit_id = p_visit_id;
  insert into visit_diagnoses (visit_id, diagnosis_id) select p_visit_id, unnest(p_diagnosis_ids) where p_diagnosis_ids is not null;

  delete from visit_tests where visit_id = p_visit_id;
  insert into visit_tests (visit_id, test_id) select p_visit_id, unnest(p_test_ids) where p_test_ids is not null;

  delete from visit_medicines where visit_id = p_visit_id;
  if p_medicines is not null then
    for v_med in select * from jsonb_array_elements(p_medicines) loop
      insert into visit_medicines (visit_id, medicine_id, custom_text, quantity, is_pack, instructions)
      values (
        p_visit_id,
        (v_med->>'medicineId')::uuid,
        v_med->>'customText',
        (v_med->>'quantity')::numeric,
        (v_med->>'isPack')::boolean,
        v_med->>'instructions'
      );
    end loop;
  end if;

  -- Sync the charges draft (Addendum 8, correction A). Never runs once finalized
  -- (a doctor's reopen is already blocked in that state, so finish_visit can't re-fire then).
  if v_visit.charges_finalized_at is null then
    if not exists (select 1 from visit_charges where visit_id = p_visit_id and line_type = 'consultation') then
      insert into visit_charges (visit_id, line_type, description, amount, test_id, custom_text, sort_order)
      values (p_visit_id, 'consultation', 'Consultation', v_visit.consultation_fee, null, null, 0);
    end if;

    -- Remove test lines for tests no longer ordered.
    delete from visit_charges
      where visit_id = p_visit_id and line_type = 'test'
        and (test_id is null or test_id not in (select unnest(p_test_ids)));

    select coalesce(max(sort_order), -1) into v_max_sort from visit_charges where visit_id = p_visit_id;
    v_next_sort := v_max_sort + 1;

    if p_test_ids is not null then
      insert into visit_charges (visit_id, line_type, description, amount, test_id, custom_text, sort_order)
      select p_visit_id, 'test', t.name, t.price_per_test, t.id, null, v_next_sort + row_number() over (order by t.id) - 1
      from unnest(p_test_ids) as ordered_test_id
      join tests t on t.id = ordered_test_id
      where not exists (
        select 1 from visit_charges vc where vc.visit_id = p_visit_id and vc.test_id = ordered_test_id
      );
    end if;
  end if;

  perform write_audit_log(auth.uid(), 'visit_finished', 'visit', p_visit_id::text, null);
end;
$$;

create or replace function update_consultation_fee(p_visit_id uuid, p_fee numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_role staff_role;
begin
  v_role := current_profile_role();
  if v_role not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may edit the consultation fee.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;

  -- Addendum 7, correction A: narrower than "while not dispensed" — only while
  -- waiting/in_consultation. After Finish the amount lives in the charges line.
  if v_visit.status not in ('waiting', 'in_consultation') then
    raise exception 'INVALID_TRANSITION: the consultation fee can only be edited before the visit is finished.';
  end if;

  update visits set consultation_fee = p_fee where id = p_visit_id;
  perform write_audit_log(auth.uid(), 'visit_fee_updated', 'visit', p_visit_id::text, jsonb_build_object('fee', p_fee));
end;
$$;

create or replace function reopen_visit(p_visit_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_role staff_role;
begin
  v_role := current_profile_role();
  if v_role not in ('doctor', 'admin') then
    raise exception 'FORBIDDEN: only a doctor/admin may reopen a visit.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_role = 'doctor' and v_visit.doctor_id <> auth.uid() then raise exception 'FORBIDDEN: not your visit.'; end if;
  if v_visit.status <> 'prescribed' then raise exception 'INVALID_TRANSITION: only prescribed visits can be reopened.'; end if;
  if v_visit.charges_finalized_at is not null then
    raise exception 'CHARGES_LOCKED: reception has already finalized charges. Ask reception to reopen charges first.';
  end if;

  update visits set status = 'in_consultation', prescribed_at = null where id = p_visit_id;
  perform write_audit_log(auth.uid(), 'visit_reopened', 'visit', p_visit_id::text, null);
end;
$$;

create or replace function cancel_visit(p_visit_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_role staff_role;
begin
  if trim(coalesce(p_reason, '')) = '' then raise exception 'VALIDATION_ERROR: a reason is required.'; end if;
  v_role := current_profile_role();
  if v_role = 'pharmacy' then raise exception 'FORBIDDEN: pharmacy cannot cancel visits.'; end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_role = 'doctor' and v_visit.doctor_id <> auth.uid() then raise exception 'FORBIDDEN: not your visit.'; end if;
  if v_visit.status not in ('waiting', 'in_consultation', 'prescribed') then
    raise exception 'INVALID_TRANSITION: this visit cannot be cancelled.';
  end if;
  if v_visit.charges_finalized_at is not null then
    raise exception 'CHARGES_LOCKED: charges are already finalized. Reopen charges first, then cancel.';
  end if;

  update visits set status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason where id = p_visit_id;
  perform write_audit_log(auth.uid(), 'visit_cancelled', 'visit', p_visit_id::text, jsonb_build_object('reason', p_reason));
end;
$$;

create or replace function reassign_visit(p_visit_id uuid, p_new_doctor_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
begin
  if current_profile_role() not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may reassign visits.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.status <> 'waiting' then raise exception 'INVALID_TRANSITION: only waiting visits can be reassigned.'; end if;
  if not exists (select 1 from profiles where id = p_new_doctor_id and role = 'doctor' and is_active) then
    raise exception 'VALIDATION_ERROR: selected doctor is not available.';
  end if;

  perform set_config('app.allow_doctor_reassign', 'true', true);
  update visits set doctor_id = p_new_doctor_id where id = p_visit_id;
  perform set_config('app.allow_doctor_reassign', 'false', true);

  perform write_audit_log(auth.uid(), 'visit_reassigned', 'visit', p_visit_id::text, jsonb_build_object('from', v_visit.doctor_id, 'to', p_new_doctor_id));
end;
$$;

revoke execute on function register_patient_and_visit(text, text, int, text, text, uuid, numeric) from public, anon;
revoke execute on function create_visit_for_patient(uuid, uuid, numeric) from public, anon;
revoke execute on function start_consultation(uuid) from public, anon;
revoke execute on function finish_visit(uuid, jsonb, uuid[], uuid[], uuid[], jsonb) from public, anon;
revoke execute on function update_consultation_fee(uuid, numeric) from public, anon;
revoke execute on function reopen_visit(uuid) from public, anon;
revoke execute on function cancel_visit(uuid, text) from public, anon;
revoke execute on function reassign_visit(uuid, uuid) from public, anon;

grant execute on function register_patient_and_visit(text, text, int, text, text, uuid, numeric) to authenticated;
grant execute on function create_visit_for_patient(uuid, uuid, numeric) to authenticated;
grant execute on function start_consultation(uuid) to authenticated;
grant execute on function finish_visit(uuid, jsonb, uuid[], uuid[], uuid[], jsonb) to authenticated;
grant execute on function update_consultation_fee(uuid, numeric) to authenticated;
grant execute on function reopen_visit(uuid) to authenticated;
grant execute on function cancel_visit(uuid, text) to authenticated;
grant execute on function reassign_visit(uuid, uuid) to authenticated;
