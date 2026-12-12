/** Dev-only test panel controls — mock mode only, never compiled into a non-demo build. */

interface DevControlsState {
  latencyMs: number;
  simulateOffline: boolean;
  simulateFailingSave: boolean;
}

const controls: DevControlsState = {
  latencyMs: 0,
  simulateOffline: false,
  simulateFailingSave: false,
};

export function getDevControls(): DevControlsState {
  return controls;
}

export function setDevControls(partial: Partial<DevControlsState>): void {
  Object.assign(controls, partial);
}

export function randomLatency(): number {
  return 200 + Math.random() * 200; // 200-400ms
}

export async function applyDevLatencyAndFaults(mutating: boolean): Promise<{ offline: boolean; failed: boolean }> {
  const delay = controls.latencyMs > 0 ? controls.latencyMs : 0;
  if (delay > 0) await new Promise((r) => setTimeout(r, delay));
  if (controls.simulateOffline) return { offline: true, failed: false };
  if (mutating && controls.simulateFailingSave) return { offline: false, failed: true };
  return { offline: false, failed: false };
}
