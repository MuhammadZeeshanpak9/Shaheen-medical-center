// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import ReceivePaymentAction from "@/components/portal/ReceivePaymentAction";
import type { Result } from "@/lib/data/contract";

afterEach(() => {
  cleanup();
});

describe("ReceivePaymentAction (Addendum 21, item c/e — idempotent receive-payment, double-click-sends-once)", () => {
  it("reuses the same idempotency key on a retry after a failed submit", async () => {
    const seenKeys: string[] = [];
    let callCount = 0;
    const onReceive = vi.fn(async (amount: number, idempotencyKey: string): Promise<Result<{ entryId: string; newBalance: number }>> => {
      seenKeys.push(idempotencyKey);
      callCount += 1;
      if (callCount === 1) return { ok: false, code: "VALIDATION_ERROR", message: "simulated failure" };
      return { ok: true, data: { entryId: "e1", newBalance: 0 } };
    });

    render(<ReceivePaymentAction balance={100} onReceive={onReceive} />);
    fireEvent.click(screen.getByRole("button", { name: /Receive payment/i }));
    await waitFor(() => expect(onReceive).toHaveBeenCalledTimes(1));
    await screen.findByText(/simulated failure/i);

    fireEvent.click(screen.getByRole("button", { name: /Receive payment/i }));
    await waitFor(() => expect(onReceive).toHaveBeenCalledTimes(2));

    expect(seenKeys[0]).toBe(seenKeys[1]);
  });

  it("generates a fresh idempotency key only after a successful submit", async () => {
    const seenKeys: string[] = [];
    const onReceive = vi.fn(async (amount: number, idempotencyKey: string): Promise<Result<{ entryId: string; newBalance: number }>> => {
      seenKeys.push(idempotencyKey);
      return { ok: true, data: { entryId: "e1", newBalance: 0 } };
    });

    render(<ReceivePaymentAction balance={100} onReceive={onReceive} />);
    fireEvent.click(screen.getByRole("button", { name: /Receive payment/i }));
    await waitFor(() => expect(onReceive).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: /Receive payment/i }));
    await waitFor(() => expect(onReceive).toHaveBeenCalledTimes(2));

    expect(seenKeys[0]).not.toBe(seenKeys[1]);
  });

  it("a double-click sends exactly once (synchronous ref guard)", async () => {
    let resolveFirst!: (value: Result<{ entryId: string; newBalance: number }>) => void;
    const onReceive = vi.fn(
      () =>
        new Promise<Result<{ entryId: string; newBalance: number }>>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    render(<ReceivePaymentAction balance={100} onReceive={onReceive} />);
    const button = screen.getByRole("button", { name: /Receive payment/i });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);

    expect(onReceive).toHaveBeenCalledTimes(1);
    resolveFirst({ ok: true, data: { entryId: "e1", newBalance: 0 } });
    await waitFor(() => expect(screen.getByRole("button", { name: /Receive payment/i })).not.toBeDisabled());
  });

  it("rejects an amount greater than the current balance without calling onReceive", async () => {
    const onReceive = vi.fn();
    render(<ReceivePaymentAction balance={50} onReceive={onReceive} />);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "999" } });
    fireEvent.click(screen.getByRole("button", { name: /Receive payment/i }));

    await screen.findByText(/up to the current balance/i);
    expect(onReceive).not.toHaveBeenCalled();
  });
});

describe("ReceivePaymentAction (Addendum 22, item 1 — clamp the amount when the balance prop drops)", () => {
  it("clamps a stale typed amount down when balance drops below it", () => {
    const onReceive = vi.fn();
    const { rerender } = render(<ReceivePaymentAction balance={100} onReceive={onReceive} />);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "90" } });
    expect(screen.getByRole("spinbutton")).toHaveValue(90);

    // Balance drops to 50 (e.g. someone else just received part of this
    // payment elsewhere) — the stale 90 must be clamped down, never left
    // sitting above the real current balance.
    rerender(<ReceivePaymentAction balance={50} onReceive={onReceive} />);
    expect(screen.getByRole("spinbutton")).toHaveValue(50);
  });

  it("leaves a still-valid typed amount untouched when balance changes but stays above it", () => {
    const onReceive = vi.fn();
    const { rerender } = render(<ReceivePaymentAction balance={100} onReceive={onReceive} />);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "30" } });

    rerender(<ReceivePaymentAction balance={80} onReceive={onReceive} />);
    expect(screen.getByRole("spinbutton")).toHaveValue(30);
  });
});
