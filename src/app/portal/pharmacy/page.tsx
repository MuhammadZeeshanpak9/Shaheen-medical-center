"use client";

import { useState } from "react";
import { useCurrentUser } from "@/lib/data/hooks";
import PharmacyQueueList from "@/components/portal/pharmacy/PharmacyQueueList";
import DispenseForm from "@/components/portal/pharmacy/DispenseForm";
import PortalButton from "@/components/portal/PortalButton";
import type { Visit } from "@/lib/data/contract";

export default function PharmacyPage() {
  const { data: user } = useCurrentUser();
  const [activeVisit, setActiveVisit] = useState<Visit | null>(null);
  const [lastReceipt, setLastReceipt] = useState<{ visitId: string; billId: string } | null>(null);

  if (!user) return null;

  return (
    <div className="mx-auto flex max-w-5xl gap-6">
      <aside className="w-64 shrink-0">
        <h2 className="mb-2 font-semibold text-navy">Prescribed, awaiting dispense</h2>
        <PharmacyQueueList currentUser={user} onSelect={setActiveVisit} activeVisitId={activeVisit?.id} />
      </aside>

      <section className="flex-1">
        {lastReceipt && (
          <div className="mb-4 flex items-center justify-between rounded-md bg-green-50 p-3 text-sm text-green-800">
            <span>Dispensed successfully.</span>
            <PortalButton variant="secondary" onClick={() => window.open(`/portal/print/receipt/${lastReceipt.visitId}`, "_blank")}>
              Reprint receipt
            </PortalButton>
          </div>
        )}

        {!activeVisit && <p className="text-navy/60">Select a prescription from the queue.</p>}

        {activeVisit && (
          <DispenseForm
            visit={activeVisit}
            onDispensed={(billId) => {
              setLastReceipt({ visitId: activeVisit.id, billId });
              window.open(`/portal/print/receipt/${activeVisit.id}`, "_blank");
              setActiveVisit(null);
            }}
          />
        )}
      </section>
    </div>
  );
}
