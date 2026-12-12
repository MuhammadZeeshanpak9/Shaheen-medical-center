import { z } from "zod";

export const genderSchema = z.enum(["male", "female", "other"]);

export const patientInputSchema = z.object({
  fullName: z.string().trim().min(1, "Full name is required").max(200),
  phone: z.string().trim().min(1, "Phone is required"),
  age: z.number().int().min(0).max(120).optional(),
  gender: genderSchema.optional(),
  address: z.string().trim().max(500).optional(),
});

export type PatientInput = z.infer<typeof patientInputSchema>;
