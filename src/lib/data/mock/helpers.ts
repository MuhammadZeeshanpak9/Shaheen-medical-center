import type { Patient, PharmacyPatientView, PharmacyVisitView, Role, Visit } from "@/lib/data/contract";
import { normalizePkPhone } from "@/lib/phone";

/**
 * Addendum 23, Amendment C: pharmacy may now see the patient's phone number
 * (added here and to the real `pharmacy_patient_view`), but age/gender/
 * address stay absent — only id/patientCode/fullName/phone are ever included.
 */
export function toPharmacyView(p: Patient): PharmacyPatientView {
  return { id: p.id, patientCode: p.patientCode, fullName: p.fullName, phone: p.phone };
}

/** Strips sensitive fields before the data ever reaches a pharmacy-role caller. */
export function scopePatientForRole<T extends Patient>(patient: T, role: Role): Patient | PharmacyPatientView {
  if (role === "pharmacy") return toPharmacyView(patient);
  return patient;
}

/**
 * Strips money, vitals, and receipt fields before a Visit object ever reaches a
 * pharmacy-role caller (Addendum 8/9, correction C) — not just hidden in the UI.
 * Addendum 23, Amendment C: adds `patientPhone` (looked up fresh here, never
 * denormalized onto the stored visit) for pharmacy only, mirroring
 * `pharmacy_patient_view`'s new phone column on the real adapter — every
 * other role never has this field populated at all.
 */
export function toPharmacyVisitView(v: Visit, patientPhone: string | undefined): PharmacyVisitView {
  const { consultationFee, vitals, receiptNumber, receiptRevision, chargesFinalizedBy, cancelReason, ...rest } = v;
  return { ...rest, patientPhone };
}

export function scopeVisitForRole<T extends Visit>(visit: T, role: Role, patientPhone?: string): Visit | PharmacyVisitView {
  if (role === "pharmacy") return toPharmacyVisitView(visit, patientPhone);
  return visit;
}

export function nextPatientCode(sequence: number): string {
  return `SMC-${String(sequence).padStart(6, "0")}`;
}

/**
 * Patient search rules: input starting with "SMC" (case-insensitive) or
 * all-digits <= 6 chars is treated as a patient code. Otherwise the name is
 * always matched (Addendum 30 — this used to be phone-only for non-pharmacy
 * callers, matching the Supabase adapter's own pre-Addendum-30 bug); a phone
 * match is ALSO tried, but only when the query normalizes as a phone number
 * or has 3+ digits — never for a purely alphabetic query, which would
 * otherwise match every patient (an empty digit string is never a valid
 * suffix/substring test, so this gate exists on both adapters identically).
 */
export function matchesPatientSearch(patient: Patient, query: string): boolean {
  const q = query.trim();
  if (!q) return false;

  const looksLikeCode = /^smc/i.test(q) || (/^\d+$/.test(q) && q.length <= 6);

  if (looksLikeCode) {
    const normalizedCode = q.toUpperCase().startsWith("SMC") ? q.toUpperCase().replace(/[^A-Z0-9]/g, "") : `SMC${q.padStart(6, "0")}`;
    const candidateCode = patient.patientCode.replace(/-/g, "");
    return candidateCode === normalizedCode || patient.patientCode.toLowerCase() === q.toLowerCase();
  }

  if (patient.fullName.toLowerCase().includes(q.toLowerCase())) return true;

  const digitsOnly = q.replace(/\D/g, "");
  if (digitsOnly.length < 3) return false;

  // Try full normalization first; fall back to substring/suffix match for partial input.
  const normalized = normalizePkPhone(q);
  if (normalized && patient.phone === normalized) return true;
  if (digitsOnly.length >= 7) return patient.phone.endsWith(digitsOnly);
  return patient.phone.includes(digitsOnly);
}
