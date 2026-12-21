"use client";

import { useEffect, useRef, useState } from "react";
import { useDoctorQueue, usePharmacyQueue, useTodayVisits, useChargesPendingVisits } from "@/lib/data/hooks";
import { createDetectionState, detectNewIds } from "@/lib/new-item-detector";
import type { UserProfile } from "@/lib/data/contract";

export interface VisitNotification {
  id: string;
  visitId: string;
  patientName: string;
}

/**
 * Addendum 23, Stage 3.5: watches the role-appropriate queue/list (which is
 * already realtime+poll backed via useContractQuery) and surfaces a
 * notification for every visit id that appears AFTER this hook's first
 * successful load — never for the items already present on mount. Built
 * entirely on the existing per-role hooks/realtime channels; this file opens
 * no new subscription of its own.
 */
export function useVisitNotifications(user: UserProfile | null): {
  notifications: VisitNotification[];
  dismiss: (id: string) => void;
} {
  const doctorQueue = useDoctorQueue(user?.role === "doctor" ? user.id : "");
  const pharmacyQueue = usePharmacyQueue(user?.role === "pharmacy" ? user : null);
  const chargesPending = useChargesPendingVisits(user?.role === "receptionist" ? user : null);
  // Reception is notified by new Charges-pending entries, not by Today's visits.
  void useTodayVisits;

  const [notifications, setNotifications] = useState<VisitNotification[]>([]);
  const stateRef = useRef(createDetectionState());

  let items: { id: string; patientName: string }[] | null = null;
  if (user?.role === "doctor") items = doctorQueue.data ?? null;
  else if (user?.role === "pharmacy") items = pharmacyQueue.data ?? null;
  else if (user?.role === "receptionist") items = chargesPending.data?.items ?? null;

  const idsKey = items ? items.map((i) => i.id).join(",") : null;

  useEffect(() => {
    if (!items) return;
    const newIds = detectNewIds(stateRef.current, items.map((i) => i.id));
    if (newIds.length === 0) return;
    const byId = new Map(items.map((i) => [i.id, i]));
    const fresh = newIds
      .map((id) => byId.get(id))
      .filter((i): i is { id: string; patientName: string } => !!i)
      .map((i) => ({ id: `${i.id}-${Date.now()}`, visitId: i.id, patientName: i.patientName }));
    if (fresh.length > 0) setNotifications((prev) => [...prev, ...fresh]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);

  useEffect(() => {
    stateRef.current = createDetectionState();
    setNotifications([]);
  }, [user?.id, user?.role]);

  function dismiss(id: string) {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }

  return { notifications, dismiss };
}
