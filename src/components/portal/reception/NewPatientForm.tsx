"use client";

import { useState } from "react";
import { data } from "@/lib/data";
import { useActiveDoctors, useSettings } from "@/lib/data/hooks";
import PortalButton from "@/components/portal/PortalButton";
import type { Patient, Visit } from "@/lib/data/contract";

export default function NewPatientForm({ onRegistered }: { onRegistered: (result: { patient: Patient; visit: Visit }) => void }) {
  const { data: doctors } = useActiveDoctors();
  const { data: settings } = useSettings();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formKey, setFormKey] = useState(0);

  async function handleSubmit(formData: FormData) {
    setSubmitting(true);
    setError(null);
    const age = formData.get("age") ? Number(formData.get("age")) : undefined;
    const res = await data.registerPatientAndVisit({
      fullName: String(formData.get("fullName")),
      phone: String(formData.get("phone")),
      age,
      gender: (String(formData.get("gender") || "") || undefined) as "male" | "female" | "other" | undefined,
      address: String(formData.get("address") || "") || undefined,
      doctorId: String(formData.get("doctorId")),
      consultationFee: Number(formData.get("consultationFee") || 0),
    });
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    onRegistered(res.data);
    setFormKey((k) => k + 1); // clears the form
  }

  const feeIsZeroHint = settings?.defaultConsultationFee === 0;

  return (
    <form key={formKey} action={handleSubmit} className="grid grid-cols-2 gap-3 rounded-md border border-line bg-white p-4">
      <input name="fullName" placeholder="Full name" required className="rounded-md border border-line px-3 py-2 text-sm" />
      <input name="phone" placeholder="Phone (03XX-XXXXXXX or 0XX-XXXXXXX)" required className="rounded-md border border-line px-3 py-2 text-sm" />
      <input name="age" type="number" min="0" max="120" placeholder="Age (optional)" className="rounded-md border border-line px-3 py-2 text-sm" />
      <select name="gender" className="rounded-md border border-line px-3 py-2 text-sm">
        <option value="">Gender (optional)</option>
        <option value="male">Male</option>
        <option value="female">Female</option>
        <option value="other">Other</option>
      </select>
      <input name="address" placeholder="Address (optional)" className="col-span-2 rounded-md border border-line px-3 py-2 text-sm" />
      <select name="doctorId" required className="rounded-md border border-line px-3 py-2 text-sm">
        <option value="">Select doctor…</option>
        {doctors?.map((d) => (
          <option key={d.id} value={d.id}>
            {d.fullName} {d.designation ? `— ${d.designation}` : ""}
          </option>
        ))}
      </select>
      <div className="flex flex-col gap-1">
        <input
          name="consultationFee"
          type="number"
          min="0"
          step="0.01"
          defaultValue={settings?.defaultConsultationFee ?? 0}
          className="rounded-md border border-line px-3 py-2 text-sm"
        />
        {feeIsZeroHint && <p className="text-xs text-amber-700">Set the default fee in Admin &gt; Settings.</p>}
      </div>
      {error && <p className="col-span-2 text-sm text-red-600">{error}</p>}
      <PortalButton type="submit" disabled={submitting} className="col-span-2">
        {submitting ? "Registering…" : "Register patient & create visit"}
      </PortalButton>
    </form>
  );
}
