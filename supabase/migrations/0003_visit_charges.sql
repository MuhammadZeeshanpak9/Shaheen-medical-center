-- visit_charges — Addendum 6, extended by Addenda 7/8.

create table visit_charges (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references visits(id) on delete cascade,
  line_type charge_line_type not null,
  description text not null,
  amount numeric check (amount >= 0), -- nullable until reception fills it in before finalize
  test_id uuid references tests(id) on delete restrict,
  custom_text text,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_visit_charges_visit on visit_charges(visit_id);
