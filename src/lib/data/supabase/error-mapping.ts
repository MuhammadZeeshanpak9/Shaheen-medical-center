import type { ErrorCode, Result } from "@/lib/data/contract";

const KNOWN_CODES: ErrorCode[] = [
  "VALIDATION_ERROR",
  "OPEN_VISIT_EXISTS",
  "INSUFFICIENT_STOCK",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_TRANSITION",
  "ALREADY_BILLED",
  "UNAUTHENTICATED",
  "CHARGES_NOT_FINALIZED",
  "CHARGES_LOCKED",
  "BILL_ALREADY_VOIDED",
  "UNKNOWN_ERROR",
];

/**
 * RPC bodies raise exceptions prefixed "CODE: message" (see supabase/migrations).
 * This maps a Postgres error's message back to the contract's structured Result<T>
 * shape — the same error codes the mock returns for the same situations.
 */
export function mapPostgresError<T>(error: { message: string }): Result<T> {
  const match = error.message.match(/^([A-Z_]+):\s*([\s\S]*)$/);
  if (match) {
    const [, code, message] = match;
    if (KNOWN_CODES.includes(code as ErrorCode)) {
      return { ok: false, code: code as ErrorCode, message, details: parseDetails(message) };
    }
  }
  return { ok: false, code: "UNKNOWN_ERROR", message: error.message };
}

function parseDetails(message: string): unknown {
  // INSUFFICIENT_STOCK messages: "insufficient stock for X (available N, requested M)."
  const stockMatch = message.match(/insufficient stock for (.+) \(available (-?\d+(?:\.\d+)?), requested (-?\d+(?:\.\d+)?)\)/i);
  if (stockMatch) {
    return { medicineName: stockMatch[1], available: Number(stockMatch[2]), requested: Number(stockMatch[3]) };
  }
  const openVisitMatch = message.match(/already has an open visit \((.+)\)/i);
  if (openVisitMatch) {
    return { visitId: openVisitMatch[1] };
  }
  return undefined;
}

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}
