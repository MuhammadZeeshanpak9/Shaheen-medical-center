-- Extensions and enums — Step 7.
create extension if not exists pgcrypto;

create type staff_role as enum ('admin', 'receptionist', 'doctor', 'pharmacy');
create type visit_status as enum ('waiting', 'in_consultation', 'prescribed', 'dispensed', 'cancelled');
create type charge_line_type as enum ('consultation', 'test', 'other');
create type stock_movement_type as enum ('stock_in', 'opening', 'sale', 'adjustment');

create sequence patient_code_seq start 1;
create sequence bill_number_seq start 1;
create sequence receipt_number_seq start 1;
