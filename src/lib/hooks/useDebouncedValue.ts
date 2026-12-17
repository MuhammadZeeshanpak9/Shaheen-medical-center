import { useEffect, useState } from "react";

/** Returns `value`, delayed by `delayMs` of inactivity. The first debounce primitive in this codebase (Addendum 21). */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
