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
  refetch: () => void;
}

/**
 * Generic client-side data hook with refetch-on-realtime-event and a
 * polling fallback. Despite living under data/mock, this hook is adapter-
 * agnostic: it picks the mock's BroadcastChannel subscription or the real
 * Supabase Realtime subscription (postgres_changes for doctor/reception/
 * admin, private Broadcast for pharmacy — see ../supabase/realtime.ts and
 * Addendum 13, item 2) based on NEXT_PUBLIC_DATA_MODE, so no portal page
 * changes shape between the two.
 */
export function useContractQuery<T>(
  fetcher: () => Promise<Result<T>>,
  options?: { realtimeScope?: { userId: string; role: "admin" | "receptionist" | "doctor" | "pharmacy" } },
): QueryState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const run = useCallback(async () => {
    const result = await fetcherRef.current();
    if (result.ok) {
      setData(result.data);
      setError(null);
    } else {
      setError(result.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    run();
  }, [run]);

  useEffect(() => {
    const interval = setInterval(run, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [run]);

  useEffect(() => {
    if (!options?.realtimeScope) return;
    return subscribeToVisitEvents(options.realtimeScope, () => run());
  }, [options?.realtimeScope?.userId, options?.realtimeScope?.role, run]);

  return { data, loading, error, refetch: run };
}
