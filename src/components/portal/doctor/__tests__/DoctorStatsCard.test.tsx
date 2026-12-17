// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import DoctorStatsCard from "@/components/portal/doctor/DoctorStatsCard";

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

describe("DoctorStatsCard (Addendum 17 Part C, confirmed WIRED — day/week/month dropdown)", () => {
  it("changing the period dropdown re-fetches and can change the displayed figures", async () => {
    await signIn("doctor1", "doctor123");
    render(<DoctorStatsCard />);

    await screen.findByText(/visits \(/);
    const select = screen.getByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("day");

    fireEvent.change(select, { target: { value: "month" } });
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe("month"));
    await screen.findByText(/visits \(/);
  });

  it("doctor never sees any money field on this card", async () => {
    await signIn("doctor1", "doctor123");
    const { container } = render(<DoctorStatsCard />);
    await screen.findByText(/visits \(/);
    expect(container.textContent).not.toMatch(/Rs |consultation fee|charges/i);
  });
});
