// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/portal/admin/receivables",
}));

afterEach(() => {
  cleanup();
});

describe("Admin navigation (Addendum 21, item h — Receivables tab reachable from the sidebar)", () => {
  it("the admin layout's tabs array includes a Receivables entry pointing at /portal/admin/receivables", async () => {
    const AdminLayout = (await import("@/app/portal/admin/layout")).default;
    render(
      <AdminLayout>
        <div>content</div>
      </AdminLayout>,
    );
    const link = screen.getByRole("link", { name: /Receivables/i });
    expect(link).toHaveAttribute("href", "/portal/admin/receivables");
  });
});
