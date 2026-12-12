import { DATA_MODE } from "@/lib/data";

export default function DemoModeBanner() {
  if (DATA_MODE !== "mock") return null;
  return (
    <div className="bg-amber-400 px-4 py-1.5 text-center text-xs font-semibold text-amber-950">
      DEMO MODE — not real patient data
    </div>
  );
}
