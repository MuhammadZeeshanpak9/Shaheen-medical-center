"use client";

import { useState } from "react";
import { useCurrentUser } from "@/lib/data/hooks";
import PharmacyQueueList from "@/components/portal/pharmacy/PharmacyQueueList";
import DispenseForm from "@/components/portal/pharmacy/DispenseForm";
import WalkinBillForm from "@/components/portal/walkin/WalkinBillForm";
import WalkinBillsList from "@/components/portal/walkin/WalkinBillsList";
import PortalButton from "@/components/portal/PortalButton";
import type { Visit, WalkinBill } from "@/lib/data/contract";

type Tab = "queue" | "walkin";

export default function PharmacyPage() {
  const { data: user } = useCurrentUser();
  const [tab, setTab] = useState<Tab>("queue");
  const [activeVisit, setActiveVisit] = useState<Visit | null>(null);
  const [lastReceipt, setLastReceipt] = useState<{ visitId: string; billId: string } | null>(null);
  const [lastWalkinBill, setLastWalkinBill] = useState<WalkinBill | null>(null);

  if (!user) return null;

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex gap-2 border-b border-line">
        <button
          onClick={() => setTab("queue")}
          className={`px-3 py-2 text-sm font-medium ${tab === "queue" ? "border-b-2 border-blue text-navy" : "text-navy/50"}`}
        >
          Prescription queue
        </button>
        <button
          onClick={() => setTab("walkin")}
          className={`px-3 py-2 text-sm font-medium ${tab === "walkin" ? "border-b-2 border-blue text-navy" : "text-navy/50"}`}
        >
          New walk-in bill
        </button>
      </div>

      {tab === "queue" && (
        <div className="flex gap-6">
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
                key={activeVisit.id}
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
      )}

      {tab === "walkin" && (
        <div>
          {lastWalkinBill && (
            <div className="mb-4 flex items-center justify-between rounded-md bg-green-50 p-3 text-sm text-green-800">
              <span>
                Walk-in bill {lastWalkinBill.walkinBillCode} saved — total {lastWalkinBill.grandTotal}.
              </span>
              <div className="flex gap-2">
                <PortalButton variant="secondary" onClick={() => window.open(`/portal/print/walkin-bill/${lastWalkinBill.id}?format=thermal`, "_blank")}>
                  Print thermal
                </PortalButton>
                <PortalButton variant="secondary" onClick={() => window.open(`/portal/print/walkin-bill/${lastWalkinBill.id}?format=a4`, "_blank")}>
                  Print A4
                </PortalButton>
              </div>
            </div>
          )}

          <WalkinBillForm
            onSaved={(bill, format) => {
              setLastWalkinBill(bill);
              window.open(`/portal/print/walkin-bill/${bill.id}?format=${format}`, "_blank");
            }}
          />

          <WalkinBillsList title="Today's walk-in bills" />
        </div>
      )}
    </div>
  );
}
