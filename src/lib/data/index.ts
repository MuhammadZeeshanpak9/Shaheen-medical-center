import type { DataContract } from "./contract";
import { mockAdapter } from "./mock/adapter";
import { supabaseAdapter } from "./supabase/adapter";

export const DATA_MODE: "mock" | "supabase" = process.env.NEXT_PUBLIC_DATA_MODE === "supabase" ? "supabase" : "mock";

export const data: DataContract = DATA_MODE === "supabase" ? supabaseAdapter : mockAdapter;

export * from "./contract";
