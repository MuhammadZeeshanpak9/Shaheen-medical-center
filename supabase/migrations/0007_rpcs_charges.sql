-- Reception charges RPCs — Addendum 6, corrected by Addenda 7/8.

create or replace function save_visit_charges(p_visit_id uuid, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_line jsonb;
  v_kept_ids uuid[];
  v_removed_non_other int;
  v_sort int := 0;
begin
  if current_profile_role() not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may edit charges.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.status <> 'prescribed' then
    raise exception 'INVALID_TRANSITION: charges can only be edited while the visit is prescribed.';
  end if;
  if v_visit.charges_finalized_at is not null then
    raise exception 'CHARGES_LOCKED: charges have already been finalized for this visit.';
  end if;

  select array_agg((l->>'id')::uuid) into v_kept_ids
    from jsonb_array_elements(p_lines) l where l->>'id' is not null;

  select count(*) into v_removed_non_other from visit_charges
    where visit_id = p_visit_id and line_type <> 'other'
      and (v_kept_ids is null or id <> all (v_kept_ids));
  if v_removed_non_other > 0 then
    raise exception 'VALIDATION_ERROR: consultation and test lines cannot be deleted, only edited.';
  end if;

  delete from visit_charges
    where visit_id = p_visit_id
      and (v_kept_ids is null or id <> all (v_kept_ids));

  for v_line in select * from jsonb_array_elements(p_lines) loop
    if trim(coalesce(v_line->>'description', '')) = '' then
      raise exception 'VALIDATION_ERROR: every charge line needs a description.';
    end if;
    if v_line->>'amount' is not null and (v_line->>'amount')::numeric < 0 then
      raise exception 'VALIDATION_ERROR: amount cannot be negative.';
    end if;

    if v_line->>'id' is not null then
      update visit_charges set
        description = trim(v_line->>'description'),
        amount = (v_line->>'amount')::numeric,
        sort_order = v_sort
      where id = (v_line->>'id')::uuid and visit_id = p_visit_id;
    else
      insert into visit_charges (visit_id, line_type, description, amount, test_id, custom_text, sort_order)
      values (p_visit_id, 'other', trim(v_line->>'description'), (v_line->>'amount')::numeric, null, null, v_sort);
    end if;
    v_sort := v_sort + 1;
  end loop;

  perform write_audit_log(auth.uid(), 'charges_saved', 'visit', p_visit_id::text, null);
end;
$$;

create or replace function finalize_charges(p_visit_id uuid)
returns table (receipt_number text, receipt_revision int)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_missing_amount int;
  v_has_consultation boolean;
  v_previous_total numeric;
  v_new_revision int;
  v_new_receipt text;
begin
  if current_profile_role() not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may finalize charges.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.status <> 'prescribed' then
    raise exception 'INVALID_TRANSITION: only a prescribed visit''s charges can be finalized.';
  end if;

  -- Idempotent: calling again with no reopen in between is a complete no-op.
  if v_visit.charges_finalized_at is not null then
    return query select v_visit.receipt_number, v_visit.receipt_revision;
    return;
  end if;

  select exists (select 1 from visit_charges where visit_id = p_visit_id and line_type = 'consultation') into v_has_consultation;
  if not v_has_consultation then raise exception 'VALIDATION_ERROR: the consultation line is missing.'; end if;

  select count(*) into v_missing_amount from visit_charges where visit_id = p_visit_id and amount is null;
  if v_missing_amount > 0 then raise exception 'VALIDATION_ERROR: every charge line needs an amount before finalizing.'; end if;

  select coalesce(sum(amount), 0) into v_previous_total from visit_charges where visit_id = p_visit_id;

  if v_visit.receipt_number is null then
    v_new_receipt := 'R-' || lpad(nextval('receipt_number_seq')::text, 6, '0');
    v_new_revision := 1;
  else
    v_new_receipt := v_visit.receipt_number;
    v_new_revision := coalesce(v_visit.receipt_revision, 1) + 1;
  end if;

  update visits set
    charges_finalized_at = now(),
    charges_finalized_by = auth.uid(),
    receipt_number = v_new_receipt,
    receipt_revision = v_new_revision
  where id = p_visit_id;

  perform write_audit_log(auth.uid(), 'charges_finalized', 'visit', p_visit_id::text,
    jsonb_build_object('revision', v_new_revision, 'previousTotal', v_previous_total));

  return query select v_new_receipt, v_new_revision;
end;
$$;

create or replace function reopen_charges(p_visit_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_previous_total numeric;
begin
  if current_profile_role() not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may reopen charges.';
  end if;
  if trim(coalesce(p_reason, '')) = '' then raise exception 'VALIDATION_ERROR: a reason is required.'; end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.status = 'dispensed' then
    raise exception 'CHARGES_LOCKED: charges are immutable once the visit has been dispensed.';
  end if;
  if v_visit.charges_finalized_at is null then raise exception 'INVALID_TRANSITION: charges are not finalized.'; end if;

  select coalesce(sum(amount), 0) into v_previous_total from visit_charges where visit_id = p_visit_id;

  -- receipt_number/receipt_revision are NOT cleared (Addendum 8, correction B).
  update visits set charges_finalized_at = null, charges_finalized_by = null where id = p_visit_id;

  perform write_audit_log(auth.uid(), 'charges_reopened', 'visit', p_visit_id::text,
    jsonb_build_object('reason', p_reason, 'revision', v_visit.receipt_revision, 'previousTotal', v_previous_total));
end;
$$;

revoke execute on function save_visit_charges(uuid, jsonb) from public, anon;
revoke execute on function finalize_charges(uuid) from public, anon;
revoke execute on function reopen_charges(uuid, text) from public, anon;

grant execute on function save_visit_charges(uuid, jsonb) to authenticated;
grant execute on function finalize_charges(uuid) to authenticated;
grant execute on function reopen_charges(uuid, text) to authenticated;
