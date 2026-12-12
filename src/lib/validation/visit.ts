import { z } from "zod";

export const consultationFeeSchema = z.number().min(0).max(1_000_000);

export const cancelVisitSchema = z.object({
  reason: z.string().trim().min(1, "A reason is required"),
});

export const visitMedicineLineSchema = z
  .object({
    medicineId: z.string().uuid().nullable(),
    customText: z.string().trim().max(200).nullable(),
    quantity: z.number().positive(),
    isPack: z.boolean(),
    instructions: z.string().trim().max(500).optional(),
  })
  .refine((line) => (line.medicineId === null) !== (line.customText === null), {
    message: "Exactly one of medicineId or customText must be set",
  });

export type VisitMedicineLineInput = z.infer<typeof visitMedicineLineSchema>;
