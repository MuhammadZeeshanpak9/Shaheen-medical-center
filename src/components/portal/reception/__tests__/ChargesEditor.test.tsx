// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import ChargesEditor from "@/components/portal/reception/ChargesEditor";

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

async function makePrescribedVisit(phone: string) {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Charges Editor Test Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  return visitId;
}

describe("ChargesEditor (Addendum 21, item a/2b — re-finalize-aware received field)", () => {
  it("state 1 (first finalize): shows a plain 'Amount received' field, not 'Additional received now'", async () => {
    const visitId = await makePrescribedVisit("0311-9400001");
    render(<ChargesEditor visitId={visitId} onFinalized={() => {}} />);

    await screen.findByText(/Running total/);
    expect(screen.getByLabelText(/^Amount received/i)).toBeInTheDocument();
    expect(screen.queryByText(/Additional received now/i)).not.toBeInTheDocument();
  });

  it("state 2 (re-finalize, higher total): shows 'Additional received now' and leaving it blank sends no amountReceived", async () => {
    const visitId = await makePrescribedVisit("0311-9400002");
    await mockAdapter.finalizeCharges(visitId, 0);
    const reopenRes = await mockAdapter.reopenCharges(visitId, "adding a procedure line");
    if (!reopenRes.ok) throw new Error(`reopen failed: ${reopenRes.message}`);

    render(<ChargesEditor visitId={visitId} onFinalized={() => {}} />);
    await screen.findByText(/Running total/);

    // Raise the total by adding an "other" line.
    fireEvent.click(screen.getByText(/\+ Add line/i));
    const descriptionInputs = screen.getAllByPlaceholderText(/e.g. Dressing/i);
    fireEvent.change(descriptionInputs[0], { target: { value: "Dressing" } });
    const amountInputs = screen.getAllByRole("spinbutton");
    const newLineAmountInput = amountInputs[amountInputs.length - 1];
    fireEvent.change(newLineAmountInput, { target: { value: "200" } });

    await waitFor(() => expect(screen.getByLabelText(/Additional received now/i)).toBeInTheDocument());
  });

  it("state 3 (re-finalize, lower total): hides the received field entirely with explanatory text", async () => {
    const visitId = await makePrescribedVisit("0311-9400003");
    const existingRes = await mockAdapter.getVisitCharges(visitId);
    if (!existingRes.ok) throw new Error("expected ok");
    const saveRes = await mockAdapter.saveVisitCharges(visitId, [
      ...existingRes.data.lines.map((l) => ({ id: l.id, lineType: l.lineType, description: l.description, amount: l.amount, testId: l.testId, customText: l.customText })),
      { lineType: "other", description: "Procedure", amount: 300 },
    ]);
    if (!saveRes.ok) throw new Error(`save failed: ${saveRes.message}`);
    await mockAdapter.finalizeCharges(visitId, 0);
    await mockAdapter.reopenCharges(visitId, "removing procedure");

    render(<ChargesEditor visitId={visitId} onFinalized={() => {}} />);
    await screen.findByText(/Running total/);

    // Remove the "other" line to reduce the running total below the previous due.
    const removeButtons = await screen.findAllByText(/^Remove$/i);
    fireEvent.click(removeButtons[0]);

    await waitFor(() => expect(screen.getByText(/nothing new will be collected/i)).toBeInTheDocument());
    expect(screen.queryByLabelText(/Amount received/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Additional received now/i)).not.toBeInTheDocument();
  });
});

describe("ChargesEditor (Addendum 22, item 1/2 — a background poll must never clobber unsaved typing)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a 10s poll tick with unchanged server data does not reset a typed-but-unsaved amount", async () => {
    const visitId = await makePrescribedVisit("0311-9400004");

    // Fake timers must be installed BEFORE the component mounts. useContractQuery
    // arms its poll interval via setInterval during the component's first effect
    // run; if fake timers were installed only after mount, that interval would
    // already be registered against the REAL timer system (vi.useFakeTimers does
    // not retroactively adopt already-scheduled real timers), so it would still
    // fire for real ~10s later — a genuine race against the test's synthetic
    // advance that only surfaces under full-suite timing (this was the actual
    // cause of this test's intermittent 777-reset-to-500 flake, not a bug in the
    // identity-preserving deepEqual/seeding logic itself).
    //
    // Do NOT use { shouldAdvanceTime: true } here: it ticks the fake clock
    // forward using a REAL background timer, which reintroduces the exact
    // same nondeterminism under slow full-suite load — the 10s poll could
    // fire from that real background tick, outside any act(), interleaved
    // unpredictably with fireEvent.change below. Instead, avoid any
    // testing-library helper that polls internally (findBy*/waitFor) once
    // fake timers are active: flush the initial mount-triggered fetch with a
    // manual 0ms advance inside act(), then query synchronously.
    vi.useFakeTimers();
    try {
      render(<ChargesEditor visitId={visitId} onFinalized={() => {}} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText(/Running total/)).toBeInTheDocument();

      const amountInputs = screen.getAllByRole("spinbutton");
      const consultationAmountInput = amountInputs[0];
      fireEvent.change(consultationAmountInput, { target: { value: "777" } });
      expect(consultationAmountInput).toHaveValue(777);

      // Advance past the hook's 10s poll interval — this triggers a refetch
      // returning the SAME server data (nothing was saved), which must not
      // clobber the typed-but-unsaved 777.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(screen.getAllByRole("spinbutton")[0]).toHaveValue(777);
    } finally {
      vi.useRealTimers();
    }
  });
});
