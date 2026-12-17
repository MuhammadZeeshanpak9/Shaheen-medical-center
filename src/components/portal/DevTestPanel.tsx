"use client";

import { useState } from "react";
import { DATA_MODE } from "@/lib/data";
import { getDevControls, setDevControls, randomLatency } from "@/lib/data/mock/dev-controls";
import PortalButton from "./PortalButton";
import type { UserProfile } from "@/lib/data/contract";

export default function DevTestPanel({ currentUser }: { currentUser: UserProfile | null }) {
  const [open, setOpen] = useState(false);
  const [latencyOn, setLatencyOn] = useState(false);
  const [offline, setOffline] = useState(false);
  const [failingSave, setFailingSave] = useState(false);

  if (DATA_MODE !== "mock") return null;

  // Addendum 18, item 2 (amendment B): dynamically imported, only from
  // inside this already-DATA_MODE-gated branch and only on click — a static
  // top-level `import { resetDemoData } from "@/lib/data/mock/adapter"`
  // pulled the whole mock adapter module (and its demo-fixtures.ts
  // dependency, carrying the literal demo password strings) into every
  // build's client bundle regardless of DATA_MODE, confirmed by a real
  // build+grep. A dynamic import here lets the bundler split it into its
  // own chunk that a supabase-mode build never actually loads/ships to a
  // real user, since this whole branch already returned null above.
  async function handleResetDemoData() {
    if (!confirm("Reset all demo data?")) return;
    const { resetDemoData } = await import("@/lib/data/mock/adapter");
    resetDemoData();
    location.reload();
  }

  function toggleLatency(on: boolean) {
    setLatencyOn(on);
    setDevControls({ latencyMs: on ? randomLatency() : 0 });
  }
  function toggleOffline(on: boolean) {
    setOffline(on);
    setDevControls({ simulateOffline: on });
  }
  function toggleFailingSave(on: boolean) {
    setFailingSave(on);
    setDevControls({ simulateFailingSave: on });
  }

  return (
    <div className="fixed bottom-3 right-3 z-50 text-xs">
      {open ? (
        <div className="w-64 rounded-md border border-line bg-white p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-navy">Dev test panel</span>
            <button onClick={() => setOpen(false)} className="text-navy/50">
              ✕
            </button>
          </div>
          <label className="mb-1 flex items-center gap-2">
            <input type="checkbox" checked={latencyOn} onChange={(e) => toggleLatency(e.target.checked)} />
            Simulate latency (200-400ms)
          </label>
          <label className="mb-1 flex items-center gap-2">
            <input type="checkbox" checked={offline} onChange={(e) => toggleOffline(e.target.checked)} />
            Simulate offline
          </label>
          <label className="mb-2 flex items-center gap-2">
            <input type="checkbox" checked={failingSave} onChange={(e) => toggleFailingSave(e.target.checked)} />
            Simulate failing save
          </label>
          {currentUser?.role === "admin" && (
            <PortalButton
              variant="secondary"
              className="w-full"
              onClick={handleResetDemoData}
            >
              Reset demo data
            </PortalButton>
          )}
        </div>
      ) : (
        <button
          onClick={() => setOpen(true)}
          className="rounded-full bg-navy px-3 py-2 text-white shadow-lg"
        >
          Dev
        </button>
      )}
    </div>
  );
}
