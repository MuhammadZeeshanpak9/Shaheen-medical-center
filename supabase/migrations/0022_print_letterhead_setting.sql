-- Addendum 15, item 6: "Print letterhead (header/footer) on A4" admin
-- setting. New migration (not editing 0014-0021 in place) since this is
-- genuinely new schema, per this addendum's own instructions — following
-- the exact precedent of 0021's walkin_bill_default_print_format column.
--
-- Addendum 16, item 2: NOT SAFE TO RE-RUN. The `alter table ... add column`
-- will fail on a second paste. `create or replace function update_settings`
-- and the `revoke`/`grant`/`drop function if exists` lines are individually
-- idempotent, but the column add makes the whole file apply-once.

alter table app_settings add column print_letterhead_on_a4 boolean not null default true;

create or replace function update_settings(
  p_clinic_name text,
  p_clinic_address text,
  p_clinic_phone text,
  p_default_consultation_fee numeric,
  p_receipt_footer text,
  p_whatsapp_reminders_enabled boolean default null,
  p_max_discount_percent numeric default null,
  p_walkin_bill_default_print_format text default null,
  p_print_letterhead_on_a4 boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may update settings.'; end if;

  if p_max_discount_percent is not null and (p_max_discount_percent < 0 or p_max_discount_percent > 100) then
    raise exception 'VALIDATION_ERROR: max discount percent must be between 0 and 100.';
  end if;
  if p_walkin_bill_default_print_format is not null and p_walkin_bill_default_print_format not in ('thermal', 'a4') then
    raise exception 'VALIDATION_ERROR: walk-in bill default print format must be thermal or a4.';
  end if;

  update app_settings set
    clinic_name = coalesce(p_clinic_name, clinic_name),
    clinic_address = coalesce(p_clinic_address, clinic_address),
    clinic_phone = coalesce(p_clinic_phone, clinic_phone),
    default_consultation_fee = coalesce(p_default_consultation_fee, default_consultation_fee),
    receipt_footer = coalesce(p_receipt_footer, receipt_footer),
    whatsapp_reminders_enabled = coalesce(p_whatsapp_reminders_enabled, whatsapp_reminders_enabled),
    max_discount_percent = coalesce(p_max_discount_percent, max_discount_percent),
    walkin_bill_default_print_format = coalesce(p_walkin_bill_default_print_format, walkin_bill_default_print_format),
    print_letterhead_on_a4 = coalesce(p_print_letterhead_on_a4, print_letterhead_on_a4)
  where id = 1;

  perform write_audit_log(auth.uid(), 'settings_updated', 'settings', 'singleton', null);
end;
$$;

revoke execute on function update_settings(text, text, text, numeric, text, boolean, numeric, text, boolean) from public, anon;
grant execute on function update_settings(text, text, text, numeric, text, boolean, numeric, text, boolean) to authenticated;

drop function if exists update_settings(text, text, text, numeric, text, boolean, numeric, text);

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect exactly 1 row (column exists,
-- default true). Expect exactly 1 row for update_settings with THIS file's
-- 9-argument list — this is the CURRENT, final signature as of this
-- migration (the last one as of this addendum).
-- ---------------------------------------------------------------------------
select column_name, column_default from information_schema.columns where table_name = 'app_settings' and column_name = 'print_letterhead_on_a4';
select proname, pg_get_function_arguments(oid) from pg_proc where proname = 'update_settings';
