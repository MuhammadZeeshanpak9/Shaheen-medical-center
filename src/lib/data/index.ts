import type { DataContract } from "./contract";
import { mockAdapter } from "@/lib/data/mock/adapter";
import { supabaseAdapter } from "./supabase/adapter";

export const DATA_MODE: "mock" | "supabase" = process.env.NEXT_PUBLIC_DATA_MODE === "supabase" ? "supabase" : "mock";

// Addendum 18, item 2 (amendment B): in a real (NEXT_PUBLIC_DATA_MODE=supabase)
// production build, `./mock/adapter` is aliased in next.config.ts's
// `turbopack.resolveAlias` to a stub module that never pulls in
// demo-fixtures.ts's literal demo password strings — neither a runtime
// branch here nor a dynamic `import()` actually keeps those strings out of
// the shipped bundle (confirmed by real build + bundle greps), since
// Turbopack bundles both sides of a dynamic import as loadable chunks
// regardless of which literal the condition resolves to. The resolveAlias
// swap is a true build-time module substitution, not a runtime branch.
export const data: DataContract = DATA_MODE === "supabase" ? supabaseAdapter : mockAdapter;

export * from "./contract";
