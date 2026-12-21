// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import VisitStatusBadge, { elapsedColorClass, formatElapsed } from "../VisitStatusBadge";

afterEach(cleanup);

const NOW = new Date("2026-01-15T12:00:00.000Z");
function minutesAgo(m: number): string {
  return new Date(NOW.getTime() - m * 60_000).toISOString();
}
function daysAgo(d: number, extraHours = 0): string {
  return new Date(NOW.getTime() - (d * 24 * 60 + extraHours * 60) * 60_000).toISOString();
}

describe("formatElapsed (Addendum 23, Stage 3.2)", () => {
  it('formats under an hour as "N min"', () => {
    expect(formatElapsed(minutesAgo(12), NOW)).toBe("12 min");
  });
  it('formats over an hour with minutes as "H h M min"', () => {
    expect(formatElapsed(minutesAgo(65), NOW)).toBe("1 h 5 min");
  });
  it('formats an exact hour as "H h"', () => {
    expect(formatElapsed(minutesAgo(60), NOW)).toBe("1 h");
  });
  it('formats under a day as "H h" with no minutes rollover', () => {
    expect(formatElapsed(daysAgo(0, 23), NOW)).toBe("23 h");
  });
  it('formats a day-plus as "1 day H h"', () => {
    expect(formatElapsed(daysAgo(1, 3), NOW)).toBe("1 day 3 h");
  });
  it('formats multiple whole days with no hour remainder as "N days"', () => {
    expect(formatElapsed(daysAgo(2), NOW)).toBe("2 days");
  });
});

describe("elapsedColorClass thresholds", () => {
  it("green under 30 minutes", () => {
    expect(elapsedColorClass(minutesAgo(29), NOW)).toBe("text-green-700");
  });
  it("amber at 30 minutes", () => {
    expect(elapsedColorClass(minutesAgo(30), NOW)).toBe("text-amber-700");
  });
  it("amber at 59 minutes", () => {
    expect(elapsedColorClass(minutesAgo(59), NOW)).toBe("text-amber-700");
  });
  it("red at 60 minutes and above", () => {
    expect(elapsedColorClass(minutesAgo(60), NOW)).toBe("text-red-600");
  });
});

describe("<VisitStatusBadge />", () => {
  it("renders the status chip and elapsed time for an open visit", () => {
    render(<VisitStatusBadge status="waiting" elapsedFromIso={minutesAgo(10)} createdAtIso={minutesAgo(10)} now={NOW} />);
    expect(screen.getByText("Waiting")).toBeInTheDocument();
    expect(screen.getByText("10 min")).toBeInTheDocument();
  });

  it("shows the dark-red Previous day tag for a visit created before today (Karachi)", () => {
    render(<VisitStatusBadge status="prescribed" elapsedFromIso={minutesAgo(10)} createdAtIso={daysAgo(1)} now={NOW} />);
    expect(screen.getByText("Previous day")).toBeInTheDocument();
  });

  it("does not show Previous day for a visit created earlier today", () => {
    render(<VisitStatusBadge status="waiting" elapsedFromIso={minutesAgo(10)} createdAtIso={minutesAgo(10)} now={NOW} />);
    expect(screen.queryByText("Previous day")).not.toBeInTheDocument();
  });

  it("omits elapsed time for a terminal (dispensed) visit", () => {
    render(<VisitStatusBadge status="dispensed" elapsedFromIso={minutesAgo(500)} createdAtIso={minutesAgo(500)} now={NOW} />);
    expect(screen.getByText("Dispensed")).toBeInTheDocument();
    expect(screen.queryByText(/min|h |day/)).not.toBeInTheDocument();
  });

  it("shows the Stuck badge for a prescribed+finalized+undispensed visit over a day old", () => {
    render(
      <VisitStatusBadge
        status="prescribed"
        elapsedFromIso={daysAgo(2)}
        createdAtIso={daysAgo(2)}
        chargesFinalizedAt={daysAgo(2)}
        dispensedAt={null}
        now={NOW}
      />,
    );
    expect(screen.getByText("Stuck")).toBeInTheDocument();
  });

  it("does not show Stuck for a freshly-finalized prescribed visit", () => {
    render(
      <VisitStatusBadge
        status="prescribed"
        elapsedFromIso={minutesAgo(10)}
        createdAtIso={minutesAgo(10)}
        chargesFinalizedAt={minutesAgo(10)}
        dispensedAt={null}
        now={NOW}
      />,
    );
    expect(screen.queryByText("Stuck")).not.toBeInTheDocument();
  });
});
