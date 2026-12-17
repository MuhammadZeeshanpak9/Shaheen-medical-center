// Addendum 18, item 2 (amendment B): stub substituted for
// ./demo-credentials-hint.tsx in a supabase-mode production build (see
// next.config.ts's turbopack.resolveAlias). Never actually rendered there —
// DATA_MODE is never "mock" in that build — but kept non-throwing in case a
// future caller forgets the mode guard, since this is a display component.
export default function DemoCredentialsHint() {
  return null;
}
