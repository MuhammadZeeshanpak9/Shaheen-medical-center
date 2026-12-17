// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import WalkinBillForm from "@/components/portal/walkin/WalkinBillForm";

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

async function addAStockLine() {
  const searchInput = screen.getByPlaceholderText(/Search medicines…/i);
  fireEvent.change(searchInput, { target: { value: "Panadol 500mg" } });
  const option = await screen.findByText(/Panadol 500mg/);
  fireEvent.click(option);
}

describe("WalkinBillForm (Addendum 21, item f/g — amount received, phone-required-when-pending, balance badge)", () => {
  it("requires a phone number when the amount received is less than the total", async () => {
    await signIn("pharmacy", "pharmacy123");
    render(<WalkinBillForm onSaved={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText(/Customer name/i), { target: { value: "Walkin Customer" } });
    await addAStockLine();

    const receivedInput = screen.getByLabelText(/Amount received/i);
    fireEvent.change(receivedInput, { target: { value: "1" } });

    fireEvent.click(screen.getByRole("button", { name: /Save & Print \(Thermal\)/i }));

    await waitFor(() => expect(screen.getByText(/phone number is required/i)).toBeInTheDocument());
  });

  it("saves successfully with a partial amount received when a phone is supplied", async () => {
    await signIn("pharmacy", "pharmacy123");
    const onSaved = (bill: { id: string }) => {
      savedBillId = bill.id;
    };
    let savedBillId: string | null = null;
    render(<WalkinBillForm onSaved={onSaved} />);

    fireEvent.change(screen.getByPlaceholderText(/Customer name/i), { target: { value: "Walkin Customer" } });
    fireEvent.change(screen.getByPlaceholderText(/Phone/i), { target: { value: "0311-9200001" } });
    await addAStockLine();

    fireEvent.change(screen.getByLabelText(/Amount received/i), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: /Save & Print \(Thermal\)/i }));

    await waitFor(() => expect(savedBillId).not.toBeNull());
  });

  it("shows a pending-balance badge next to the phone field after debounce, for a phone with an existing balance", async () => {
    await signIn("pharmacy", "pharmacy123");
    const firstBillRes = await mockAdapter.createWalkinBill({
      customerName: "Existing Balance Customer",
      customerPhone: "0311-9200002",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Custom service", unitPrice: 100, quantity: 1 }],
      amountReceived: 40,
    });
    if (!firstBillRes.ok) throw new Error(`setup failed: ${firstBillRes.message}`);

    render(<WalkinBillForm onSaved={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/Phone/i), { target: { value: "0311-9200002" } });

    await waitFor(() => expect(screen.getByText(/Pending Rs 60/)).toBeInTheDocument(), { timeout: 2000 });
  });

  it("typing in the customer name field is unaffected by the phone badge's background refresh (remount-safety, amendment 6)", async () => {
    await signIn("pharmacy", "pharmacy123");
    render(<WalkinBillForm onSaved={() => {}} />);

    const nameInput = screen.getByPlaceholderText(/Customer name/i) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "Keep Me Typed" } });
    fireEvent.change(screen.getByPlaceholderText(/Phone/i), { target: { value: "0311-9200003" } });

    await new Promise((r) => setTimeout(r, 600));
    expect(nameInput.value).toBe("Keep Me Typed");
  });
});
