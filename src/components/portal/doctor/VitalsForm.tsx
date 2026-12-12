"use client";

const FIELDS: Array<{ key: string; label: string; step?: string }> = [
  { key: "temperatureC", label: "Temp (°C)", step: "0.1" },
  { key: "pulseBpm", label: "Pulse (bpm)" },
  { key: "bloodPressureSystolic", label: "BP Systolic" },
  { key: "bloodPressureDiastolic", label: "BP Diastolic" },
  { key: "weightKg", label: "Weight (kg)", step: "0.1" },
  { key: "heightCm", label: "Height (cm)", step: "0.1" },
  { key: "respiratoryRate", label: "Resp. rate" },
  { key: "oxygenSaturation", label: "SpO2 (%)" },
];

export default function VitalsForm({
  vitals,
  onBlurSave,
}: {
  vitals: Record<string, number>;
  onBlurSave: (next: Record<string, number>) => void;
}) {
  function handleBlur(key: string, raw: string) {
    const value = raw === "" ? undefined : Number(raw);
    const next = { ...vitals };
    if (value === undefined || Number.isNaN(value)) delete next[key];
    else next[key] = value;
    onBlurSave(next);
  }

  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-navy">Vitals</label>
      <div className="grid grid-cols-4 gap-2">
        {FIELDS.map((f) => (
          <div key={f.key} className="flex flex-col gap-0.5">
            <span className="text-xs text-navy/50">{f.label}</span>
            <input
              type="number"
              step={f.step}
              defaultValue={vitals[f.key] ?? ""}
              onBlur={(e) => handleBlur(f.key, e.target.value)}
              className="rounded-md border border-line px-2 py-1.5 text-sm"
            />
          </div>
        ))}
      </div>
    </div>
  );
}
