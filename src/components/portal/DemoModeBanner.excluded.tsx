// Addendum 26: stub substituted for ./DemoModeBanner.tsx in a supabase-mode
// production build (see next.config.ts's turbopack.resolveAlias). A real
// build + bundle grep showed the runtime `DATA_MODE !== "mock"` guard alone
// still shipped this component's literal "DEMO MODE — not real patient
// data" text into both the client and server chunks, the same way a
// runtime guard alone failed to keep the login page's demo-credentials text
// out of the bundle (Addendum 18, item 2). Never actually rendered in a
// supabase-mode build — PortalShell still imports from "./DemoModeBanner",
// which this file replaces at the bundler level — but kept non-throwing
// since this is a display component with no caller expecting a thrown error.
export default function DemoModeBanner() {
  return null;
}
