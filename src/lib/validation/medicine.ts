import { z } from "zod";

export const stockInSchema = z.object({
  medicineId: z.string().uuid(),
  quantity: z.number().int().positive(),
  isPack: z.boolean(),
  pricePerUnit: z.number().positive(),
});

export const adjustStockSchema = z.object({
  medicineId: z.string().uuid(),
  deltaBaseUnits: z.number().int(),
  reason: z.string().trim().min(1, "A reason is required"),
});

export const dispenseLineSchema = z.object({
  visitMedicineId: z.string().uuid(),
  quantity: z.number().positive(),
  isPack: z.boolean(),
});

export type StockInInput = z.infer<typeof stockInSchema>;
export type AdjustStockInput = z.infer<typeof adjustStockSchema>;
export type DispenseLineInput = z.infer<typeof dispenseLineSchema>;
