// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import { data } from "@/lib/data";
import AdminListsPage from "@/app/portal/admin/lists/page";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

function makeCsvFile(content: string, name = "pack-sizes.csv") {
  return new File([content], name, { type: "text/csv" });
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
});

describe("AdminListsPage > Medicines > Update pack sizes (CSV) (Addendum 23, Stage 1.5/D)", () => {
  it("previews a valid CSV (correct_* columns) and applies only the changed rows", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Medicines" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update pack sizes (CSV)" }));

    const csv = [
      "code,name,current_units_per_pack,current_price_per_unit,correct_units_per_pack,correct_price_per_unit",
      "MED001,Panadol 500mg,10,2.5,20,3",
      "MED002,Augmentin 625mg,10,25,,", // blank correct_* => unchanged
    ].join("\n");

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = makeCsvFile(csv);
    Object.defineProperty(input, "files", { value: [file] });
    fireEvent.change(input);

    await screen.findByText(/1 to update, 1 unchanged, 0 rejected/);
    expect(screen.getByText(/MED001 \(Panadol 500mg\): units 10 -> 20, price 2.5 -> 3/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Apply \(1 rows\)/ }));
    await screen.findByText(/Applied: 1 updated, 0 rejected\./);

    const medsRes = await mockAdapter.searchMedicines("Panadol");
    if (!medsRes.ok) throw new Error("expected ok");
    const med = medsRes.data.items[0];
    expect(med.unitsPerPack).toBe(20);
    expect(med.pricePerUnit).toBe(3);
  });

  it("also accepts the bare units_per_pack/price_per_unit alias columns", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Medicines" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update pack sizes (CSV)" }));

    const csv = ["code,units_per_pack,price_per_unit", "MED003,15,6"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv)] });
    fireEvent.change(input);

    await screen.findByText(/1 to update, 0 unchanged, 0 rejected/);
    fireEvent.click(screen.getByRole("button", { name: /Apply \(1 rows\)/ }));
    await screen.findByText(/Applied: 1 updated, 0 rejected\./);

    const medsRes = await mockAdapter.searchMedicines("Brufen");
    if (!medsRes.ok) throw new Error("expected ok");
    expect(medsRes.data.items[0].unitsPerPack).toBe(15);
  });

  it("rejects an unknown code and a bad units_per_pack value, without touching any medicine", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Medicines" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update pack sizes (CSV)" }));

    const csv = [
      "code,correct_units_per_pack,correct_price_per_unit",
      "MED001,0,3", // invalid units_per_pack
      "MED999,10,5", // unknown code
    ].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv)] });
    fireEvent.change(input);

    await screen.findByText(/0 to update, 0 unchanged, 2 rejected/);
    expect(screen.getByText(/integer >= 1/)).toBeInTheDocument();
    expect(screen.getByText(/unknown code/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Apply/ })).toBeDisabled();

    const medsRes = await mockAdapter.searchMedicines("Panadol");
    if (!medsRes.ok) throw new Error("expected ok");
    expect(medsRes.data.items[0].unitsPerPack).toBe(10); // untouched
  });

  it("rejects an in-file duplicate code before any row is applied", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Medicines" }));
    fireEvent.click(await screen.findByRole("button", { name: "Update pack sizes (CSV)" }));

    const csv = ["code,correct_units_per_pack", "MED001,20", "MED001,30"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv)] });
    fireEvent.change(input);

    await screen.findByText(/Duplicate code in file: MED001/);
  });

  it("shows a dismissible warning banner while an active medicine has units_per_pack = 1, and the dismissal persists", async () => {
    await signIn("admin", "admin123");
    const createRes = await mockAdapter.createMedicine({ name: "No Pack Size Set Med", unitsPerPack: 1, pricePerUnit: 5 });
    expect(createRes.ok).toBe(true);

    const { unmount } = render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Medicines" }));
    await screen.findByText(/Some active medicines have no pack size set/);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByText(/Some active medicines have no pack size set/)).not.toBeInTheDocument());

    unmount();
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Medicines" }));
    await screen.findByText(/No Pack Size Set Med/);
    expect(screen.queryByText(/Some active medicines have no pack size set/)).not.toBeInTheDocument();
  });
});

describe("AdminListsPage > Tests > Import tests from CSV (Amendment F)", () => {
  it("shows the empty state when there are no tests yet (the live project's actual starting state, per Amendment F)", async () => {
    await signIn("admin", "admin123");
    // The mock seeds demo tests by default; the live project does not
    // (Amendment F's own confirmed fact) — stub getTests() to reproduce
    // that real starting state rather than relying on the mock's unrelated
    // demo seeding.
    const spy = vi.spyOn(data, "getTests").mockResolvedValue({ ok: true, data: [] });
    try {
      render(<AdminListsPage />);
      fireEvent.click(screen.getByRole("button", { name: "Tests" }));
      await screen.findByText(/No tests yet — add one or import a CSV/i);
      expect(screen.getByText(/^0 active$/)).toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it("previews new inserts and a price-change, then applies them", async () => {
    await signIn("admin", "admin123");
    const addRes = await mockAdapter.addListItem("test", "Existing Test", 200);
    if (!addRes.ok) throw new Error("expected ok");

    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tests" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import tests from CSV" }));

    const csv = ["name,price_per_test,code", "Existing Test,250,", "Brand New Test,100,"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv, "tests.csv")] });
    fireEvent.change(input);

    await screen.findByText(/2 to update, 0 unchanged, 0 rejected/);
    expect(screen.getByText(/Existing Test.*price 200 -> 250/)).toBeInTheDocument();
    expect(screen.getByText(/Brand New Test: new test @ 100/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Apply \(2 rows\)/ }));
    await screen.findByText(/Applied: 2 updated, 0 rejected\./);

    const testsRes = await mockAdapter.getTests();
    if (!testsRes.ok) throw new Error("expected ok");
    expect(testsRes.data.find((t) => t.name === "Existing Test")?.pricePerTest).toBe(250);
    expect(testsRes.data.find((t) => t.name === "Brand New Test")).toBeTruthy();
  });

  it("the active count increases and the new test appears after an import", async () => {
    await signIn("admin", "admin123");
    const before = await mockAdapter.getTests();
    if (!before.ok) throw new Error("expected ok");
    const activeBefore = before.data.filter((t) => t.isActive).length;

    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tests" }));
    await screen.findByText(`${activeBefore} active`);

    fireEvent.click(screen.getByRole("button", { name: "Import tests from CSV" }));
    const csv = ["name", "Fresh Import Test"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv, "tests2.csv")] });
    fireEvent.change(input);
    await screen.findByText(/1 to update, 0 unchanged, 0 rejected/);
    fireEvent.click(screen.getByRole("button", { name: /Apply \(1 rows\)/ }));

    await waitFor(() => expect(screen.getByText(`${activeBefore + 1} active`)).toBeInTheDocument());
    expect(screen.getByText("Fresh Import Test", { exact: false })).toBeInTheDocument();
  });

  it("rejects a row with a missing name without applying anything", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tests" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import tests from CSV" }));

    const csv = ["name,price_per_test", ",100"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv, "tests3.csv")] });
    fireEvent.change(input);

    await screen.findByText(/0 to update, 0 unchanged, 1 rejected/);
    expect(screen.getByText(/missing name/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Apply/ })).toBeDisabled();
  });

  it("rejects an in-file duplicate name (case-insensitive), nothing written", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tests" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import tests from CSV" }));

    const csv = ["name", "Same Test", "same test"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv, "tests4.csv")] });
    fireEvent.change(input);

    await screen.findByText(/Duplicate name in file: same test/i);
  });

  it("rejects an in-file duplicate code, nothing written", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tests" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import tests from CSV" }));

    const csv = ["name,code", "First Test,TESTDUP", "Second Test,TESTDUP"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv, "tests5.csv")] });
    fireEvent.change(input);

    await screen.findByText(/Duplicate code in file: TESTDUP/i);
  });

  it("rejects a price with more than 2 decimals, without applying anything", async () => {
    await signIn("admin", "admin123");
    render(<AdminListsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Tests" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import tests from CSV" }));

    const csv = ["name,price_per_test", "Bad Price Test,100.999"].join("\n");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [makeCsvFile(csv, "tests6.csv")] });
    fireEvent.change(input);

    await screen.findByText(/0 to update, 0 unchanged, 1 rejected/);
    expect(screen.getAllByText(/at most 2 decimals/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Apply/ })).toBeDisabled();
  });
});
