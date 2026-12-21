import type { Role } from "@/lib/data/contract";
import { TABLE_ALLOWLIST, RPC_ALLOWLIST } from "./rls-allowlist";

/**
 * Addendum 23, Stage 0b. A minimal recording fake of the supabase-js client
 * that runs the REAL supabaseAdapter's code (not the mock adapter) and
 * throws a permission-denied-shaped error whenever the "current role" touches
 * a table/view/RPC outside TABLE_ALLOWLIST/RPC_ALLOWLIST — mimicking what
 * Postgres RLS would actually do (deny, not silently succeed), the gap the
 * mock adapter's hand-coded role checks could never catch.
 *
 * This is deliberately NOT a full Postgres emulator: it tracks role
 * permission only, not row-level filtering (e.g. "doctor's own visit" vs
 * "another doctor's visit") — that distinction is exercised by the SQL
 * checks (scripts/verify-step7), not by this unit-level guard. Its job is
 * narrower and complementary: did the TypeScript adapter even reach for a
 * table/RPC this role has zero access to, full stop.
 */

export interface RecordedAccess {
  kind: "table" | "rpc";
  name: string;
}

class PermissionDeniedError extends Error {
  constructor(kind: string, name: string, role: Role) {
    super(`permission denied for ${kind} "${name}" (role: ${role})`);
  }
}

function checkAllowed(kind: "table" | "rpc", name: string, role: Role) {
  const allowlist = kind === "table" ? TABLE_ALLOWLIST[name] : RPC_ALLOWLIST[name];
  if (!allowlist) {
    // Not in either allowlist at all — treat as denied for every role (an
    // omission in the matrix is a bug in the matrix, not a free pass).
    throw new PermissionDeniedError(kind, name, role);
  }
  if (!allowlist.includes(role)) {
    throw new PermissionDeniedError(kind, name, role);
  }
}

/** `profiles_select_own_or_admin` has TWO branches: `id = auth.uid()` (every
 * role, own row only) or admin (any row). Every role can always read its OWN
 * row — that's exactly how getCurrentUser works — so "profiles" is never
 * flatly denied by role; it's only denied when reading ANOTHER user's row as
 * a non-admin. This fake approximates that by always allowing a `.from(
 * "profiles")` reach (the row-level "own row only" restriction is a
 * Postgres-RLS-level detail this unit guard doesn't model — see the SQL
 * checks for that), while still recording the access for assertions. */
const OWN_ROW_EXEMPT_TABLES = new Set(["profiles"]);

/** A chainable query-builder stand-in. Every method returns `this` except the
 * terminal ones (`maybeSingle`, `single`, or awaiting the builder itself via
 * `then`), which resolve to { data, error }. The permission check happens
 * eagerly on `.from(table)` — a real RLS denial surfaces at query execution
 * time, but checking at `.from()` time is observationally equivalent for
 * this guard's purpose (every adapter call that reaches a table always
 * terminates the chain and awaits it) and is far simpler to implement. */
function makeQueryBuilder(table: string, role: Role, userId: string, recorded: RecordedAccess[], fixtures: FixtureProvider) {
  recorded.push({ kind: "table", name: table });
  if (!OWN_ROW_EXEMPT_TABLES.has(table)) checkAllowed("table", table, role);

  // getCurrentUser()/currentUser() reads its own profile row via `.from("profiles").eq("id",
  // userRes.user.id).maybeSingle()` — every adapter method that branches on role (e.g. "is this
  // caller pharmacy?") depends on this resolving to a real, active profile. Fixture callers only
  // need to customize OTHER tables' rows; this is supplied automatically so every test doesn't
  // have to repeat it.
  const resultRows = table === "profiles" ? [{ id: userId, username: "fixture-user", full_name: "Fixture User", role, is_active: true, created_at: new Date().toISOString() }] : fixtures.rowsFor(table);

  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: () => builder,
    in: () => builder,
    ilike: () => builder,
    or: () => builder,
    is: () => builder,
    gte: () => builder,
    lte: () => builder,
    order: () => builder,
    range: () => Promise.resolve({ data: resultRows, error: null, count: resultRows.length }),
    maybeSingle: () => Promise.resolve({ data: resultRows[0] ?? null, error: null }),
    single: () => Promise.resolve({ data: resultRows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null; count: number }) => void) =>
      Promise.resolve({ data: resultRows, error: null, count: resultRows.length }).then(resolve),
  };
  return builder;
}

export interface FixtureProvider {
  rowsFor(table: string): Record<string, unknown>[];
  rpcResultFor(name: string): unknown;
}

/** A fixture provider returning empty-but-valid results for everything — sufficient
 * for this guard, which only cares whether a table/RPC was reached at all, not what
 * it returns. A method that needs non-empty data to proceed down a particular branch
 * can pass a custom FixtureProvider per test. */
export const emptyFixtures: FixtureProvider = {
  rowsFor: () => [],
  rpcResultFor: () => null,
};

export function createRlsFakeClient(role: Role, userId: string, recorded: RecordedAccess[], fixtures: FixtureProvider = emptyFixtures) {
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: userId } } }),
      signInWithPassword: async () => ({ error: null }),
      signOut: async () => ({ error: null }),
    },
    from(table: string) {
      return makeQueryBuilder(table, role, userId, recorded, fixtures);
    },
    rpc(name: string, _args?: unknown) {
      recorded.push({ kind: "rpc", name });
      checkAllowed("rpc", name, role);
      return Promise.resolve({ data: fixtures.rpcResultFor(name), error: null });
    },
  };
}
