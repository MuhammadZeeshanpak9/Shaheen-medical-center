// @vitest-environment jsdom
import { createRef } from "react";
import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup, render } from "@testing-library/react";
import ThermalPage, { type ThermalPageHandle } from "@/components/portal/print/ThermalPage";
import { computeThermalHeightMm, THERMAL_CUTTER_GAP_MM } from "@/lib/print/thermal";

afterEach(() => {
  cleanup();
  document.querySelectorAll("style").forEach((s) => s.remove());
});

describe("ThermalPage — measures only the printable content, never the action buttons (Addendum 24, Amendment 1)", () => {
  it("computes the same @page height whether or not a tall print:hidden button is passed via `actions`", async () => {
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    const refWithoutButton = createRef<ThermalPageHandle>();
    const { container: containerA } = render(
      <ThermalPage ref={refWithoutButton}>
        <div style={{ height: "100px" }}>content</div>
      </ThermalPage>,
    );
    const contentElA = containerA.querySelector("div[style]") as HTMLElement;
    Object.defineProperty(contentElA, "scrollHeight", { value: 100, configurable: true });

    refWithoutButton.current!.print();
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));

    const styleA = document.head.querySelector("style");
    const heightA = styleA?.textContent?.match(/size: 80mm (\d+)mm/)?.[1];
    expect(heightA).toBe(String(computeThermalHeightMm(100, THERMAL_CUTTER_GAP_MM)));

    cleanup();
    document.querySelectorAll("style").forEach((s) => s.remove());

    const refWithButton = createRef<ThermalPageHandle>();
    const { container: containerB } = render(
      <ThermalPage
        ref={refWithButton}
        actions={<button style={{ height: "5000px" }}>a very tall print:hidden button</button>}
      >
        <div style={{ height: "100px" }}>content</div>
      </ThermalPage>,
    );
    const contentElB = containerB.querySelector("div[style]") as HTMLElement;
    Object.defineProperty(contentElB, "scrollHeight", { value: 100, configurable: true });

    refWithButton.current!.print();
    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(2));

    const styleB = document.head.querySelector("style");
    const heightB = styleB?.textContent?.match(/size: 80mm (\d+)mm/)?.[1];

    // The tall button must never be inside the measured element, so the
    // computed height must be identical regardless of its presence/height.
    expect(heightB).toBe(heightA);

    printSpy.mockRestore();
  });

  it("renders `actions` outside the measured content wrapper (as a sibling, not nested inside it)", () => {
    const { container } = render(
      <ThermalPage actions={<button>Reprint</button>}>
        <p>receipt line</p>
      </ThermalPage>,
    );
    const measuredWrapper = container.querySelector("div");
    expect(measuredWrapper?.querySelector("button")).toBeNull();
    expect(container.querySelector("button")).not.toBeNull();
  });
});
