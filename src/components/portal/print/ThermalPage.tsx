"use client";

import { useCallback, useImperativeHandle, useRef, forwardRef } from "react";
import { computeThermalHeightMm, THERMAL_CUTTER_GAP_MM } from "@/lib/print/thermal";

export interface ThermalPageHandle {
  /** Recomputes the @page height from the current content, then calls window.print(). */
  print: () => void;
}

/**
 * Shared 80mm-roll thermal layout (Addendum 24). Replaces each thermal
 * page's own ad-hoc `w-[80mm]`/`w-[72mm]` wrapper and inline `@page` style.
 *
 * `children` is the printed receipt content ONLY — it is the element this
 * component measures via `scrollHeight` to compute the `@page` height.
 * `actions` is a SEPARATE, sibling slot rendered after the measured content
 * (Reprint / Save & Print / format-toggle buttons, all `print:hidden`) so a
 * tall button can never inflate the computed page height (Amendment 1).
 *
 * The injected <style> sets `html, body { height: auto !important; ... }`
 * so the browser's own page layout doesn't fight the computed @page size,
 * and `@page { size: 80mm <H>mm; margin: 0 }` where <H> comes from
 * `computeThermalHeightMm`. The height is recomputed synchronously before
 * `print()` returns (not just once on mount), since content can still be
 * reflowing fonts/images at mount time.
 */
const ThermalPage = forwardRef<ThermalPageHandle, { children: React.ReactNode; actions?: React.ReactNode; widthMm?: number }>(
  function ThermalPage({ children, actions, widthMm = 72 }, ref) {
    const contentRef = useRef<HTMLDivElement>(null);
    const styleRef = useRef<HTMLStyleElement | null>(null);

    const applySize = useCallback(() => {
      const el = contentRef.current;
      if (!el) return;
      const heightMm = computeThermalHeightMm(el.scrollHeight, THERMAL_CUTTER_GAP_MM);
      let styleEl = styleRef.current;
      if (!styleEl) {
        styleEl = document.createElement("style");
        document.head.appendChild(styleEl);
        styleRef.current = styleEl;
      }
      styleEl.textContent = `
        html, body {
          height: auto !important;
          min-height: 0 !important;
          margin: 0 !important;
          background: #fff !important;
        }
        @page {
          margin: 0;
          size: 80mm ${heightMm}mm;
        }
      `;
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        print: () => {
          applySize();
          const doPrint = () => {
            applySize();
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                window.print();
              });
            });
          };
          if (typeof document.fonts?.ready?.then === "function") {
            document.fonts.ready.then(doPrint);
          } else {
            doPrint();
          }
        },
      }),
      [applySize],
    );

    return (
      <>
        <div ref={contentRef} className="mx-auto bg-white p-0 text-black" style={{ width: `${widthMm}mm` }}>
          {children}
        </div>
        {actions}
      </>
    );
  },
);

export default ThermalPage;
