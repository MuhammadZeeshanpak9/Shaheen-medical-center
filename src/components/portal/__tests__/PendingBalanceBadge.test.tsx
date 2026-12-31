// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import PendingBalanceBadge from "@/components/portal/PendingBalanceBadge";
import type { Result } from "@/lib/data/contract";

afterEach(() => {
  cleanup();
});

describe("PendingBalanceBadge (Addendum 30 — must not fail silently, but must never erase a known balance)", () => {
  it("renders the pending amount for a positive balance", async () => {
    const fetcher = async (): Promise<Result<number>> => ({ ok: true, data: 450 });
    render(<PendingBalanceBadge fetcher={fetcher} />);
    expect(await screen.findByText("Pending Rs 450")).toBeInTheDocument();
  });

  it("renders nothing for a zero balance", async () => {
    const fetcher = async (): Promise<Result<number>> => ({ ok: true, data: 0 });
    render(<PendingBalanceBadge fetcher={fetcher} />);
    await waitFor(() => expect(fetcher).toBeTruthy());
    expect(screen.queryByText(/Pending Rs/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Balance unavailable/i)).not.toBeInTheDocument();
  });

  it("renders 'Balance unavailable' when the fetch fails and no balance has ever loaded", async () => {
    const fetcher = async (): Promise<Result<number>> => ({ ok: false, code: "FORBIDDEN", message: "nope" });
    render(<PendingBalanceBadge fetcher={fetcher} />);
    expect(await screen.findByText("Balance unavailable")).toBeInTheDocument();
  });

  it("keeps showing the last known balance when a LATER poll fails, instead of replacing it with 'Balance unavailable'", async () => {
    let call = 0;
    const fetcher = async (): Promise<Result<number>> => {
      call += 1;
      if (call === 1) return { ok: true, data: 300 };
      return { ok: false, code: "FORBIDDEN", message: "nope" };
    };
    const { rerender } = render(<PendingBalanceBadge fetcher={fetcher} refreshToken={0} />);
    expect(await screen.findByText("Pending Rs 300")).toBeInTheDocument();

    // Force a second fetch (simulating a later failed poll) via a refreshToken bump.
    rerender(<PendingBalanceBadge fetcher={fetcher} refreshToken={1} />);
    await waitFor(() => expect(call).toBe(2));

    expect(screen.getByText("Pending Rs 300")).toBeInTheDocument();
    expect(screen.queryByText("Balance unavailable")).not.toBeInTheDocument();
  });
});
