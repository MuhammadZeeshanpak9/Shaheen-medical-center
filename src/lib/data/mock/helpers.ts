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
 * all-digits <= 6 chars is treated as a patient code; otherwise it's
 * normalized as a phone number, matched by suffix once 7+ digits are typed.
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

  const digitsOnly = q.replace(/\D/g, "");
  if (!digitsOnly) return false;

  if (digitsOnly.length >= 7) {
    // Try full normalization first; fall back to suffix match for partial input.
    const normalized = normalizePkPhone(q);
    if (normalized && patient.phone === normalized) return true;
    return patient.phone.endsWith(digitsOnly);
  }

  return false;
}
