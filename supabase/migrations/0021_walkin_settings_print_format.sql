-- Addendum 11/14B: "Walk-in bill default print format" admin setting.
-- Kept as its own small migration (not folded into 0018-0020) since it
-- touches update_settings/app_settings, an already-evolved function —
-- matching how 0014/0016 each made their own narrow update_settings
-- revision rather than bundling settings changes into a bigger file.
--
-- Addendum 16, item 2: NOT SAFE TO RE-RUN. The `alter table ... add column`
-- will fail on a second paste. `create or replace function update_settings`
-- and the `revoke`/`grant`/`drop function if exists` lines are individually
-- idempotent, but the column add makes the whole file apply-once.

alter table app_settings add column walkin_bill_default_print_format text not null default 'thermal' check (walkin_bill_default_print_format in ('thermal', 'a4'));

create or replace function update_settings(
  p_clinic_name text,
  p_clinic_address text,
  p_clinic_phone text,
  p_default_consultation_fee numeric,
  p_receipt_footer text,
  p_whatsapp_reminders_enabled boolean default null,
  p_max_discount_percent numeric default null,
  p_walkin_bill_default_print_format text default null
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
    walkin_bill_default_print_format = coalesce(p_walkin_bill_default_print_format, walkin_bill_default_print_format)
  where id = 1;

  perform write_audit_log(auth.uid(), 'settings_updated', 'settings', 'singleton', null);
end;
$$;

revoke execute on function update_settings(text, text, text, numeric, text, boolean, numeric, text) from public, anon;
grant execute on function update_settings(text, text, text, numeric, text, boolean, numeric, text) to authenticated;

drop function if exists update_settings(text, text, text, numeric, text, boolean, numeric);

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect exactly 1 row (column exists,
-- default 'thermal'). Expect exactly 1 row for the function with THIS
-- file's 8-argument list (note: 0022 extends this to 9 arguments next —
-- re-running this query after 0022 will correctly show the newer signature
-- instead, which is expected).
-- ---------------------------------------------------------------------------
select column_name, column_default from information_schema.columns where table_name = 'app_settings' and column_name = 'walkin_bill_default_print_format';
select proname, pg_get_function_arguments(oid) from pg_proc where proname = 'update_settings';
