// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import AdminReceivablesPage from "@/app/portal/admin/receivables/page";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
});

async function seedPendingWalkinBill() {
  await signIn("pharmacy", "pharmacy123");
  const res = await mockAdapter.createWalkinBill({
    customerName: "Receivables Page Customer",
    customerPhone: "0311-9300001",
    discountPercent: 0,
    idempotencyKey: crypto.randomUUID(),
    lines: [{ kind: "service", serviceId: null, lineName: "Custom service", unitPrice: 100, quantity: 1 }],
    amountReceived: 30,
  });
  if (!res.ok) throw new Error(`setup failed: ${res.message}`);
}

describe("AdminReceivablesPage (Addendum 21, item h)", () => {
  it("lists a pending balance and lets admin write it off with a reason of at least 5 characters", async () => {
    await seedPendingWalkinBill();
    await signIn("admin", "admin123");
    render(<AdminReceivablesPage />);

    await screen.findByText(/Receivables Page Customer|923119300001/);
    fireEvent.click(screen.getByRole("button", { name: /Manage/i }));

    const writeOffButton = await screen.findByRole("button", { name: /^Write off$/i });
    fireEvent.click(writeOffButton);
    await screen.findByText(/at least 5 characters/i);

    const reasonInputs = screen.getAllByPlaceholderText(/Reason/i);
    fireEvent.change(reasonInputs[0], { target: { value: "ok" } });
    fireEvent.click(writeOffButton);
    await screen.findByText(/at least 5 characters/i);

    fireEvent.change(reasonInputs[0], { target: { value: "customer waived" } });
    fireEvent.click(writeOffButton);

    await waitFor(() => expect(screen.queryByText(/Receivables Page Customer|923119300001/)).not.toBeInTheDocument());
  });

  it("pharmacy cannot read the receivables list at all", async () => {
    await seedPendingWalkinBill();
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.listReceivables();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("FORBIDDEN");
  });
});
