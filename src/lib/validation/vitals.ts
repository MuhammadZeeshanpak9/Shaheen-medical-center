import { z } from "zod";

export const vitalsSchema = z.object({
  temperatureC: z.number().min(30).max(45).optional(),
  pulseBpm: z.number().int().min(20).max(250).optional(),
  bloodPressureSystolic: z.number().int().min(50).max(260).optional(),
  bloodPressureDiastolic: z.number().int().min(30).max(180).optional(),
  weightKg: z.number().min(0.5).max(400).optional(),
  heightCm: z.number().min(20).max(260).optional(),
  respiratoryRate: z.number().int().min(5).max(80).optional(),
  oxygenSaturation: z.number().int().min(0).max(100).optional(),
});

export type VitalsInput = z.infer<typeof vitalsSchema>;
