// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import { data } from "@/lib/data";
import ConsultationForm from "@/components/portal/doctor/ConsultationForm";
import type { Visit } from "@/lib/data/contract";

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
  vi.useRealTimers();
});

async function makeInConsultationVisit(phone: string): Promise<Visit> {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Consultation Form Test Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  await signIn("doctor1", "doctor123");
  const startRes = await mockAdapter.startConsultation(visitId);
  if (!startRes.ok) throw new Error(`startConsultation failed: ${startRes.message}`);
  return startRes.data;
}

describe("ConsultationForm (Addendum 22, item 1/2 — a lookup-list poll must never clobber the doctor's in-progress selections)", () => {
  it("a 10s poll of symptoms/diagnoses/tests does not reset an already-selected symptom/diagnosis/test", async () => {
    const visit = await makeInConsultationVisit("0311-9500001");

    // Fake timers must be installed BEFORE mount — see ChargesEditor.test.tsx
    // for why installing them after mount lets the component's poll intervals
    // register against the real timer system and race the test's synthetic
    // advance under full-suite timing (this form has FOUR separate polled
    // queries, making that race even more likely to flake than most). Do NOT
    // use { shouldAdvanceTime: true } — it ticks the fake clock via a real
    // background timer, which can fire a poll outside any act() and
    // reintroduces the same nondeterminism. Drive every wait with a manual
    // act()-wrapped advance instead of findBy*/waitFor's internal real-timer
    // polling.
    vi.useFakeTimers();
    render(<ConsultationForm visit={visit} onFinished={() => {}} onReopened={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    fireEvent.change(screen.getByPlaceholderText(/Add symptoms…/i), { target: { value: "Fever" } });
    fireEvent.click(screen.getByRole("button", { name: /^Fever$/i }));
    expect(screen.getByText("Fever")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Add diagnoses…/i), { target: { value: "Viral fever" } });
    fireEvent.click(screen.getByRole("button", { name: /^Viral fever$/i }));
    expect(screen.getByText("Viral fever")).toBeInTheDocument();

    // Advance past the hook's 10s poll interval for symptoms/diagnoses/tests
    // — before Addendum 22's fix, this effect re-ran on every poll tick and
    // wiped selectedSymptoms/selectedDiagnoses/selectedTests back to the
    // visit prop's ORIGINAL (empty) values.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(screen.getByText("Fever")).toBeInTheDocument();
    expect(screen.getByText("Viral fever")).toBeInTheDocument();
  });

  it("vitals typed via blur survive a lookup-list poll (uncontrolled input, unaffected either way)", async () => {
    const visit = await makeInConsultationVisit("0311-9500002");

    vi.useFakeTimers();
    render(<ConsultationForm visit={visit} onFinished={() => {}} onReopened={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByPlaceholderText(/Add symptoms…/i)).toBeInTheDocument();

    const tempInput = screen.getAllByText("Temp (°C)")[0].nextElementSibling as HTMLInputElement;
    fireEvent.change(tempInput, { target: { value: "38.5" } });
    fireEvent.blur(tempInput);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(screen.getByDisplayValue("38.5")).toBeInTheDocument();
  });
});

describe("ConsultationForm (Addendum 18, item 6 — loading gate)", () => {
  it("does not render any editable field until symptoms/diagnoses/tests have ALL loaded, even if some arrive before others", async () => {
    const visit = await makeInConsultationVisit("0311-9500003");

    // Delay ONLY getDiagnoses so symptoms/tests resolve first — reproduces
    // the exact window the bug lived in: before Addendum 18's fix, the
    // Symptoms TypeaheadMultiSelect rendered (and was editable) as soon as
    // `symptoms` alone had loaded, even though the seed effect (which waits
    // for ALL three) hadn't run yet — a click in that window would later be
    // silently discarded once diagnoses/tests finally arrived and the seed
    // effect ran unconditionally.
    const realGetDiagnoses = data.getDiagnoses.bind(data);
    let resolveDiagnoses!: (value: Awaited<ReturnType<typeof data.getDiagnoses>>) => void;
    const diagnosesSpy = vi.spyOn(data, "getDiagnoses").mockReturnValue(
      new Promise((resolve) => {
        resolveDiagnoses = resolve;
      }),
    );

    vi.useFakeTimers();
    render(<ConsultationForm visit={visit} onFinished={() => {}} onReopened={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // symptoms/tests have resolved, diagnoses has not — the whole editable
    // block must still be gated, not just the Diagnoses field.
    expect(screen.getByText(/Loading/i)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add symptoms…/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add diagnoses…/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add tests…/i)).not.toBeInTheDocument();

    const realDiagnoses = await realGetDiagnoses();
    await act(async () => {
      resolveDiagnoses(realDiagnoses);
      await vi.advanceTimersByTimeAsync(0);
    });

    // Now that all three have loaded and the seed effect has run, the form
    // is editable and shows the visit's saved (empty) values.
    expect(screen.queryByText(/Loading/i)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Add symptoms…/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Add diagnoses…/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Add tests…/i)).toBeInTheDocument();

    diagnosesSpy.mockRestore();
  });
});

describe("ConsultationForm (Addendum 23, Amendment H1 — doctor-queue-selected visit must never render an empty form, or autosave blanks over a real saved consultation)", () => {
  it("shows previously saved symptoms/vitals/medicines from a visit sourced via getDoctorQueue (the same source DoctorPage feeds this form from), with no blank autosave", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({ fullName: "Doctor Queue H1 Patient", phone: "0311-9500099", doctorId: "u-doctor1", consultationFee: 500 });
    if (!visitRes.ok) throw new Error("expected ok");
    const visitId = visitRes.data.visit.id;

    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitId);
    // Simulate a partially-completed consultation with real saved vitals —
    // the same thing a doctor leaving and re-opening an in_consultation visit
    // from the queue would see.
    await mockAdapter.autosaveVisitDraft(visitId, { vitals: { temperatureC: 101, pulseBpm: 88 } });

    const autosaveSpy = vi.spyOn(mockAdapter, "autosaveVisitDraft");

    // Exactly DoctorPage's data source for an in_consultation visit:
    // getDoctorQueue()'s list item, fed straight into ConsultationForm via
    // handleSelectVisit, never a separate getVisit(visitId) lookup.
    const queueRes = await mockAdapter.getDoctorQueue("u-doctor1");
    if (!queueRes.ok) throw new Error("expected ok");
    const queueVisit = queueRes.data.find((v) => v.id === visitId);
    expect(queueVisit).toBeDefined();
    expect(queueVisit!.vitals?.temperatureC).toBe(101); // the queue item itself must still carry the saved vitals

    vi.useFakeTimers();
    render(<ConsultationForm visit={queueVisit!} onFinished={() => {}} onReopened={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const temperatureInput = screen.getByDisplayValue("101") as HTMLInputElement;
    expect(temperatureInput).toBeInTheDocument();

    // No autosave fired just from mounting/seeding with the real data — a
    // blank-seed bug would otherwise autosave {} over the real saved vitals.
    expect(autosaveSpy).not.toHaveBeenCalled();
    autosaveSpy.mockRestore();
  });
});
