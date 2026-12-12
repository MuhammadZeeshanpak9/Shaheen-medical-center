import { describe, expect, it } from "vitest";
import { canCancel, canReopen, isTerminal, isValidTransition } from "@/lib/visit-status";

describe("visit-status transitions", () => {
  it("allows the happy path", () => {
    expect(isValidTransition("waiting", "in_consultation")).toBe(true);
    expect(isValidTransition("in_consultation", "prescribed")).toBe(true);
    expect(isValidTransition("prescribed", "dispensed")).toBe(true);
  });

  it("allows cancellation from waiting/in_consultation/prescribed only", () => {
    expect(isValidTransition("waiting", "cancelled")).toBe(true);
    expect(isValidTransition("in_consultation", "cancelled")).toBe(true);
    expect(isValidTransition("prescribed", "cancelled")).toBe(true);
    expect(isValidTransition("dispensed", "cancelled")).toBe(false);
  });

  it("allows reopen only from prescribed back to in_consultation", () => {
    expect(isValidTransition("prescribed", "in_consultation")).toBe(true);
    expect(isValidTransition("dispensed", "in_consultation")).toBe(false);
    expect(isValidTransition("waiting", "in_consultation")).toBe(true);
  });

  it("rejects illegal jumps", () => {
    expect(isValidTransition("waiting", "dispensed")).toBe(false);
    expect(isValidTransition("waiting", "prescribed")).toBe(false);
  });

  it("rejects no-op transitions", () => {
    expect(isValidTransition("waiting", "waiting")).toBe(false);
  });

  it("terminal statuses have no outgoing transitions", () => {
    expect(isTerminal("dispensed")).toBe(true);
    expect(isTerminal("cancelled")).toBe(true);
    expect(isValidTransition("dispensed", "waiting")).toBe(false);
    expect(isValidTransition("cancelled", "waiting")).toBe(false);
  });

  it("canCancel / canReopen helpers match the matrix", () => {
    expect(canCancel("waiting")).toBe(true);
    expect(canCancel("dispensed")).toBe(false);
    expect(canReopen("prescribed")).toBe(true);
    expect(canReopen("waiting")).toBe(false);
  });
});
