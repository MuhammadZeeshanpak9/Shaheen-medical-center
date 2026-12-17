import type { DataContract } from "@/lib/data/contract";

// Addendum 18, item 2 (amendment B): next.config.ts's `turbopack.resolveAlias`
// substitutes this stub for the real ./mock/adapter.ts (and its
// demo-fixtures.ts dependency, carrying literal demo password strings) in
// any NEXT_PUBLIC_DATA_MODE=supabase production build. The real module
// should never actually be reachable in that build — every DataContract
// method here throws immediately if ever called, rather than returning
// plausible-looking fake data.
function unreachable(): never {
  throw new Error(
    "mock adapter is unavailable in a NEXT_PUBLIC_DATA_MODE=supabase build (src/lib/data/mock/adapter.excluded.ts stub)",
  );
}

export const mockAdapter: DataContract = new Proxy({} as DataContract, {
  get: unreachable,
});

export function resetDemoData(): void {
  unreachable();
}
