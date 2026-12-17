"use client";

import { useEffect, useRef, useState } from "react";
import { data } from "@/lib/data";
import { useSettings } from "@/lib/data/hooks";
import PortalButton from "@/components/portal/PortalButton";

export default function AdminSettingsPage() {
  const { data: settings, refetch } = useSettings();
  const [form, setForm] = useState({
    clinicName: "",
    clinicAddress: "",
    clinicPhone: "",
    defaultConsultationFee: 0,
    receiptFooter: "",
    whatsappRemindersEnabled: false,
    maxDiscountPercent: 100,
    walkinBillDefaultPrintFormat: "thermal" as "thermal" | "a4",
    printLetterheadOnA4: true,
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  // Addendum 22, item 1: seed `form` from the fetched `settings` only the
  // first time it becomes available — never again merely because
  // useContractQuery's ~10s poll returns a new object identity, which was
  // silently clobbering an admin's in-progress, unsaved edits. Re-seed again
  // only after the admin's own successful save below.
  const hasSeededRef = useRef(false);
  useEffect(() => {
    if (hasSeededRef.current || !settings) return;
    hasSeededRef.current = true;
    setForm(settings);
  }, [settings]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    const res = await data.updateSettings(form);
    setSaving(false);
    if (res.ok) {
      setSaved(true);
      hasSeededRef.current = false;
      refetch();
    }
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Settings</h1>
      <form onSubmit={handleSubmit} className="flex flex-col gap-3 rounded-md border border-line bg-white p-4">
        <label className="flex flex-col gap-1 text-sm text-navy">
          Clinic name
          <input value={form.clinicName} onChange={(e) => setForm({ ...form, clinicName: e.target.value })} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          Clinic address
          <input value={form.clinicAddress} onChange={(e) => setForm({ ...form, clinicAddress: e.target.value })} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          Clinic phone
          <input value={form.clinicPhone} onChange={(e) => setForm({ ...form, clinicPhone: e.target.value })} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          Default consultation fee
          <input
            type="number"
            min="0"
            step="0.01"
            value={form.defaultConsultationFee}
            onChange={(e) => setForm({ ...form, defaultConsultationFee: Number(e.target.value) })}
            className="rounded-md border border-line px-3 py-2 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          Receipt footer
          <textarea
            value={form.receiptFooter}
            onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })}
            className="rounded-md border border-line px-3 py-2 text-sm"
            rows={2}
          />
        </label>

        <div className="mt-2 border-t border-line pt-3">
          <h2 className="mb-2 font-semibold text-navy">WhatsApp follow-up reminders</h2>
          <label className="mb-3 flex items-center gap-2 text-sm text-navy">
            <input
              type="checkbox"
              checked={form.whatsappRemindersEnabled}
              onChange={(e) => setForm({ ...form, whatsappRemindersEnabled: e.target.checked })}
            />
            Send automatic WhatsApp reminders (1 hour after dispense, and again 24 hours after dispense)
          </label>
          {!form.whatsappRemindersEnabled && (
            <div className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              Reminders are currently OFF. This is the default until Twilio is fully configured (account, WhatsApp sender, and both
              approved Content templates). Turning this on before that setup is complete will cause sends to fail silently (the Edge
              Function checks this same switch again at send time and will not send while it is off).
            </div>
          )}
          <div className="rounded-md border border-line bg-sand/40 p-3 text-sm text-navy/70">
            <p className="mb-1 font-medium text-navy">Wording is fixed by the approved WhatsApp template</p>
            <p>
              The message the patient actually receives is whichever Meta-approved template is configured in Twilio (one for the 1-hour
              reminder, one for the 24-hour reminder). It cannot be changed from this screen — to change the wording, a new template must
              be submitted and approved in Twilio/Meta first, then the template ID updated in the server configuration.
            </p>
          </div>
        </div>

        <div className="mt-2 border-t border-line pt-3">
          <h2 className="mb-2 font-semibold text-navy">Pharmacy discount ceiling</h2>
          <label className="flex flex-col gap-1 text-sm text-navy">
            Maximum discount percent pharmacy can apply
            <input
              type="number"
              min="0"
              max="100"
              step="0.5"
              value={form.maxDiscountPercent}
              onChange={(e) => setForm({ ...form, maxDiscountPercent: Number(e.target.value) })}
              className="w-32 rounded-md border border-line px-3 py-2 text-sm"
            />
          </label>
          <p className="mt-1 text-xs text-navy/50">Enforced both in the dispense screen and at the database level — pharmacy cannot exceed this even by editing the request directly.</p>
        </div>

        <div className="mt-2 border-t border-line pt-3">
          <h2 className="mb-2 font-semibold text-navy">Walk-in bill default print format</h2>
          <div className="flex gap-4 text-sm text-navy">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="walkinBillDefaultPrintFormat"
                checked={form.walkinBillDefaultPrintFormat === "thermal"}
                onChange={() => setForm({ ...form, walkinBillDefaultPrintFormat: "thermal" })}
              />
              Thermal (80mm)
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="walkinBillDefaultPrintFormat"
                checked={form.walkinBillDefaultPrintFormat === "a4"}
                onChange={() => setForm({ ...form, walkinBillDefaultPrintFormat: "a4" })}
              />
              A4
            </label>
          </div>
          <p className="mt-1 text-xs text-navy/50">
            Pharmacy&apos;s primary &quot;Save &amp; Print&quot; button on the walk-in bill form uses this format. The other format stays
            available as a secondary button, and both remain available for reprint afterward.
          </p>
        </div>

        <div className="mt-2 border-t border-line pt-3">
          <h2 className="mb-2 font-semibold text-navy">A4 print letterhead</h2>
          <label className="flex items-center gap-2 text-sm text-navy">
            <input
              type="checkbox"
              checked={form.printLetterheadOnA4}
              onChange={(e) => setForm({ ...form, printLetterheadOnA4: e.target.checked })}
            />
            Print letterhead (header/footer) on A4
          </label>
          <p className="mt-1 text-xs text-navy/50">
            Adds the clinic logo, doctors, and footer to the A4 prescription, reception receipt, and walk-in bill printouts. Off
            prints only the body (no header/footer chrome). Thermal (80mm) printouts never show a letterhead either way.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <PortalButton type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save settings"}
          </PortalButton>
          {saved && <span className="text-sm text-green-700">Saved.</span>}
        </div>
      </form>
    </div>
  );
}
