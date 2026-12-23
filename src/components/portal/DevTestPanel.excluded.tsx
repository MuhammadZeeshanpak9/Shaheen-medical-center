import type { UserProfile } from "@/lib/data/contract";

// Addendum 26: stub substituted for ./DevTestPanel.tsx in a supabase-mode
// production build (see next.config.ts's turbopack.resolveAlias) — same
// rationale as DemoModeBanner.excluded.tsx: a real build + bundle grep
// showed the runtime `DATA_MODE !== "mock"` guard alone still shipped this
// component's literal "Dev test panel" / "Simulate latency" / "Reset demo
// data" text into both the client and server chunks. Never actually
// rendered in a supabase-mode build, but kept non-throwing since this is a
// display component with no caller expecting a thrown error.
export default function DevTestPanel(_props: { currentUser: UserProfile | null }) {
  return null;
}
