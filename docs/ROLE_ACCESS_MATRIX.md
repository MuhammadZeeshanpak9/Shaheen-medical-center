# Role access matrix — Supabase adapter vs. real RLS/GRANTs

Addendum 23, Stage 0a. For every `supabaseAdapter` method, this lists every
table/view/RPC it touches, which portal roles call it, and the exact RLS
policy or GRANT (migrations 0001-0030, frozen) that permits or denies it for
that role. Every row marked **BUG** is a real mismatch — the query succeeds
for the mock adapter (which enforces its own hand-coded role checks, not real
RLS) but is filtered to zero/denied rows against the real Supabase adapter.
This document is the source the Stage 0b guard test's allowlist is derived
from.

Legend: R = receptionist, D = doctor, P = pharmacy, A = admin.

## Auth
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getCurrentUser` | `profiles` (own row) | all | `profiles_select_own_or_admin`: `id = auth.uid()` branch (0011) |
| `signIn` | `auth`, `profiles` (own row) | all | same as above |
| `signOut` | `auth` only | all | n/a |

## Patients
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `searchPatients` | `patients` (R/A) or `pharmacy_patient_view` (P) | R, A, P | `patients_select_reception_admin` (0011); pharmacy via view (0017) |
| `getPatient` | same split as above | R, A, P | same |
| `updatePatient` | RPC `update_patient` (SECURITY DEFINER) then direct `patients` read | R, A | RPC: `current_profile_role() in ('receptionist','admin')` (0017:147); the follow-up `.from("patients")` read after the RPC is fine for R/A (`patients_select_reception_admin`) |
| `getPatientVisitHistory` | `visits` then `mapVisit`'s children + `patients` | R, A, D (own) | `visits_select_reception_admin` / `visits_select_doctor_own` (0011); **mapVisit's direct `patients` read inside this path has the same BUG as getVisit/getTodayVisits below for a pharmacy caller — but pharmacy never calls this method in the UI, so not currently reachable as a live bug** |

## Visits — core
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `registerPatientAndVisit` | RPC `register_patient_and_visit`, then direct `patients`+`visits` reads | R, A | RPC is SECURITY DEFINER (bypasses RLS internally); the follow-up reads are R/A-legible via `patients_select_reception_admin`/`visits_select_reception_admin` |
| `createVisitForPatient` | RPC + direct `visits` read | R, A | same pattern |
| `getVisit` | `visits` (R/A/D) or `pharmacy_visit_view` (P), then `mapVisit`'s **direct `patients` read** | R, A, D, P | **BUG (confirmed, #2 in plan)**: for P, `mapVisit`'s `.from("patients")` is RLS-denied (0017 drops `patients_select_pharmacy_scoped`); only `pharmacy_patient_view` (`id, patient_code, full_name`) is legible. Fixed by Stage 1.2. |
| `getTodayVisits` | `visits` (R/A only in UI) then `mapVisit` | R, A | `visits_select_reception_admin`. Also had the **scope bug (#G6, confirmed)**: date-only filter excluded open visits from a prior day — fixed in Stage 1.2c alongside the 0c perf fix (now uses `mapVisitListItems`, batched, no children). |
| `getDoctorQueue` | `visits` (`doctor_id = auth.uid()`) then `mapVisit` → `patients` | D | `visits_select_doctor_own`; `patients_select_doctor_own` (`exists (select 1 from visits v where v.patient_id = patients.id and v.doctor_id = auth.uid())`) — legible for the doctor's own patients. **No bug** — doctor's path to `patients` is RLS-permitted, unlike pharmacy's. Kept on full `mapVisit` deliberately (Amendment H1 — feeds `ConsultationForm` directly). |
| `startConsultation` | RPC `start_consultation` + direct `visits` read + `mapVisit` → `patients` | D | RPC is SECURITY DEFINER; follow-up read legible via `visits_select_doctor_own`/`patients_select_doctor_own` |
| `finishVisit` | RPC `finish_visit` + same read pattern | D | same |
| `updateConsultationFee` | RPC + same read pattern | D (own visit only, presumably — verify RPC body in Stage 1 if touched) | same |
| `reopenVisit` | RPC `reopen_visit` + same read pattern | R, A (per UI) | same |
| `cancelVisit` | RPC `cancel_visit` (0006, confirmed: blocks pharmacy, blocks non-owning doctor, blocks dispensed/charges-locked) + same read pattern | R, A (UI never shows doctor a cancel button) | RPC's own role check |
| `reassignVisit` | RPC `reassign_visit` + same read pattern | R, A | RPC's own role check (not yet re-read this stage — no adapter-level RLS gap suspected since the read-back is R/A only) |
| `autosaveVisitDraft` | RPC `autosave_visit_vitals` (doctor-only, in_consultation-only — 0017:67-89) + direct `visits` read | D | RPC's own check; read-back via `visits_select_doctor_own` |

## Reception charges
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getChargesPendingVisits` | `visits` then (after Stage 0c) `mapVisitListItems` | R, A | `visits_select_reception_admin` |
| `getVisitCharges` / `chargesSummaryFor` | `visit_charges`, `visits` | R, A, D (own) | `visit_charges_select_reception_admin`/`visit_charges_select_doctor_own` (0011) — **pharmacy has NO select grant on `visit_charges` at all**, consistent with "pharmacy never sees charges"; this method is never called for pharmacy in the UI, so not a live bug, just confirms the invariant holds structurally |
| `saveVisitCharges` | RPC `save_visit_charges` | R, A | RPC-internal check (visit_charges direct write is revoked for all roles per 0017 — RPC-only) |
| `finalizeCharges` | RPC `finalize_charges` + `visits`/`chargesSummaryFor` reads + RPC `get_balance` | R, A | same pattern, all R/A-legible |
| `reopenCharges` | RPC `reopen_charges` + same reads | R, A | same |

## Pharmacy / inventory
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getPharmacyQueue` | `pharmacy_visit_view` then `mapVisit` → **direct `patients` read** | P | **Same BUG class as `getVisit`** — `mapVisit`'s patients read is RLS-denied for pharmacy. Fixed by Stage 1.2. Kept on full `mapVisit` (not the lightweight list mapper) per Amendment H1, since this list feeds `DispenseForm` directly. |
| `dispenseVisit` | RPC `dispense_visit` (commits), then **direct `visits`+`bills` reads** | P, A | **BUG (confirmed, #3 in plan)** — pharmacy has no base-table SELECT on `visits` (0017 drops `visits_select_pharmacy_scoped`) or `bills` for `bill_type='visit'` (0017/0018's `bills_select` excludes pharmacy for visit bills) after the RPC commits. Fixed by Stage 1.3 (route through `pharmacy_visit_view`/`pharmacy_bill_view`, never fail the overall call for a committed dispense). |
| `getBillItems` | `bill_items` | R, A, P | `bill_items_select` (0018): admin always, pharmacy always, reception only for `bill_type='visit'` — all consistent, no gap for the callers that actually use this (pharmacy post-dispense, reception/admin elsewhere) |
| `searchMedicines` / `getMedicinesList` | `medicines` | R, A, D, P | `medicines_select_all`: `current_profile_role() is not null` (0011) — every authenticated staff role |
| `stockIn` / `adjustStock` | RPC + `medicines` read-back | P, A | RPC-internal checks; `medicines_select_all` covers the read-back for every role anyway |

## Lists / settings
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getSymptoms`/`getDiagnoses`/`getTests` | respective tables | all | `symptoms_select_all`/`diagnoses_select_all`/`tests_select_all`: `current_profile_role() is not null` (0011) |
| `createMedicine`/`addListItem`/`renameListItem`/`updateTestPrice`/`deactivateListItem` | RPCs + table read-back | A (per RPC's own check) | RPC-internal; read-backs covered by `*_select_all` |
| `getSettings`/`updateSettings` | `app_settings` + RPC | all (read), A (write) | `app_settings_select_all` (0011) |

## Admin: users
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getUsers` | `profiles` (all rows) | A | `profiles_select_own_or_admin`'s admin branch |
| `getActiveDoctors` | **direct `profiles` query, `role='doctor' and is_active=true`** | R, A, D (per `useActiveDoctors()` callers) | **BUG (confirmed, #1 in plan)** — `profiles_select_own_or_admin` only allows `id = auth.uid()` or admin; a receptionist/doctor caller gets `ok([])` silently. Fixed by Stage 1.1 (`list_doctors` RPC). |
| `createUser`/`deactivateUser`/`reactivateUser`/`resetUserPassword`/`changeUserRole` | Next.js server actions using the service-role client, not RLS at all | A (checked server-side) | out of RLS's scope by design — not part of this audit |

## Admin: visits + audit
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getAllVisits` | `visits` then (after Stage 0c) `mapVisitListItems` | A | `visits_select_reception_admin`'s admin branch |
| `getAuditLog` | `audit_log` + `profiles` join | A | `audit_log_select_admin`: `current_profile_role() = 'admin'` (0011) |

## Bills
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getBill` | `pharmacy_bill_view` (P) or `bills` (R/A) + RPC `get_visit_ledger_summary` (P/A only, 0029) | R, A, P | Already correctly branches by role (adapter.ts:838-865) — reception never calls the ledger RPC, avoiding a FORBIDDEN it isn't grantable for. **No bug.** |

## Sales report / WhatsApp reminders
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getSalesReport` | `visits`, `bills`, `visit_charges` | A (only caller in UI) | all tables A-legible via their admin branches |
| `getWhatsappReminders` | `whatsapp_reminders` | A | not re-audited this pass (reminders are explicitly out of scope — "stays OFF, 0015 stays skipped") |

## Walk-in bills / services
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `createWalkinBill`/`listWalkinBills`/`getWalkinBill`/`voidWalkinBill` | RPCs + `bills`/`bill_items`/`audit_log` reads | P, A | `bills_select` walkin branch covers P/A (0018); admin always |
| `getWalkinServices`/`createWalkinService`/etc. | `walkin_services` + RPCs | P (read active), A (write) | `walkin_services_select` (0020): admin always, pharmacy active-only |

## Receivables / ledger
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getPatientHistory`/`markPatientHistoryViewed` | RPC `get_patient_history`/`mark_patient_history_viewed` | D, R, A (per 0025/0026's own checks — not re-verified this pass, out of today's scope) | RPC-internal |
| `getDoctorVisitStats` | RPC `doctor_visit_stats` | D (own), A (any doctor) | RPC-internal (0027) |
| `getBalance`/`receivePendingPayment`/`writeOffPending`/`getVisitMedicineBalance`/`receiveMedicinePaymentForVisit`/`getVisitLedgerSummary`/`getWalkinLedgerSummary`/`listReceivables`/`listReceivableEntries` | various RPCs (0023/0024/0029) | R/A (charges scope), P/A (medicine scope), A (walkin/list_receivables) | all RPC-internal role checks — not re-verified line-by-line this pass since none of these were flagged by the addendum's own root-cause claims; Stage 2 will touch `list_charges_receivables` (new) and re-confirm `receive_pending_payment`'s behavior directly |
| `listDoctorSeenPatients` (new, Phase 2 Stage 4) | RPC `list_doctor_seen_patients` (0035) | D (own only, forced to `auth.uid()`), A (any doctor or all) | RPC-internal — same role set and ownership-forcing pattern as `doctor_visit_stats` (0027), deliberately narrower than `get_patient_history`'s R/D/A set since this RPC decides which patient ids a doctor may discover in the first place, unlike the detail view |

## Phase 2, Stage 3.4 — reception "Visit details" panel (RLS re-check)
Re-verified directly against migration 0011's real policy text (not assumed
from this matrix) before building `VisitDetailsPanel`, per the user's
"extra strictness" instruction for this phase.
| Table | Policy (0011) | Role restriction? | Legible for reception? |
|---|---|---|---|
| `visit_symptoms` | `visit_symptoms_select` | none beyond "parent visit exists" | yes |
| `visit_diagnoses` | `visit_diagnoses_select` | none beyond "parent visit exists" | yes |
| `visit_tests` | `visit_tests_select` | none beyond "parent visit exists" | yes |
| `visit_medicines` | `visit_medicines_select` | none beyond "parent visit exists" | yes |
| `visits.vitals` (jsonb column) | `visits_select_reception_admin` | row-level, not column-restricted | yes |

**No gap found.** Reception's existing grants already cover every read
`VisitDetailsPanel` needs (doctor name via `useAllDoctors`'s existing
`list_doctors` RPC, vitals/symptoms/diagnoses/tests/medicines via the table
reads above) — no new RPC/view was needed. Medicine prices are absent from
the panel by construction: `VisitMedicineLine` has no price field at all.

## Summary of confirmed bugs (fixed in Stage 1)
1. **`getActiveDoctors`** — direct `profiles` query, RLS-denied for R/D callers → `ok([])`. Fix: Stage 1.1, `list_doctors` RPC.
2. **`mapVisit`'s direct `patients` read** — RLS-denied for pharmacy (`getVisit`, `getPharmacyQueue`, and transitively `dispenseVisit`'s return value) → "Unknown patient"/blank code. Fix: Stage 1.2, route through `pharmacy_patient_view` (extended with `phone` per Amendment C) when the caller is pharmacy.
3. **`dispenseVisit`'s post-RPC `visits`/`bills` reads** — RLS-denied for pharmacy → a committed dispense reports `UNKNOWN_ERROR`. Fix: Stage 1.3, route through `pharmacy_visit_view`/`pharmacy_bill_view`, never fail for a committed dispense.
4. **`getTodayVisits`'s date-only scope** — excluded still-open visits created before today. Fix: Stage 1.2c (Amendment G6).

No other adapter method was found reading a table/view its calling role lacks RLS access to — every other method either already branches by role (`getBill`) or reads tables with a broad `current_profile_role() is not null`/role-inclusive policy (lists, settings, medicines) that every relevant caller satisfies.

## Phase 2, Stage 5-6 (migrations 0034/0036)
| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `dispenseVisit` (replaced) | RPC `dispense_visit` (0036, same signature/role set as 0024's version, now accepting optional per-line `unitPrice`/`price`) | P, A | RPC-internal — unchanged role check; the new price-override/custom-line validation happens entirely inside the function body before any write. Doctor/reception never call this RPC and never receive price fields back (`BillItem`/bill totals are pharmacy/admin-table-scoped only, per the existing `bill_items`/`bills` RLS policies — unchanged by this migration). |
| `listAuditLogReadable` (new, Phase 2 Stage 6) | RPC `list_audit_log_readable` (0034) | A only | RPC-internal (`current_profile_role() <> 'admin'` raises `FORBIDDEN`) — same boundary as the existing `audit_log` table (admin-only `audit_log` RLS policy) and `getAuditLog`. Adds a `safe_uuid(text)` helper (internal use only, revoked from every role including `authenticated`) to avoid a Postgres cast-failure-inside-AND/CASE crash when resolving heterogeneous `entity_id` text values (e.g. `'singleton'` for `entity_type='settings'`) into joins against `visits`/`patients`/`bills`/`medicines`/`tests`/`walkin_services`. |

`list_audit_log_readable` added to `rls-allowlist.ts`'s `RPC_ALLOWLIST` (admin-only) and covered by a genuine (non-`.fails`) `rls-faithful-guard.test.ts` case proving the admin-only boundary, alongside the existing `audit_log` table entry.

## Addendum 27 — pharmacy billing of doctor-prescribed tests (migration 0037)

`visit_tests_select` (0011, line 116 above) is legible for **reception, doctor,
and admin** — it was never legible for pharmacy. Migration 0017 confirms this:
it drops pharmacy's only base-table policy on `visits`
(`visits_select_pharmacy_scoped`), and `visit_tests` never got an equivalent
pharmacy-scoped policy the way `visit_medicines` did
(`visit_medicines_select_pharmacy_scoped`, via the `is_pharmacy_visible_visit()`
SECURITY DEFINER helper). So, before this addendum, pharmacy had **no working
read path to `visit_tests` at all** — not a narrower one, none.

This addendum deliberately does **not** add a pharmacy-scoped RLS policy on
`visit_tests` (that would also require widening `visits`/`tests` visibility
transitively, and the RLS-policy-on-policy trap documented in 0017's own
header comment means a plain `exists (select from visit_tests ...)` subquery
evaluated under the querying role's own visibility would silently return zero
rows for pharmacy even if added, masking the gap instead of fixing it — see
0017:16-30). Instead:

| Method | Touches | Roles | Permitting rule |
|---|---|---|---|
| `getPharmacyVisitTests` (new) | RPC `pharmacy_visit_tests` (0037) — SECURITY DEFINER, reads `visit_tests`/`tests` from inside its own function body | P, A | RPC-internal role check (`current_profile_role() in ('pharmacy','admin')`, else `FORBIDDEN`); visit existence + `status in ('prescribed','dispensed')` check, else `NOT_FOUND`. **Never falls back to a direct `.from("visit_tests")`/`.from("visits")` read** — that would RLS-filter to zero rows silently for pharmacy, not raise an error, which is strictly worse than an explicit `FORBIDDEN`/`NOT_FOUND`. |
| `dispenseVisit`'s `p_test_lines` validation | Same `dispense_visit` RPC (0037 replaces 0036's version), reads `visit_tests`/`tests` from inside its own SECURITY DEFINER body — never through a separate RLS-gated query | P, A | Same RPC-internal role check as before; test-line validation (duplicate/not-prescribed/10x-override/skip-when-unpriced) happens entirely inside the function body before any write, exactly like the existing medicine/custom-line validation it sits alongside. |
| `mapVisit`'s `visit_tests` read (fixed, bug found this addendum) | `visit_tests` (R/A/D only) — **skipped entirely for pharmacy** | R, A, D, P | For every non-pharmacy caller, `visit_tests_select` (0011) still applies unchanged. For pharmacy, `mapVisit` now short-circuits to an empty `testIds` array instead of issuing a `.from("visit_tests")` read that would RLS-filter to zero rows — same class of bug, and same fix pattern, as the pre-existing `patients` fix in `mapVisit` (see bug #2 above): a caller-role branch, not a widened grant. Confirmed live by the Stage 0b `rls-faithful-guard.test.ts` fake client, which throws (rather than silently returning empty) on an unauthorized `.from()` call — this caught the bug during this addendum's own implementation when the test allowlist was corrected to remove pharmacy's incorrect `visit_tests` entry. |

`rls-allowlist.ts`'s `TABLE_ALLOWLIST.visit_tests` entry corrected from
`["receptionist", "admin", "doctor", "pharmacy"]` (wrong — pharmacy was never
actually permitted here) to `["receptionist", "admin", "doctor"]`, and
`pharmacy_visit_tests` added to `RPC_ALLOWLIST` as `["pharmacy", "admin"]`.
Two new `rls-faithful-guard.test.ts` cases cover this: one proving
`getPharmacyVisitTests` only ever reaches the RPC, never `visit_tests`/`visits`
directly; one proving a pharmacy caller's *direct* `visit_tests` read is
denied by the fake client (the exact trap `pharmacy_visit_tests` exists to
avoid).

Business consequence: a patient who is prescribed tests but never visits the
pharmacy counter is never charged for them — tests are billed only at the
moment pharmacy dispenses, on the same bill as medicines, never drafted into
`visit_charges` at reception.

## Addendum 28 — pharmacy may remove a prescribed test or add an unprescribed one (migration 0038)

`dispense_visit`'s `p_test_lines` validation (same RPC, 0038 replaces 0037's
version, still SECURITY DEFINER, still reads `visit_tests`/`tests` only from
inside its own function body) now accepts a `testId` NOT in this visit's
`visit_tests` when the line carries `"added": true` and the test exists and
`is_active = true` — billed with `bill_items.source = 'pharmacy_added'`
(the enum value has existed since migration 0001; no new value added). A
prescribed `testId` simply omitted from `p_test_lines` is not billed and is
recorded in the `visit_dispensed` audit row's new `testsRemoved` array;
`visit_tests` itself is never written to by `dispense_visit` either way — the
doctor's prescribed-test record is untouched regardless of what pharmacy
bills. No RLS policy on `visit_tests`/`visits`/`tests` is added or widened by
this migration; pharmacy's read access for the add-a-test search is the
existing `getTests()` method (already permitted to pharmacy/admin via its
own existing grants), which is unaffected by this migration.

## Addendum 30 — login-loop, patient-search, pending-balance fixes (no migration)

No RLS policy or RPC grant changes; no migration added. `src/app/portal/layout.tsx`'s
server-side route guard now checks a real Supabase session (`auth.getUser()`)
in supabase mode instead of unconditionally checking the mock-only session
cookie — this only affects whether a request reaches `PortalShell` at all, not
which rows any role can read. `searchPatients`'s reception/admin branch now
also matches `full_name` (previously phone-only) and gates the phone clause
on digit count to avoid a spurious always-match filter; pharmacy's own
search path (name-only, `id`/`patientCode`/`fullName`/`phone` fields only)
is unchanged. No table or RPC gained a new column or scope.
