/**
 * Pakistani phone number normalizer.
 *
 * Canonical output: digit-only, country-code-prefixed, e.g. "923001234567"
 * (mobile) or "92512158025" (landline) — no "+", no leading "0".
 *
 * This is the single TypeScript source of truth for phone normalization in
 * both the mock and real (Postgres `normalize_pk_phone()`) adapters. The SQL
 * version must be tested against the same fixtures (see Step 8).
 */

export function normalizePkPhone(raw: string): string | null {
  if (!raw) return null;

  // Strip everything except digits and a leading "+".
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/[^\d]/g, "");
  if (!digits) return null;

  let national: string; // digits without country code, without leading 0

  if (hasPlus && digits.startsWith("92")) {
    national = digits.slice(2);
  } else if (digits.startsWith("0092")) {
    national = digits.slice(4);
  } else if (digits.startsWith("92") && (digits.length === 11 || digits.length === 12)) {
    // "92" country code without "+" (e.g. 923001234567 or 92512158025)
    national = digits.slice(2);
  } else if (digits.startsWith("0")) {
    national = digits.slice(1);
  } else {
    national = digits;
  }

  // national should now be 10 digits: 3xx xxxxxxx (mobile) or xx xxxxxxx (landline)
  if (!/^\d{9,10}$/.test(national)) return null;

  // Mobile numbers: start with "3", total national length 10 (3xx + 7 digits)
  const isMobile = national.startsWith("3") && national.length === 10;
  // Landline numbers: area code (2-4 digits) + local number, total length 9 or 10
  const isLandline = !national.startsWith("3") && (national.length === 9 || national.length === 10);

  if (!isMobile && !isLandline) return null;

  return `92${national}`;
}

/**
 * Addendum 23, Stage 1.2: renders a normalized phone ("923001234567") as
 * "0300-1234567" for screen display — used wherever only the normalized
 * form is available (pharmacy never receives `Patient.phoneDisplay`, the
 * as-entered form; it only gets the normalized `phone` via
 * `pharmacy_patient_view`/`Visit.patientPhone`). Falls back to the raw input
 * unchanged if it doesn't look like a normalized "92" + 10-digit number.
 */
export function displayPkPhone(normalized: string | null | undefined): string {
  if (!normalized) return "";
  const match = /^92(\d{3})(\d{7})$/.exec(normalized) ?? /^92(\d{2,4})(\d{7,8})$/.exec(normalized);
  if (!match) return normalized;
  return `0${match[1]}-${match[2]}`;
}

/** Shared fixtures: used by phone.ts unit tests, the SQL parity test (Step 8), and mock demo patients. */
export const PHONE_FIXTURES: Array<{ input: string; expected: string | null }> = [
  { input: "0300-1234567", expected: "923001234567" },
  { input: "03001234567", expected: "923001234567" },
  { input: "+92 300 1234567", expected: "923001234567" },
  { input: "923001234567", expected: "923001234567" },
  { input: "0092 300 1234567", expected: "923001234567" },
  { input: "051-2158025", expected: "92512158025" },
  { input: "0512158025", expected: "92512158025" },
  { input: "92512158025", expected: "92512158025" },
  { input: "(0300) 123-4567", expected: "923001234567" },
  { input: "0300 123 4567", expected: "923001234567" },
  { input: "123", expected: null }, // too short
  { input: "030012345678901", expected: null }, // too long
  { input: "0300abc4567", expected: null }, // letters mixed in — digits-only after strip is too short to be valid
  { input: "", expected: null }, // empty input
];
