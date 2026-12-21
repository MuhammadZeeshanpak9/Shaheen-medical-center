"use client";

import { Suspense, useCallback, useEffect, useRef } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useSettings } from "@/lib/data/hooks";
import { A4Letterhead } from "@/components/portal/print/A4Letterhead";
import ThermalPage, { type ThermalPageHandle } from "@/components/portal/print/ThermalPage";
import type { Result } from "@/lib/data/contract";
import { formatMoney } from "@/lib/money";

/**
 * Walk-in bill print page — one route, two layouts, chosen by ?format=
 * (thermal | a4), matching the admin's "default format" setting. Thermal
 * follows the Black Copper BC-87AC pattern from the existing receipt pages:
 * 72mm content centered on an 80mm roll, @page sized to match the roll so
 * the browser print dialog doesn't add its own margins. ?reprint=1 (set by
 * WalkinBillsList's reprint buttons) shows "Duplicate copy" — the page
 * opened right after Save&Print never carries that param.
 */
export default function WalkinBillPrintPage() {
  // useSearchParams requires a Suspense boundary in a static/production build.
  return (
    <Suspense fallback={<p className="p-8 text-navy/60">Loading…</p>}>
      <WalkinBillPrintPageInner />
    </Suspense>
  );
}

function WalkinBillPrintPageInner() {
  const { billId } = useParams<{ billId: string }>();
  const searchParams = useSearchParams();
  const format = searchParams.get("format") === "a4" ? "a4" : "thermal";
  const isReprint = searchParams.get("reprint") === "1";
  const { data: settings } = useSettings();

  const fetchData = useCallback(async () => {
    const billRes = await data.getWalkinBill(billId);
    if (!billRes.ok) return billRes as Result<never>;
    const ledgerRes = await data.getWalkinLedgerSummary(billId);
    if (!ledgerRes.ok) return ledgerRes as Result<never>;
    return { ok: true as const, data: { ...billRes.data, ledger: ledgerRes.data } };
  }, [billId]);
  const { data: result, loading, error } = useContractQuery(fetchData, undefined);

  // Auto-print exactly once per page load — see the prescription print page
  // for why a ref guard is needed against useContractQuery's ~10s polling.
  const hasAutoPrinted = useRef(false);
  const thermalRef = useRef<ThermalPageHandle>(null);
  useEffect(() => {
    if (result && !hasAutoPrinted.current) {
      hasAutoPrinted.current = true;
      const t = setTimeout(() => {
        if (format === "thermal") thermalRef.current?.print();
        else window.print();
      }, 300);
      return () => clearTimeout(t);
    }
  }, [result, format]);

  if (loading) return <p className="p-8 text-navy/60">Loading…</p>;
  if (error || !result) return <p className="p-8 text-red-600">{error ?? "Could not load walk-in bill."}</p>;

  const { bill, items, ledger } = result;

  if (format === "thermal") {
    return (
      <ThermalPage
        ref={thermalRef}
        actions={
          <button
            onClick={() => thermalRef.current?.print()}
            className="mx-auto mt-4 block w-[72mm] rounded-md bg-blue py-2 font-semibold text-white print:hidden"
          >
            Reprint
          </button>
        }
      >
        {/* A plain <style> tag (not styled-jsx) — this app's root layout has
            no styled-jsx StyleRegistry wired up for the App Router. The
            @page size itself now comes from ThermalPage (Addendum 24); this
            tag only keeps the page-break-avoidance rule for line items. */}
        <style>{`
          .walkin-thermal-line {
            page-break-inside: avoid;
            break-inside: avoid;
          }
        `}</style>
        <div className="text-[12px] leading-tight">
          <div className="mb-2 text-center">
            <p className="font-bold">{settings?.clinicName}</p>
            <p>{settings?.clinicAddress}</p>
            <p>{settings?.clinicPhone}</p>
          </div>
          <div className="mb-2 border-t border-dashed border-black pt-1 text-center">
            <p className="font-semibold">Walk-in bill — no consultation</p>
          </div>
          {bill.status === "voided" && <p className="mb-2 text-center font-bold">VOIDED</p>}
          {isReprint && <p className="mb-2 text-center">Duplicate copy</p>}
          <div className="mb-2 border-t border-dashed border-black pt-1">
            <p>Bill #{bill.walkinBillCode}</p>
            <p>{new Date(bill.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Karachi" })}</p>
            <p>{bill.customerName}</p>
            {bill.customerPhoneDisplay && <p>{bill.customerPhoneDisplay}</p>}
          </div>
          <table className="w-full border-t border-dashed border-black pt-1">
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="walkin-thermal-line">
                  <td>
                    {item.lineName} x{item.quantity}
                  </td>
                  <td className="text-right">{formatMoney(item.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 border-t border-dashed border-black pt-1">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span>{formatMoney(bill.subtotal)}</span>
            </div>
            {bill.discountPercent > 0 && (
              <div className="flex justify-between">
                <span>Discount ({bill.discountPercent}%)</span>
                <span>-{formatMoney(bill.discountAmount)}</span>
              </div>
            )}
            <div className="flex justify-between font-bold">
              <span>Total</span>
              <span>{formatMoney(bill.grandTotal)}</span>
            </div>
            {ledger.pending > 0 && (
              <>
                <div className="flex justify-between">
                  <span>Received</span>
                  <span>{formatMoney(ledger.totalPaid)}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Pending</span>
                  <span>{formatMoney(ledger.pending)}</span>
                </div>
              </>
            )}
          </div>
          {bill.servedByUsername && <p className="mt-1">Served by: {bill.servedByUsername}</p>}
          <p className="mt-3 text-center">{settings?.receiptFooter}</p>
        </div>
      </ThermalPage>
    );
  }

  const showLetterhead = settings?.printLetterheadOnA4 ?? true;

  return (
    <A4Letterhead showLetterhead={showLetterhead} footerAddress={settings?.clinicAddress}>
      {!showLetterhead && (
        <div className="mb-4 text-center">
          <p className="text-xl font-bold">{settings?.clinicName}</p>
          <p>{settings?.clinicAddress}</p>
          <p>{settings?.clinicPhone}</p>
        </div>
      )}
      <div className="mb-4 flex items-center justify-between border-t border-b border-black py-2">
        <div>
          <p className="font-semibold">Walk-in bill — no consultation</p>
          <p>Bill #{bill.walkinBillCode}</p>
          <p>{new Date(bill.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Karachi" })}</p>
        </div>
        <div className="text-right">
          <p>{bill.customerName}</p>
          {bill.customerPhoneDisplay && <p>{bill.customerPhoneDisplay}</p>}
        </div>
      </div>
      {bill.status === "voided" && <p className="mb-4 text-center text-lg font-bold text-red-600">VOIDED</p>}
      {isReprint && <p className="mb-4 text-center">Duplicate copy</p>}
      <table className="mb-4 w-full text-left">
        <thead>
          <tr className="border-b border-black">
            <th className="py-1">Item</th>
            <th className="py-1 text-right">Qty</th>
            <th className="py-1 text-right">Unit price</th>
            <th className="py-1 text-right">Line total</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="border-b border-black/20">
              <td className="py-1">{item.lineName}</td>
              <td className="py-1 text-right">{item.quantity}</td>
              <td className="py-1 text-right">{formatMoney(item.unitPrice)}</td>
              <td className="py-1 text-right">{formatMoney(item.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="ml-auto w-64">
        <div className="flex justify-between">
          <span>Subtotal</span>
          <span>{formatMoney(bill.subtotal)}</span>
        </div>
        {bill.discountPercent > 0 && (
          <div className="flex justify-between">
            <span>Discount ({bill.discountPercent}%)</span>
            <span>-{formatMoney(bill.discountAmount)}</span>
          </div>
        )}
        <div className="flex justify-between border-t border-black pt-1 font-bold">
          <span>Total</span>
          <span>{formatMoney(bill.grandTotal)}</span>
        </div>
        {ledger.pending > 0 && (
          <>
            <div className="flex justify-between text-sm">
              <span>Received</span>
              <span>{formatMoney(ledger.totalPaid)}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-red-700">
              <span>Pending</span>
              <span>{formatMoney(ledger.pending)}</span>
            </div>
          </>
        )}
      </div>
      {bill.servedByUsername && <p className="mt-4">Served by: {bill.servedByUsername}</p>}
      <p className="mt-8 text-center text-sm">{settings?.receiptFooter}</p>

      <button onClick={() => window.print()} className="mt-6 w-full rounded-md bg-blue py-2 font-semibold text-white print:hidden">
        Reprint
      </button>
    </A4Letterhead>
  );
}
