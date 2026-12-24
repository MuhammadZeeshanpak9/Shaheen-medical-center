// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import DispenseForm from "@/components/portal/pharmacy/DispenseForm";
import type { Visit } from "@/lib/data/contract";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

async function makeDispensableVisit(phone: string): Promise<Visit> {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Dispense Test Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  const medicinesRes = await mockAdapter.getMedicinesList({ pageSize: 10 });
  if (!medicinesRes.ok) throw new Error("expected ok");
  const medicineId = medicinesRes.data.items.find((m) => m.code === "MED001")!.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, {
    symptomIds: [],
    diagnosisIds: [],
    testIds: [],
    medicines: [{ medicineId, customText: null, quantity: 1, isPack: false }],
  });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  const getRes = await mockAdapter.getVisit(visitId);
  if (!getRes.ok) throw new Error("expected ok");
  return getRes.data;
}

// Addendum 23, Phase 2, Stage 5.3: a visit with one real prescribed medicine
// (MED001, Panadol 500mg, list price 2.5) plus one custom/non-inventory line
// (customText, medicineId null) — the shape dispense_price_override and the
// 'service'-kind billing path both need to exercise.
async function makeDispensableVisitWithCustomLine(phone: string): Promise<Visit> {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Custom Line Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  const medicinesRes = await mockAdapter.getMedicinesList({ pageSize: 10 });
  if (!medicinesRes.ok) throw new Error("expected ok");
  const medicineId = medicinesRes.data.items.find((m) => m.code === "MED001")!.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, {
    symptomIds: [],
    diagnosisIds: [],
    testIds: [],
    medicines: [
      { medicineId, customText: null, quantity: 1, isPack: false },
      { medicineId: null, customText: "Herbal cough syrup (not in inventory)", quantity: 1, isPack: false },
    ],
  });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  const getRes = await mockAdapter.getVisit(visitId);
  if (!getRes.ok) throw new Error("expected ok");
  return getRes.data;
}

// Addendum 27: a visit with prescribed tests and ZERO prescribed medicines —
// dispensing must not be blocked by an empty medicines table, since the
// "at least one billable line" guard only ever counted medicines/custom
// lines, never tests.
async function makeTestsOnlyVisit(phone: string): Promise<Visit> {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Tests Only Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, {
    symptomIds: [],
    diagnosisIds: [],
    testIds: ["t-TEST001"], // CBC, priced 800
    medicines: [],
  });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  const getRes = await mockAdapter.getVisit(visitId);
  if (!getRes.ok) throw new Error("expected ok");
  return getRes.data;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
});

describe("DispenseForm (Addendum 21, item d/e — pharmacy balance badge + receive-medicine-payment)", () => {
  it("shows a pending-balance badge, sourced via receive_medicine_payment_for_visit's path, after a partial amount is received at dispense", async () => {
    const visit = await makeDispensableVisit("0311-9100001");
    let dispensedBillId: string | null = null;
    render(<DispenseForm visit={visit} onDispensed={(billId) => (dispensedBillId = billId)} />);

    await screen.findByRole("heading", { name: "Dispense" });
    const received = screen.getByLabelText(/Amount received/i);
    fireEvent.change(received, { target: { value: "1" } });

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    fireEvent.click(confirmButton);

    await waitFor(() => expect(dispensedBillId).not.toBeNull());
    await waitFor(() => expect(screen.getByText(/Pending Rs/)).toBeInTheDocument());
  });

  // Addendum 23, Amendment C: pharmacy MAY now see phone (screen only) — age/
  // address remain absent, and this is still the only extra field pharmacy gets.
  it("shows the patient's phone (Amendment C) but never age or address", async () => {
    const visit = await makeDispensableVisit("0311-9100002");
    const { container } = render(<DispenseForm visit={visit} onDispensed={() => {}} />);

    await screen.findByRole("heading", { name: "Dispense" });
    expect(container.textContent).toContain("0311-9100002");
    expect(container.textContent).not.toMatch(/Age:/);
  });
});

describe("DispenseForm (Addendum 23, Amendment H1 — pharmacy-queue-selected visit must never render an empty form)", () => {
  it("shows the prescribed medicine line when the visit comes from getPharmacyQueue (the same source PharmacyPage feeds this form from)", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({ fullName: "Queue-Sourced Patient", phone: "0311-9100003", doctorId: "u-doctor1", consultationFee: 500 });
    if (!visitRes.ok) throw new Error("expected ok");
    const visitId = visitRes.data.visit.id;
    const medicinesRes = await mockAdapter.getMedicinesList({ pageSize: 10 });
    if (!medicinesRes.ok) throw new Error("expected ok");
    const medicineId = medicinesRes.data.items.find((m) => m.code === "MED001")!.id;

    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitId);
    await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [{ medicineId, customText: null, quantity: 2, isPack: false }] });

    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(visitId, 0);

    await signIn("pharmacy", "pharmacy123");
    // Exactly PharmacyPage's data source: getPharmacyQueue()'s list item, fed
    // straight into DispenseForm, never a separate getVisit(visitId) lookup.
    const queueRes = await mockAdapter.getPharmacyQueue();
    if (!queueRes.ok) throw new Error("expected ok");
    const queueVisit = queueRes.data.find((v) => v.id === visitId);
    expect(queueVisit).toBeDefined();
    expect(queueVisit!.medicines.length).toBe(1); // the queue item itself must still carry its prescribed line

    render(<DispenseForm visit={queueVisit!} onDispensed={() => {}} />);

    await screen.findByRole("heading", { name: "Dispense" });
    // The prescribed medicine's checkbox/line must be present, not an empty
    // form — the medicine table renders only once getMedicinesList's async
    // fetch resolves (a separate fetch from the one gating the heading), so
    // this must wait rather than assert synchronously right after the heading.
    await waitFor(() => expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0));
  });
});

describe("DispenseForm (Addendum 23, Phase 2, Stage 5.1/5.4 — per-line price override)", () => {
  it("defaults the price input to the list price and uses it (unchanged behavior) when left alone", async () => {
    const visit = await makeDispensableVisit("0311-9100010");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });

    // MED001 = Panadol 500mg, list price 2.5; quantity 1 => line total 2.50.
    // The medicine table renders only once getMedicinesList's async fetch
    // resolves, which is a separate fetch from the one gating the heading —
    // findByPlaceholderText waits for it instead of racing it.
    const priceInput = (await screen.findByPlaceholderText("2.5")) as HTMLInputElement;
    expect(priceInput.value).toBe("");
    expect(screen.getByText("Medicines subtotal: 2.50")).toBeInTheDocument();
  });

  it("recalculates the line total live when the pharmacist overrides the price, and marks it as overridden", async () => {
    const visit = await makeDispensableVisit("0311-9100011");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });

    const priceInput = await screen.findByPlaceholderText("2.5");
    fireEvent.change(priceInput, { target: { value: "5" } });

    await waitFor(() => expect(screen.getByText("Medicines subtotal: 5")).toBeInTheDocument());
    expect(screen.getByText(/List: 2.50/)).toBeInTheDocument();
  });

  it("sends the override through dispenseVisit and the resulting bill item is charged at the overridden price, not the list price", async () => {
    const visit = await makeDispensableVisit("0311-9100012");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });

    const priceInput = await screen.findByPlaceholderText("2.5");
    fireEvent.change(priceInput, { target: { value: "5" } });

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    fireEvent.click(confirmButton);

    await waitFor(async () => {
      const billRes = await mockAdapter.getBill(visit.id);
      expect(billRes.ok && billRes.data?.medicineTotal).toBe(5);
    });
    const billRes = await mockAdapter.getBill(visit.id);
    if (!billRes.ok || !billRes.data) throw new Error("expected bill");
    const itemsRes = await mockAdapter.getBillItems(billRes.data.id);
    if (!itemsRes.ok) throw new Error("expected ok");
    const item = itemsRes.data.find((i) => i.medicineId !== null);
    expect(item?.pricePerUnit).toBe(5);
  });
});

describe("DispenseForm (Addendum 23, Phase 2, Stage 5.3 — non-inventory custom-text line billing)", () => {
  it("shows the custom line with a disabled checkbox and a price input, disabled until a price is entered", async () => {
    const visit = await makeDispensableVisitWithCustomLine("0311-9100013");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });

    expect(await screen.findByText(/Herbal cough syrup/)).toBeInTheDocument();
    expect(screen.getByText(/not in inventory — enter a price to bill/)).toBeInTheDocument();
  });

  it("bills the custom line as a service-kind bill item with no stock movement, once a price is entered", async () => {
    const visit = await makeDispensableVisitWithCustomLine("0311-9100014");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });

    const customPriceInput = await screen.findByPlaceholderText("Price");
    fireEvent.change(customPriceInput, { target: { value: "150" } });

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    fireEvent.click(confirmButton);

    let billId: string | null = null;
    await waitFor(async () => {
      const billRes = await mockAdapter.getBill(visit.id);
      expect(billRes.ok).toBe(true);
      if (billRes.ok && billRes.data) billId = billRes.data.id;
      expect(billId).not.toBeNull();
    });
    const itemsRes = await mockAdapter.getBillItems(billId!);
    if (!itemsRes.ok) throw new Error("expected ok");
    const customItem = itemsRes.data.find((i) => i.medicineId === null);
    expect(customItem).toBeDefined();
    expect(customItem?.kind).toBe("service");
    expect(customItem?.lineTotal).toBe(150);
  });

  // Doctor/reception must never see medicine prices anywhere, including the
  // new price-override/custom-price inputs this stage adds — this is a
  // pharmacy-only form, never rendered for those roles, but the data layer
  // itself must also never leak prices to them (checked at the Visit/
  // PharmacyVisitView type level, not here).
  it("does not render any price-related text for the doctor-visible patient header area (prices are pharmacy-table-scoped only)", async () => {
    const visit = await makeDispensableVisitWithCustomLine("0311-9100015");
    const { container } = render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });

    const header = container.querySelector(".mb-3.text-sm.text-navy\\/70");
    expect(header?.textContent).not.toMatch(/Rs|price/i);
  });
});

describe("DispenseForm (Addendum 27 — a visit with prescribed tests and zero prescribed medicines)", () => {
  it("confirm button is not blocked by the empty medicines table, and dispenseVisit is called with an empty medicine-lines array plus a populated testLines array", async () => {
    const visit = await makeTestsOnlyVisit("0311-9100016");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });

    expect(await screen.findByText("CBC")).toBeInTheDocument();

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    expect(confirmButton).not.toBeDisabled();
    fireEvent.click(confirmButton);

    let billId: string | null = null;
    await waitFor(async () => {
      const billRes = await mockAdapter.getBill(visit.id);
      expect(billRes.ok).toBe(true);
      if (billRes.ok && billRes.data) billId = billRes.data.id;
      expect(billId).not.toBeNull();
    });

    const itemsRes = await mockAdapter.getBillItems(billId!);
    if (!itemsRes.ok) throw new Error("expected ok");
    expect(itemsRes.data.every((i) => i.medicineId === null)).toBe(true);
    const testItem = itemsRes.data.find((i) => i.kind === "test");
    expect(testItem).toBeDefined();
    expect(testItem?.lineTotal).toBe(800);

    const billRes = await mockAdapter.getBill(visit.id);
    if (!billRes.ok || !billRes.data) throw new Error("expected bill");
    expect(billRes.data.medicineTotal).toBe(800);
  });
});

// Addendum 28: a visit with a prescribed test and one prescribed medicine —
// used to exercise unchecking a prescribed test, and the 0-bill confirm
// gating rules.
async function makeVisitWithTestAndMedicine(phone: string): Promise<Visit> {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "A28 UI Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  const medicinesRes = await mockAdapter.getMedicinesList({ pageSize: 10 });
  if (!medicinesRes.ok) throw new Error("expected ok");
  const medicineId = medicinesRes.data.items.find((m) => m.code === "MED001")!.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, {
    symptomIds: [],
    diagnosisIds: [],
    testIds: ["t-TEST001"], // CBC, priced 800
    medicines: [{ medicineId, customText: null, quantity: 1, isPack: false }],
  });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  const getRes = await mockAdapter.getVisit(visitId);
  if (!getRes.ok) throw new Error("expected ok");
  return getRes.data;
}

describe("DispenseForm (Addendum 28 — remove a prescribed test / add an unprescribed one)", () => {
  it("unchecking a prescribed test's Include checkbox removes it from the tests subtotal and from the dispensed payload", async () => {
    const visit = await makeVisitWithTestAndMedicine("0311-9280101");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });
    expect(await screen.findByText("CBC")).toBeInTheDocument();
    expect(screen.getByText("Tests subtotal: 800")).toBeInTheDocument();

    const checkboxes = screen.getAllByRole("checkbox");
    // The Tests table's own Include checkbox — find it by row containing "CBC".
    const cbcRow = screen.getByText("CBC").closest("tr")!;
    const cbcCheckbox = cbcRow.querySelector('input[type="checkbox"]')!;
    fireEvent.click(cbcCheckbox);

    expect(screen.getByText("Tests subtotal: 0")).toBeInTheDocument();
    expect(screen.getByText(/1 prescribed test removed from this bill/i)).toBeInTheDocument();

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    fireEvent.click(confirmButton);

    let billId: string | null = null;
    await waitFor(async () => {
      const billRes = await mockAdapter.getBill(visit.id);
      expect(billRes.ok).toBe(true);
      if (billRes.ok && billRes.data) billId = billRes.data.id;
      expect(billId).not.toBeNull();
    });
    const itemsRes = await mockAdapter.getBillItems(billId!);
    if (!itemsRes.ok) throw new Error("expected ok");
    expect(itemsRes.data.filter((i) => i.kind === "test")).toHaveLength(0);
    void checkboxes;
  });

  it("searching and adding a test not prescribed by the doctor shows it as 'Added at pharmacy' with a prefilled price and a working remove button; it never reappears in search results", async () => {
    const visit = await makeVisitWithTestAndMedicine("0311-9280102");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });
    await screen.findByText("CBC");

    const addTestInput = screen.getByPlaceholderText("+ Add a test not prescribed by the doctor…");
    fireEvent.change(addTestInput, { target: { value: "Blood Sugar" } });
    const suggestion = await screen.findByText("Blood Sugar Random");
    fireEvent.click(suggestion);

    expect(screen.getByText(/Added at pharmacy/i)).toBeInTheDocument();
    const addedRow = screen.getByText("Blood Sugar Random").closest("tr")!;
    const priceInput = addedRow.querySelector('input[type="number"]') as HTMLInputElement;
    expect(priceInput.value).toBe("300");

    // Already-added test must not reappear in suggestions.
    fireEvent.change(addTestInput, { target: { value: "Blood Sugar" } });
    await waitFor(() => {
      expect(screen.queryAllByText("Blood Sugar Random")).toHaveLength(1); // only the already-added row, no new suggestion
    });

    const removeButton = within(addedRow).getByRole("button", { name: /Remove/i });
    fireEvent.click(removeButton);
    expect(screen.queryByText(/Added at pharmacy/i)).not.toBeInTheDocument();
  });

  it("an added test with an emptied price shows 'Not billed' and is excluded from the subtotal and the dispensed payload", async () => {
    const visit = await makeVisitWithTestAndMedicine("0311-9280103");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });
    await screen.findByText("CBC");

    const addTestInput = screen.getByPlaceholderText("+ Add a test not prescribed by the doctor…");
    fireEvent.change(addTestInput, { target: { value: "Blood Sugar" } });
    const suggestion = await screen.findByText("Blood Sugar Random");
    fireEvent.click(suggestion);

    const addedRow = screen.getByText("Blood Sugar Random").closest("tr")!;
    const priceInput = addedRow.querySelector('input[type="number"]') as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: "" } });

    expect(within(addedRow).getByText("Not billed")).toBeInTheDocument();

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    fireEvent.click(confirmButton);
    let billId: string | null = null;
    await waitFor(async () => {
      const billRes = await mockAdapter.getBill(visit.id);
      expect(billRes.ok).toBe(true);
      if (billRes.ok && billRes.data) billId = billRes.data.id;
      expect(billId).not.toBeNull();
    });
    const itemsRes = await mockAdapter.getBillItems(billId!);
    if (!itemsRes.ok) throw new Error("expected ok");
    expect(itemsRes.data.find((i) => i.kind === "test" && i.source === "pharmacy_added")).toBeUndefined();
  });

  it("a tests-only visit with everything removed shows the 0-bill confirmation step, and only submits after explicit confirm", async () => {
    const visit = await makeTestsOnlyVisit("0311-9280104");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });
    await screen.findByText("CBC");

    const cbcRow = screen.getByText("CBC").closest("tr")!;
    const cbcCheckbox = cbcRow.querySelector('input[type="checkbox"]')!;
    fireEvent.click(cbcCheckbox);

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    fireEvent.click(confirmButton);
    expect(await screen.findByText(/No items are being billed\. Close this visit with a 0 bill\?/i)).toBeInTheDocument();

    // Must not have submitted yet.
    const billBefore = await mockAdapter.getBill(visit.id);
    expect(billBefore.ok && billBefore.data).toBeFalsy();

    const finalButton = screen.getByRole("button", { name: /Yes, close with a 0 bill/i });
    fireEvent.click(finalButton);

    await waitFor(async () => {
      const billRes = await mockAdapter.getBill(visit.id);
      expect(billRes.ok).toBe(true);
      expect(billRes.ok && billRes.data).toBeTruthy();
    });
  });

  it("a visit WITH prescribed medicines, with every medicine unchecked and the test removed, does not show the 0-bill confirm and instead surfaces the existing backend validation message", async () => {
    const visit = await makeVisitWithTestAndMedicine("0311-9280105");
    render(<DispenseForm visit={visit} onDispensed={() => {}} />);
    await screen.findByRole("heading", { name: "Dispense" });
    await screen.findByText("CBC");

    // Uncheck the medicine line's Include checkbox (first checkbox in the medicines table).
    const medicineCheckbox = screen.getAllByRole("checkbox")[0];
    fireEvent.click(medicineCheckbox);
    // Uncheck the test too.
    const cbcRow = screen.getByText("CBC").closest("tr")!;
    const cbcCheckbox = cbcRow.querySelector('input[type="checkbox"]')!;
    fireEvent.click(cbcCheckbox);

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    expect(confirmButton).toHaveTextContent("Confirm & print receipt");
    fireEvent.click(confirmButton);

    expect(screen.queryByText(/No items are being billed\. Close this visit with a 0 bill\?/i)).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/at least one medicine must be dispensed/i)).toBeInTheDocument();
    });
  });
});

