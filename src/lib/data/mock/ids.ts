let counter = 0;

/** Deterministic-enough fake UUID generator for mock-mode entities. */
export function mockId(prefix = "id"): string {
  counter += 1;
  const rand = Math.random().toString(16).slice(2, 10);
  return `${prefix}-${Date.now().toString(16)}-${counter}-${rand}`;
}
