"use client";

import { useEffect, useState } from "react";
import { data } from "@/lib/data";
import { useSettings } from "@/lib/data/hooks";
import PortalButton from "@/components/portal/PortalButton";

export default function AdminSettingsPage() {
  const { data: settings, refetch } = useSettings();
  const [form, setForm] = useState({ clinicName: "", clinicAddress: "", clinicPhone: "", defaultConsultationFee: 0, receiptFooter: "" });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    const res = await data.updateSettings(form);
    setSaving(false);
    if (res.ok) {
      setSaved(true);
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
