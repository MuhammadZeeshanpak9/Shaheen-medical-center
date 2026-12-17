import { z } from "zod";

export const WALKIN_BILL_MAX_LINES = 30;

// Addendum 20, item 1: money fields allow up to 2 decimal places (paise),
// not whole rupees only — mirrors the SQL ledger's `amount = round(amount, 2)`
// constraint. Quantity fields stay `.int()`; they're unit counts, not money.
const moneyNonnegative = z.number().nonnegative().refine((n) => n === Math.round(n * 100) / 100, "must be a number with at most 2 decimals");

// Ids here are plain non-empty strings, not z.string().uuid() — the mock
// adapter's demo fixtures use non-UUID ids (e.g. "m-MED001"), and real
// UUID-ness is a Postgres-side guarantee enforced at the RPC boundary, not a
// TS-level contract (same convention as visit.ts's visitMedicineLineSchema,
// which is also never UUID-validated at this layer for the same reason).
export const walkinBillLineInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stock"),
    medicineId: z.string().min(1),
    quantity: z.number().int().positive(),
    isPack: z.boolean(),
  }),
  z.object({
    kind: z.literal("test"),
    testId: z.string().min(1),
    quantity: z.number().int().positive(),
    // Addendum 15, item 3: optional override — when omitted, the server
    // falls back to the test's master price, raising VALIDATION_ERROR if
    // that master price is also null (never silently bills Rs 0).
    unitPrice: moneyNonnegative.optional(),
  }),
  z.object({
    kind: z.literal("service"),
    serviceId: z.string().min(1).nullable(),
    lineName: z.string().trim().min(1).max(100).optional(),
    unitPrice: moneyNonnegative,
    quantity: z.number().int().positive(),
  }),
]);

export const createWalkinBillSchema = z.object({
  customerName: z.string().trim().min(1, "Customer name is required").max(100),
  customerPhone: z.string().trim().optional(),
  discountPercent: z.number().min(0).max(100),
  // Addendum 15, item 4a: a null/missing key would silently disable replay
  // protection — reject it at the TS layer too, not only in SQL.
  idempotencyKey: z.string().min(1, "An idempotency key is required"),
  lines: z.array(walkinBillLineInputSchema).min(1, "At least one line is required").max(WALKIN_BILL_MAX_LINES, `A bill may have at most ${WALKIN_BILL_MAX_LINES} lines`),
  // Addendum 17, A2c: omitted/undefined means "paid in full" — validated server-side against the computed grand total.
  amountReceived: moneyNonnegative.optional(),
});

export const voidWalkinBillSchema = z.object({
  reason: z.string().trim().min(5, "A reason of at least 5 characters is required"),
});

export const walkinServiceNameSchema = z.string().trim().min(1, "Name is required").max(100);
export const walkinServicePriceSchema = moneyNonnegative;

export type WalkinBillLineInputParsed = z.infer<typeof walkinBillLineInputSchema>;
export type CreateWalkinBillInput = z.infer<typeof createWalkinBillSchema>;
