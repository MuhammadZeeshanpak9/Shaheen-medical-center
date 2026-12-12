-- Column-level write restriction on medicines.stock_on_hand/price_per_unit —
-- the only path to change either is through stock_in/adjust_stock, which set
-- a transaction-local flag this trigger checks. A direct client UPDATE of
-- either column is rejected even for admin.

create or replace function enforce_medicine_column_lockdown()
returns trigger
language plpgsql
as $$
begin
  if (new.stock_on_hand is distinct from old.stock_on_hand or new.price_per_unit is distinct from old.price_per_unit) then
    if coalesce(current_setting('app.allow_stock_write', true), 'false') <> 'true' then
      raise exception 'stock_on_hand and price_per_unit can only be changed via stock_in/adjust_stock.';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_enforce_medicine_column_lockdown
  before update on medicines
  for each row
  execute function enforce_medicine_column_lockdown();

revoke execute on function enforce_medicine_column_lockdown() from public, anon, authenticated;

-- Opening stock import (used once, to seed import-medicines.ts's initial
-- stock_on_hand) — a dedicated service-role-only function, never client-reachable.
create or replace function import_opening_stock(p_medicine_id uuid, p_quantity_base_units numeric, p_actor_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_quantity_base_units <= 0 then raise exception 'VALIDATION_ERROR: opening stock must be positive.'; end if;
  perform set_config('app.allow_stock_write', 'true', true);
  update medicines set stock_on_hand = stock_on_hand + p_quantity_base_units where id = p_medicine_id;
  perform set_config('app.allow_stock_write', 'false', true);
  insert into stock_movements (medicine_id, movement_type, quantity, actor_id) values (p_medicine_id, 'opening', p_quantity_base_units, p_actor_id);
end;
$$;

revoke execute on function import_opening_stock(uuid, numeric, uuid) from public, anon, authenticated;
-- Intentionally no GRANT to authenticated: called only by import-medicines.ts via the service-role client.
