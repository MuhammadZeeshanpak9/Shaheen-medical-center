"use client";

import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useCallback, useState } from "react";
import VisitSummary from "@/components/portal/VisitSummary";
import PendingBalanceBadge from "@/components/portal/PendingBalanceBadge";
import ReceivePaymentAction from "@/components/portal/ReceivePaymentAction";
import type { Patient, PharmacyPatientView } from "@/lib/data/contract";

export default function PatientDetail({ patient }: { patient: Patient | PharmacyPatientView }) {
  const fetchHistory = useCallback(() => data.getPatientVisitHistory(patient.id, { pageSize: 50 }), [patient.id]);
  const { data: history, loading } = useContractQuery(fetchHistory, undefined);
  const [refreshToken, setRefreshToken] = useState(0);
  const [showReceive, setShowReceive] = useState(false);

  const fetchBalance = useCallback(async () => {
    const res = await data.getBalance({ patientId: patient.id });
    if (!res.ok) return res;
    const total = res.data.filter((r) => r.scope === "charges" || r.scope === "medicine").reduce((sum, r) => sum + r.balance, 0);
    return { ok: true as const, data: total };
  }, [patient.id]);

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold text-navy">{patient.fullName}</h3>
        <PendingBalanceBadge fetcher={fetchBalance} refreshToken={refreshToken} />
      </div>
      <p className="text-sm text-navy/60">{patient.patientCode}</p>
      {"phoneDisplay" in patient && <p className="text-sm text-navy/60">{patient.phoneDisplay}</p>}
      {"age" in patient && patient.age !== undefined && <p className="text-sm text-navy/60">Age: {patient.age}</p>}
      {"address" in patient && patient.address && <p className="text-sm text-navy/60">{patient.address}</p>}

      <div className="mt-2">
        {!showReceive ? (
          <button onClick={() => setShowReceive(true)} className="text-sm text-blue underline">
            Receive a charges payment
          </button>
        ) : (
          <ReceiveChargesPaymentInline
            patientId={patient.id}
            onDone={() => {
              setShowReceive(false);
              setRefreshToken((t) => t + 1);
            }}
          />
        )}
      </div>

      <h4 className="mt-4 mb-2 font-semibold text-navy">Visit history</h4>
      {loading && <p className="text-sm text-navy/60">Loading…</p>}
      {history && history.items.length === 0 && <p className="text-sm text-navy/60">No previous visits.</p>}
      <div className="flex flex-col gap-2">
        {history?.items.map((v) => (
          <details key={v.id} className="rounded-md border border-line/60 p-2">
            <summary className="cursor-pointer text-sm">
              {new Date(v.createdAt).toLocaleDateString()} — <span className="capitalize">{v.status.replace("_", " ")}</span>
            </summary>
            <div className="mt-2">
              <VisitSummary visit={v} />
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}

function ReceiveChargesPaymentInline({ patientId, onDone }: { patientId: string; onDone: () => void }) {
  const fetchBalance = useCallback(() => data.getBalance({ patientId }), [patientId]);
  const { data: balances } = useContractQuery(fetchBalance, undefined);
  const chargesBalance = balances?.find((b) => b.scope === "charges")?.balance ?? 0;

  if (chargesBalance <= 0) return <p className="text-sm text-navy/60">No charges balance is currently pending.</p>;

  return (
    <ReceivePaymentAction
      balance={chargesBalance}
      onReceive={(amount, idempotencyKey) => data.receivePendingPayment({ scope: "charges", amount, idempotencyKey, identity: { patientId } })}
      onReceived={onDone}
    />
  );
}
