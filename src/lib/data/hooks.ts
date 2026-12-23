"use client";

import { useCallback, useMemo } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { UserProfile } from "@/lib/data/contract";

export function usePatientSearch(query: string) {
  return useContractQuery(() => data.searchPatients(query), undefined);
}

export function useDoctorQueue(doctorId: string) {
  const scope = useMemo(() => ({ userId: doctorId, role: "doctor" as const }), [doctorId]);
  // An empty doctorId means this hook is called by a non-doctor caller that
  // must still call it unconditionally (rules of hooks) but has no real
  // queue to fetch — e.g. useVisitNotifications for a reception/pharmacy/
  // admin user. Skip the fetch, poll, and realtime subscription entirely
  // rather than querying `doctor_id=eq.` (a 400) and opening a
  // `visits-changes-` (empty-suffix) realtime channel.
  return useContractQuery(() => data.getDoctorQueue(doctorId), { realtimeScope: scope, enabled: doctorId !== "" });
}

export function usePharmacyQueue(currentUser: UserProfile | null) {
  const scope = useMemo(
    () => (currentUser ? { userId: currentUser.id, role: currentUser.role } : undefined),
    [currentUser],
  );
  return useContractQuery(() => data.getPharmacyQueue(), scope ? { realtimeScope: scope } : undefined);
}

export function useTodayVisits(currentUser: UserProfile | null) {
  const scope = useMemo(
    () => (currentUser ? { userId: currentUser.id, role: currentUser.role } : undefined),
    [currentUser],
  );
  return useContractQuery(() => data.getTodayVisits(), scope ? { realtimeScope: scope } : undefined);
}

export function useChargesPendingVisits(currentUser: UserProfile | null) {
  const scope = useMemo(
    () => (currentUser ? { userId: currentUser.id, role: currentUser.role } : undefined),
    [currentUser],
  );
  return useContractQuery(() => data.getChargesPendingVisits({ pageSize: 50 }), scope ? { realtimeScope: scope } : undefined);
}

export function useActiveDoctors() {
  return useContractQuery(() => data.getActiveDoctors(), undefined);
}

/** Addendum 23, Stage 1.1/Amendment G5: includes inactive doctors, for resolving a doctor's name on an existing visit. */
export function useAllDoctors() {
  return useContractQuery(() => data.getAllDoctors(), undefined);
}

export function useSettings() {
  return useContractQuery(() => data.getSettings(), undefined);
}

export function useCurrentUser() {
  return useContractQuery(() => data.getCurrentUser(), undefined);
}

/**
 * Addendum 17, Part A. identity is nullable so callers can defer the lookup
 * until a patientId/customerPhone is actually known (e.g. the walk-in form
 * only has a phone once the user has typed a valid one).
 */
export function useBalance(identity: { patientId: string } | { customerPhone: string } | null) {
  const identityKey = identity ? ("patientId" in identity ? `p:${identity.patientId}` : `c:${identity.customerPhone}`) : null;
  const fetcher = useCallback(() => {
    if (!identity) return Promise.resolve({ ok: true as const, data: [] });
    return data.getBalance(identity);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identityKey]);
  return useContractQuery(fetcher, undefined);
}
