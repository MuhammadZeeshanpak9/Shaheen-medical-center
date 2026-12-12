-- Realtime — Addendum 9, correction C: Realtime change payloads carry a row's
-- raw columns, and column-level GRANTs are not enforced on that path, so a
-- naive `visits` publication would leak consultation_fee/vitals/receipt_number
-- to every subscriber regardless of role. Chosen approach: a publication with
-- an explicit column list for visits containing only non-sensitive columns —
-- no money, vitals, or receipt fields ever enter the replication stream.

create publication supabase_realtime_visits for table visits (id, patient_id, doctor_id, status, charges_finalized_at, prescribed_at, updated_at);

-- Clients treat the realtime event purely as a "something changed, refetch
-- now" signal and always re-fetch the real data through the normal
-- RLS-scoped query — this matches the refetch-on-any-event design already
-- used by the mock's BroadcastChannel (src/lib/data/mock/realtime.ts), so no
-- client code changes shape because of this correction.
