/**
 * Placeholder until a real Supabase project exists — regenerate with:
 *   npx supabase gen types typescript --project-id <id> > src/types/database.ts
 * (npm script: `npm run gen-types`, added once a project id is known).
 *
 * The adapter in src/lib/data/supabase/adapter.ts does not rely on generated
 * row types — it maps RPC/table results to the contract's own types by hand,
 * using Record<string, unknown> at the call site. This placeholder only needs
 * to satisfy supabase-js's GenericSchema shape so `.from(...)`/`.rpc(...)`
 * resolve to a usable (loosely typed) row instead of `never`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- deliberately untyped placeholder, see comment above */
type AnyTable = {
  Row: Record<string, any>;
  Insert: Record<string, any>;
  Update: Record<string, any>;
  Relationships: [];
};

type AnyFunction = {
  Args: Record<string, any>;
  Returns: any;
};
/* eslint-enable @typescript-eslint/no-explicit-any */

export type Database = {
  public: {
    Tables: Record<string, AnyTable>;
    Views: Record<string, AnyTable>;
    Functions: Record<string, AnyFunction>;
    Enums: Record<string, string>;
    CompositeTypes: Record<string, Record<string, unknown>>;
  };
};
