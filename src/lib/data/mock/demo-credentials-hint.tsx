// Addendum 18, item 2 (amendment B): split out of login/page.tsx so this
// literal demo-password display text lives in a module that next.config.ts's
// `turbopack.resolveAlias` substitutes away in a supabase-mode production
// build, the same way it does for ./mock/adapter.ts — a `DATA_MODE === "mock"`
// runtime check around inline JSX text still ships the literal strings into
// every build's bundle, since that's a runtime branch, not a build-time one.
export default function DemoCredentialsHint() {
  return (
    <div className="mt-6 rounded-md bg-sky/40 p-3 text-xs text-navy/70">
      <p className="mb-1 font-semibold">Demo credentials (mock mode only):</p>
      <ul className="space-y-0.5">
        <li>admin / admin123</li>
        <li>reception / reception123</li>
        <li>doctor1, doctor2 / doctor123</li>
        <li>pharmacy / pharmacy123</li>
      </ul>
    </div>
  );
}
