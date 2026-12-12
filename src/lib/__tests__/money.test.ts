import { describe, expect, it } from "vitest";
import { lineTotal, packToBaseUnits, roundMoney, sumTotals } from "@/lib/money";

describe("money", () => {
  it("converts pack quantity to base units", () => {
    expect(packToBaseUnits(2, 10, true)).toBe(20);
    expect(packToBaseUnits(5, 10, false)).toBe(5);
  });

  it("computes line totals", () => {
    expect(lineTotal(20, 1.5)).toBe(30);
  });

  it("sums totals without floating point drift", () => {
    expect(sumTotals([0.1, 0.2])).toBe(0.3);
  });

  it("rounds money to 2 decimals", () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(10)).toBe(10);
  });
});
