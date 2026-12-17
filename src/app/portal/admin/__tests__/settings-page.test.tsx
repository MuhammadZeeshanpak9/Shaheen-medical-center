// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import AdminSettingsPage from "@/app/portal/admin/settings/page";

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

describe("AdminSettingsPage (Addendum 22, item 1 — a background settings poll must never clobber unsaved edits)", () => {
  it("a 10s poll tick with unchanged settings does not reset a typed-but-unsaved clinic name", async () => {
    await signIn("admin", "admin123");

    // Fake timers must be installed BEFORE mount — see ChargesEditor.test.tsx
    // for why installing them after mount lets the component's poll interval
    // register against the real timer system and race the test's synthetic
    // advance under full-suite timing.
    // Do not use { shouldAdvanceTime: true } — it ticks the fake clock via a
    // real background timer, which can fire the 10s poll outside any act(),
    // reintroducing the same nondeterminism under slow full-suite load that
    // installing fake timers before mount was meant to eliminate. Flush the
    // initial mount-triggered fetch manually instead.
    vi.useFakeTimers();
    render(<AdminSettingsPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const nameInput = screen.getByLabelText(/Clinic name/i);
    expect(nameInput).toHaveValue("Shaheen Medical Center");
    fireEvent.change(nameInput, { target: { value: "Totally New Clinic Name" } });
    expect(nameInput).toHaveValue("Totally New Clinic Name");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(screen.getByLabelText(/Clinic name/i)).toHaveValue("Totally New Clinic Name");
  });

  it("re-seeds the form from the server's post-save values after a successful save", async () => {
    await signIn("admin", "admin123");
    render(<AdminSettingsPage />);

    const nameInput = await screen.findByLabelText(/Clinic name/i);
    await waitFor(() => expect(nameInput).toHaveValue("Shaheen Medical Center"));
    fireEvent.change(nameInput, { target: { value: "Saved Clinic Name" } });
    fireEvent.click(screen.getByRole("button", { name: /Save settings/i }));

    await screen.findByText(/^Saved\.$/i);
    expect(screen.getByLabelText(/Clinic name/i)).toHaveValue("Saved Clinic Name");

    const serverSettings = await mockAdapter.getSettings();
    expect(serverSettings.ok).toBe(true);
    if (serverSettings.ok) expect(serverSettings.data.clinicName).toBe("Saved Clinic Name");
  });
});
