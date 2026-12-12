-- Seed the singleton app_settings row with real clinic identity.
insert into app_settings (id, clinic_name, clinic_address, clinic_phone, default_consultation_fee, receipt_footer)
values (
  1,
  'Shaheen Medical Center',
  'Street No. 9, Main VIP Road, near Inayatullah Masjid, Ghouri Town, Islamabad',
  '051-2158025',
  0,
  'Thank you for visiting Shaheen Medical Center. Get well soon!'
)
on conflict (id) do nothing;
