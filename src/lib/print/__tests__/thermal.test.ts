import { describe, expect, it } from "vitest";
import { computeThermalHeightMm, THERMAL_CUTTER_GAP_MM } from "@/lib/print/thermal";

describe("computeThermalHeightMm", () => {
  it("returns just the gap when content height is 0", () => {
    expect(computeThermalHeightMm(0, 8)).toBe(8);
  });

  it("converts a representative content height and adds the gap", () => {
    // 400px / (96/25.4) = 105.8333...mm -> ceil 106, + 8 = 114
    expect(computeThermalHeightMm(400, 8)).toBe(114);
  });

  it("ceils a px value that does not land on a whole-mm boundary", () => {
    // 96px = exactly 25.4mm (a whole-mm boundary) -> ceil is a no-op
    expect(computeThermalHeightMm(96, 0)).toBe(26); // 25.4 -> ceil 26
    // 1px above that boundary must still round up to the next mm
    expect(computeThermalHeightMm(97, 0)).toBe(26);
  });

  it("defaults the gap to THERMAL_CUTTER_GAP_MM when omitted", () => {
    expect(computeThermalHeightMm(0)).toBe(THERMAL_CUTTER_GAP_MM);
  });
});
