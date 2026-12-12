import { describe, expect, it } from "vitest";
import { isToday, karachiDayBounds } from "@/lib/datetime";

describe("datetime (Asia/Karachi day boundaries)", () => {
  it("computes Karachi midnight correctly", () => {
    // 2026-03-05T20:00:00Z is 2026-03-06T01:00:00 PKT -> still March 6 in Karachi
    const d = new Date("2026-03-05T20:00:00Z");
    const { startUtc, endUtc } = karachiDayBounds(d);
    expect(startUtc.toISOString()).toBe("2026-03-05T19:00:00.000Z"); // 2026-03-06T00:00 PKT
    expect(endUtc.toISOString()).toBe("2026-03-06T19:00:00.000Z");
  });

  it("handles the midnight edge case just before and after Karachi midnight", () => {
    const justBefore = new Date("2026-03-05T18:59:59Z"); // 2026-03-05T23:59:59 PKT
    const justAfter = new Date("2026-03-05T19:00:00Z"); // 2026-03-06T00:00:00 PKT
    expect(karachiDayBounds(justBefore).startUtc.toISOString()).toBe("2026-03-04T19:00:00.000Z");
    expect(karachiDayBounds(justAfter).startUtc.toISOString()).toBe("2026-03-05T19:00:00.000Z");
  });

  it("isToday matches within the same Karachi day only", () => {
    const now = new Date("2026-03-05T20:00:00Z"); // 2026-03-06 PKT
    const sameDayEarlier = new Date("2026-03-05T19:30:00Z"); // just after Karachi midnight
    const previousDay = new Date("2026-03-05T18:00:00Z"); // still March 5 PKT
    expect(isToday(sameDayEarlier, now)).toBe(true);
    expect(isToday(previousDay, now)).toBe(false);
  });
});
