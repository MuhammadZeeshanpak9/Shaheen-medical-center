"use client";

import { useEffect, useRef, useState } from "react";
import type { Result } from "@/lib/data/contract";

const POLL_MS = 30_000;

/**
 * Red "Pending Rs N" warning badge — never disables anything, never blocks a
 * submit. Its own background refresh must never remount or reset a sibling
 * form's state (Addendum 21, amendment 6: a known user-reported bug class —
 * typed form data disappearing after a few seconds). To guarantee that, this
 * component owns its own fetch/poll entirely internally and is never given a
 * `key` tied to fetched data by any caller — it only ever takes a stable
 * `fetcher` reference (and `refreshToken`, bumped by the caller after a
 * payment, to force one extra fetch without remounting).
 */
export default function PendingBalanceBadge({
  fetcher,
  refreshToken,
}: {
  fetcher: () => Promise<Result<number>>;
  refreshToken?: number;
}) {
  const [balance, setBalance] = useState<number | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const res = await fetcherRef.current();
      if (!cancelled && res.ok) setBalance(res.data);
    }

    load();
    const interval = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [refreshToken]);

  if (balance === null || balance <= 0) return null;

  return <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">Pending Rs {balance}</span>;
}
