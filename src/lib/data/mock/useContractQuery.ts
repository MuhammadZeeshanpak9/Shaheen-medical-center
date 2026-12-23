"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Result } from "@/lib/data/contract";
import { subscribeToVisitEvents as subscribeToMockVisitEvents } from "./realtime";
import { subscribeToVisitEvents as subscribeToSupabaseVisitEvents } from "../supabase/realtime";
import { DATA_MODE } from "../index";

const subscribeToVisitEvents = DATA_MODE === "supabase" ? subscribeToSupabaseVisitEvents : subscribeToMockVisitEvents;

const POLL_INTERVAL_MS = 10_000;

export interface QueryState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  /** Set when a background poll/realtime refetch fails while `data` already holds a
   * prior successful result (Addendum 22, item 1d) — never shown as a blocking error
   * screen, only as a small non-blocking indicator alongside the still-rendered data. */
  refreshError: string | null;
  refetch: () => void;
}

/**
 * Structural equality for the plain JSON-shaped values this hook returns
 * (Addendum 22, item 1b). Deliberately hand-rolled instead of
 * JSON.stringify(a) === JSON.stringify(b) — stringify is sensitive to key
 * order, which isn't guaranteed stable across two separately-constructed
 * objects with the same content.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a as Record<string, unknown>);
  const bKeys = Object.keys(b as Record<string, unknown>);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
  }
  return true;
}

/**
 * Generic client-side data hook with refetch-on-realtime-event and a
 * polling fallback. Despite living under data/mock, this hook is adapter-
 * agnostic: it picks the mock's BroadcastChannel subscription or the real
 * Supabase Realtime subscription (postgres_changes for doctor/reception/
 * admin, private Broadcast for pharmacy — see ../supabase/realtime.ts and
 * Addendum 13, item 2) based on NEXT_PUBLIC_DATA_MODE, so no portal page
 * changes shape between the two.
 *
 * Addendum 22 hardening:
 *  - item 1b: a refetch that returns content deeply equal to the current
 *    `data` keeps the SAME object identity, so a consumer's `useEffect`
 *    keyed on `data` does not re-fire for a no-op poll. This is
 *    defense-in-depth alongside each form's own id-keyed seeding effect —
 *    it does not by itself make it safe to depend an effect on `data`.
 *  - item 1c: an optional `queryKey` lets a caller that fetches "the record
 *    for id X" force an immediate reset-and-refetch when X changes, instead
 *    of silently continuing to serve the previous id's data until the next
 *    ~10s poll resolves.
 *  - item 1d: a background poll/realtime failure that happens AFTER a
 *    successful first load no longer clears `data` or raises the blocking
 *    `error` — it's surfaced via `refreshError` only, so an open form is
 *    never replaced by an error screen just because one background refresh
 *    failed.
 *
 * Addendum 18, item 7: `run()` now carries a monotonically increasing
 * request id. If `queryKey` changes twice in quick succession (e.g.
 * switching visit A -> B rapidly), nothing previously stopped A's slower
 * in-flight fetch from resolving AFTER B's queryKey-triggered fetch and
 * unconditionally overwriting B's correct data with A's stale result — a
 * real late-response race. A request whose id is no longer the latest
 * issued one when it resolves is now silently discarded.
 */
export function useContractQuery<T>(
  fetcher: () => Promise<Result<T>>,
  options?: {
    realtimeScope?: { userId: string; role: "admin" | "receptionist" | "doctor" | "pharmacy" };
    queryKey?: string | number;
    /**
     * When false, skips the initial fetch, the poll interval, and the
     * realtime subscription entirely — for a hook that is always called
     * (React's rules of hooks) but has no real id/scope yet for this caller,
     * e.g. useDoctorQueue("") for a non-doctor user. Defaults to true.
     */
    enabled?: boolean;
  },
): QueryState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const hasLoadedRef = useRef(false);
  const latestRequestIdRef = useRef(0);
  const enabled = options?.enabled ?? true;

  const run = useCallback(async () => {
    if (!enabled) return;
    const requestId = ++latestRequestIdRef.current;
    const result = await fetcherRef.current();
    if (requestId !== latestRequestIdRef.current) return; // a newer request has since superseded this one
    if (result.ok) {
      setData((prev) => (prev !== null && deepEqual(prev, result.data) ? prev : result.data));
      setError(null);
      setRefreshError(null);
      hasLoadedRef.current = true;
    } else if (hasLoadedRef.current) {
      // A later background poll/realtime refetch failed — keep serving the
      // last good data, surface this as a non-blocking refresh error only.
      setRefreshError(result.message);
    } else {
      setError(result.message);
    }
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    run();
  }, [run, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const interval = setInterval(run, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [run, enabled]);

  useEffect(() => {
    if (!enabled) return;
    if (!options?.realtimeScope) return;
    return subscribeToVisitEvents(options.realtimeScope, () => run());
  }, [options?.realtimeScope?.userId, options?.realtimeScope?.role, run, enabled]);

  // Addendum 22, item 1c: force an immediate reset-and-refetch when the
  // caller's queryKey changes, rather than continuing to serve the
  // previous key's stale data until the next poll tick.
  const queryKey = options?.queryKey;
  const prevQueryKeyRef = useRef(queryKey);
  const isFirstQueryKeyRender = useRef(true);
  useEffect(() => {
    if (isFirstQueryKeyRender.current) {
      isFirstQueryKeyRender.current = false;
      prevQueryKeyRef.current = queryKey;
      return;
    }
    if (queryKey === prevQueryKeyRef.current) return;
    prevQueryKeyRef.current = queryKey;
    hasLoadedRef.current = false;
    setData(null);
    setLoading(true);
    setError(null);
    setRefreshError(null);
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, run]);

  return { data, loading, error, refreshError, refetch: run };
}
