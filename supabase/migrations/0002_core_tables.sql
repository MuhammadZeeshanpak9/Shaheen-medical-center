-- Core tables — Step 7.

create table profiles (
  id uuid primary key references auth.users(id) on delete restrict,
  username text not null unique check (username = lower(username)),
  full_name text not null,
  role staff_role not null,
  designation text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table patients (
  id uuid primary key default gen_random_uuid(),
  patient_code text not null unique,
  full_name text not null,
  phone text not null, -- normalized, digit-only, see normalize_pk_phone()
  phone_display text not null,
  age int,
  gender text check (gender in ('male', 'female', 'other')),
  address text,
  created_by uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_patients_phone on patients(phone);

create table symptoms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true
);

create table diagnoses (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true
);

create table tests (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true,
  price_per_test numeric check (price_per_test >= 0)
);

create table clinical_signs (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true
);

create table medicines (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  company text,
  units_per_pack int not null check (units_per_pack > 0),
  price_per_unit numeric not null check (price_per_unit > 0),
  stock_on_hand numeric not null default 0 check (stock_on_hand >= 0),
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table visits (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references patients(id) on delete restrict,
  doctor_id uuid references profiles(id) on delete restrict,
  created_by uuid not null references profiles(id),
  status visit_status not null default 'waiting',
  consultation_fee numeric not null default 0 check (consultation_fee >= 0),
  vitals jsonb,
  prescribed_at timestamptz,
  dispensed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  charges_finalized_at timestamptz,
  charges_finalized_by uuid references profiles(id),
  receipt_number text,
  receipt_revision int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_visits_patient on visits(patient_id);
create index idx_visits_doctor_status on visits(doctor_id, status);
create index idx_visits_charges_finalized on visits(charges_finalized_at);
-- One open (non-terminal) visit per patient.
create unique index uq_visits_one_open_per_patient on visits(patient_id) where status not in ('dispensed', 'cancelled');

create table visit_symptoms (
  visit_id uuid not null references visits(id) on delete cascade,
  symptom_id uuid not null references symptoms(id) on delete restrict,
  primary key (visit_id, symptom_id)
);

create table visit_diagnoses (
  visit_id uuid not null references visits(id) on delete cascade,
  diagnosis_id uuid not null references diagnoses(id) on delete restrict,
  primary key (visit_id, diagnosis_id)
);

create table visit_tests (
  visit_id uuid not null references visits(id) on delete cascade,
  test_id uuid not null references tests(id) on delete restrict,
  primary key (visit_id, test_id)
);

create table visit_medicines (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references visits(id) on delete cascade,
  medicine_id uuid references medicines(id) on delete restrict,
  custom_text text,
  quantity numeric not null check (quantity > 0),
  is_pack boolean not null default false,
  instructions text,
  check (medicine_id is not null or custom_text is not null)
);
create index idx_visit_medicines_visit on visit_medicines(visit_id);

create table stock_movements (
  id uuid primary key default gen_random_uuid(),
  medicine_id uuid not null references medicines(id) on delete restrict,
  movement_type stock_movement_type not null,
  quantity numeric not null,
  reason text,
  actor_id uuid not null references profiles(id),
  visit_id uuid references visits(id),
  created_at timestamptz not null default now(),
  check (
    (movement_type in ('stock_in', 'opening') and quantity > 0) or
    (movement_type = 'sale' and quantity < 0) or
    (movement_type = 'adjustment' and quantity <> 0 and reason is not null)
  )
);
create index idx_stock_movements_medicine on stock_movements(medicine_id);

create table bills (
  id uuid primary key default gen_random_uuid(),
  bill_number bigint not null unique,
  visit_id uuid not null references visits(id) on delete restrict,
  consultation_fee numeric not null, -- snapshot of the charges total at dispense time
  medicine_total numeric not null,
  grand_total numeric not null,
  created_at timestamptz not null default now()
);
create index idx_bills_visit on bills(visit_id);

create table bill_items (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references bills(id) on delete restrict,
  medicine_id uuid not null references medicines(id) on delete restrict,
  quantity_base_units numeric not null check (quantity_base_units > 0),
  price_per_unit numeric not null,
  line_total numeric not null,
  source bill_item_source not null default 'prescribed'
);

create table app_settings (
  id int primary key default 1 check (id = 1), -- singleton row
  clinic_name text not null,
  clinic_address text not null,
  clinic_phone text not null,
  default_consultation_fee numeric not null default 0,
  receipt_footer text not null
);

create table audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references profiles(id),
  action text not null,
  entity_type text not null,
  entity_id text not null,
  details jsonb,
  created_at timestamptz not null default now()
);
create index idx_audit_log_created on audit_log(created_at desc);
create index idx_audit_log_actor on audit_log(actor_id);
