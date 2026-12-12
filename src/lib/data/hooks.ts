"use client";

import { useMemo } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { UserProfile } from "@/lib/data/contract";

export function usePatientSearch(query: string) {
  return useContractQuery(() => data.searchPatients(query), undefined);
}

export function useDoctorQueue(doctorId: string) {
  const scope = useMemo(() => ({ userId: doctorId, role: "doctor" as const }), [doctorId]);
  return useContractQuery(() => data.getDoctorQueue(doctorId), { realtimeScope: scope });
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

export function useSettings() {
  return useContractQuery(() => data.getSettings(), undefined);
}

export function useCurrentUser() {
  return useContractQuery(() => data.getCurrentUser(), undefined);
}
