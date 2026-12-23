import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@/lib/data/contract";
import { createRlsFakeClient, emptyFixtures, type RecordedAccess, type FixtureProvider } from "./rls-fake-client";

/**
 * Addendum 23, Stage 0b. Runs the REAL supabaseAdapter (not the mock) against
 * a recording fake Supabase client that denies any table/RPC access outside
 * the role allowlist derived from docs/ROLE_ACCESS_MATRIX.md — the gap the
 * mock adapter's hand-coded role checks could never catch, since the
 * contract test suite only ever imports mockAdapter (confirmed: zero
 * references to supabaseAdapter in contract.test.ts).
 *
 * All four originally-documented bugs (getActiveDoctors for receptionist/
 * doctor; getVisit/getPharmacyQueue/dispenseVisit for pharmacy) are now
 * fixed — Stage 1.1 shipped list_doctors(), Stage 1.2/1.3 routed pharmacy's
 * reads through pharmacy_patient_view/pharmacy_visit_view/pharmacy_bill_view.
 * Every case below is a plain `it(...)`; none are `.fails` anymore.
 */

let currentRole: Role = "admin";
let currentUserId = "u-test";
let recorded: RecordedAccess[] = [];
let fixtures: FixtureProvider = emptyFixtures;

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => createRlsFakeClient(currentRole, currentUserId, recorded, fixtures),
}));

beforeEach(() => {
  recorded = [];
  fixtures = emptyFixtures;
});

afterEach(() => {
  vi.resetModules();
});

async function freshAdapter() {
  vi.resetModules();
  const mod = await import("@/lib/data/supabase/adapter");
  return mod.supabaseAdapter;
}

function asRole(role: Role, userId = "u-test") {
  currentRole = role;
  currentUserId = userId;
}

describe("RLS-faithful guard (Addendum 23, Stage 0b)", () => {
  describe("reception", () => {
    it("getTodayVisits only reaches visits + patients, never pharmacy-only tables", async () => {
      asRole("receptionist");
      const adapter = await freshAdapter();
      const res = await adapter.getTodayVisits({ pageSize: 10 });
      expect(res.ok).toBe(true);
    });

    it("getBill reaches bills, not pharmacy_bill_view or the pharmacy-only ledger RPC", async () => {
      asRole("receptionist");
      fixtures = { rowsFor: () => [], rpcResultFor: () => null };
      const adapter = await freshAdapter();
      await adapter.getBill("v-1");
      const rpcCalls = recorded.filter((r) => r.kind === "rpc").map((r) => r.name);
      expect(rpcCalls).not.toContain("get_visit_ledger_summary");
    });

    // Bug #1 fixed (Addendum 23, Stage 1.1): getActiveDoctors now calls the
    // list_doctors() RPC (SECURITY DEFINER, allows admin/receptionist/doctor)
    // instead of querying `profiles` directly, which profiles_select_own_or_admin
    // denied for any row but the receptionist's own.
    it("getActiveDoctors does not reach the base profiles table for a receptionist caller", async () => {
      asRole("receptionist");
      fixtures = { rowsFor: () => [], rpcResultFor: (name) => (name === "list_doctors" ? [] : null) };
      const adapter = await freshAdapter();
      const res = await adapter.getActiveDoctors();
      expect(res.ok).toBe(true);
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(tables).not.toContain("profiles");
      const rpcCalls = recorded.filter((r) => r.kind === "rpc").map((r) => r.name);
      expect(rpcCalls).toContain("list_doctors");
    });
  });

  describe("doctor", () => {
    it("getDoctorQueue reaches only visits/patients tables the doctor's own-row policies permit", async () => {
      asRole("doctor");
      const adapter = await freshAdapter();
      const res = await adapter.getDoctorQueue("u-test");
      expect(res.ok).toBe(true);
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(tables.every((t) => ["visits", "visit_symptoms", "visit_diagnoses", "visit_tests", "visit_medicines", "patients"].includes(t))).toBe(true);
    });

    it("getVisit for a doctor never reaches pharmacy_visit_view", async () => {
      asRole("doctor");
      const adapter = await freshAdapter();
      await adapter.getVisit("v-1");
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(tables).not.toContain("pharmacy_visit_view");
    });

    // Addendum 23, Phase 2, Stage 4: list_doctor_seen_patients — doctor is
    // allowed (matches doctor_visit_stats' role set, narrower than
    // get_patient_history's receptionist-inclusive set).
    it("listDoctorSeenPatients calls the list_doctor_seen_patients RPC for a doctor caller", async () => {
      asRole("doctor");
      fixtures = { rowsFor: () => [], rpcResultFor: (name) => (name === "list_doctor_seen_patients" ? [] : null) };
      const adapter = await freshAdapter();
      const res = await adapter.listDoctorSeenPatients();
      expect(res.ok).toBe(true);
      const rpcCalls = recorded.filter((r) => r.kind === "rpc").map((r) => r.name);
      expect(rpcCalls).toContain("list_doctor_seen_patients");
    });

    // Proves the role boundary: reception must never reach this RPC — it
    // decides which patient ids a doctor may discover, unlike
    // get_patient_history which reception is allowed to call once a patient
    // id is already known from elsewhere.
    it("listDoctorSeenPatients is denied for a receptionist caller", async () => {
      asRole("receptionist");
      const adapter = await freshAdapter();
      await expect(adapter.listDoctorSeenPatients()).rejects.toThrow(/permission denied for rpc "list_doctor_seen_patients"/);
    });
  });

  describe("pharmacy", () => {
    it("getBill for pharmacy reaches pharmacy_bill_view, never the base bills table", async () => {
      asRole("pharmacy");
      const adapter = await freshAdapter();
      await adapter.getBill("v-1");
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(tables).not.toContain("bills");
      expect(tables).toContain("pharmacy_bill_view");
    });

    // Bug #2 fixed (Addendum 23, Stage 1.2): mapVisit now reads the patient
    // via pharmacy_patient_view for a pharmacy caller instead of the base
    // `patients` table. A fixture row is required so getVisit actually
    // proceeds into mapVisit instead of short-circuiting on "visit not found".
    it("getVisit for pharmacy never reaches the base patients table", async () => {
      asRole("pharmacy");
      fixtures = {
        rowsFor: (table) => (table === "pharmacy_visit_view" ? [{ id: "v-1", patient_id: "p-1", status: "prescribed" }] : []),
        rpcResultFor: () => null,
      };
      const adapter = await freshAdapter();
      await adapter.getVisit("v-1");
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(tables).not.toContain("patients");
    });

    // Bug #2 fixed for the queue path too.
    it("getPharmacyQueue never reaches the base patients table", async () => {
      asRole("pharmacy");
      fixtures = {
        rowsFor: (table) => (table === "pharmacy_visit_view" ? [{ id: "v-1", patient_id: "p-1", status: "prescribed" }] : []),
        rpcResultFor: () => null,
      };
      const adapter = await freshAdapter();
      await adapter.getPharmacyQueue();
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(tables).not.toContain("patients");
    });

    // Bug #3 fixed (Addendum 23, Stage 1.3): dispenseVisit's post-RPC reads
    // now go through pharmacy_visit_view/pharmacy_bill_view instead of the
    // base visits/bills tables, and never fail the call for a committed
    // dispense even if these enrichment reads come back empty.
    it("dispenseVisit's post-RPC reads never reach the base visits/bills tables", async () => {
      asRole("pharmacy");
      fixtures = {
        rowsFor: () => [],
        rpcResultFor: (name) => (name === "dispense_visit" ? [{ bill_id: "b-1", bill_number: 1, medicine_total: 0, grand_total: 0 }] : null),
      };
      const adapter = await freshAdapter();
      const res = await adapter.dispenseVisit("v-1", []);
      expect(res.ok).toBe(true);
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(tables).not.toContain("visits");
      expect(tables).not.toContain("bills");
    });

    it("dispenseVisit calls the dispense_visit RPC, not visit_charges directly", async () => {
      asRole("pharmacy");
      fixtures = { rowsFor: () => [], rpcResultFor: (name) => (name === "dispense_visit" ? [{ bill_id: "b-1", bill_number: 1, medicine_total: 0, grand_total: 0 }] : null) };
      const adapter = await freshAdapter();
      await adapter.dispenseVisit("v-1", []).catch(() => {});
      const rpcCalls = recorded.filter((r) => r.kind === "rpc").map((r) => r.name);
      expect(rpcCalls).toContain("dispense_visit");
    });

    // Addendum 27: the brand-new, deliberately narrow read path. Pharmacy has
    // no other way to read a visit's prescribed tests — getPharmacyVisitTests
    // must call pharmacy_visit_tests ONLY, never a direct visit_tests/visits
    // read (which TABLE_ALLOWLIST now correctly denies pharmacy, per the
    // Context correction: migration 0017 dropped pharmacy's only base-table
    // SELECT on visits, and visit_tests was never given its own
    // pharmacy-scoped policy).
    it("getPharmacyVisitTests calls the pharmacy_visit_tests RPC, never a direct visit_tests/visits read", async () => {
      asRole("pharmacy");
      fixtures = { rowsFor: () => [], rpcResultFor: (name) => (name === "pharmacy_visit_tests" ? [{ test_id: "t-1", test_name: "CBC", list_price: 300 }] : null) };
      const adapter = await freshAdapter();
      const res = await adapter.getPharmacyVisitTests("v-1");
      expect(res.ok).toBe(true);
      const rpcCalls = recorded.filter((r) => r.kind === "rpc").map((r) => r.name);
      const tables = recorded.filter((r) => r.kind === "table").map((r) => r.name);
      expect(rpcCalls).toContain("pharmacy_visit_tests");
      expect(tables).not.toContain("visit_tests");
      expect(tables).not.toContain("visits");
    });

    // The trap the RPC-only rule exists to guard against: a pharmacy caller
    // attempting a direct visit_tests/visits base-table read is denied by
    // this fake (mirroring real RLS, which would silently return ZERO rows,
    // not throw — see migration 0037's own Context note for why that silent-
    // empty failure mode is worse than an explicit FORBIDDEN).
    it("a pharmacy caller's direct visit_tests/visits read is denied (the trap pharmacy_visit_tests exists to avoid)", async () => {
      asRole("pharmacy");
      const { createRlsFakeClient } = await import("./rls-fake-client");
      const client = createRlsFakeClient("pharmacy", "u-test", recorded, emptyFixtures);
      expect(() => client.from("visit_tests")).toThrow(/permission denied/);
    });
  });

  describe("admin", () => {
    it("getAuditLog reaches audit_log, permitted for admin", async () => {
      asRole("admin");
      const adapter = await freshAdapter();
      const res = await adapter.getAuditLog({}, { pageSize: 10 });
      expect(res.ok).toBe(true);
    });

    it("listReceivables calls the admin-only RPC", async () => {
      asRole("admin");
      fixtures = { rowsFor: () => [], rpcResultFor: () => [] };
      const adapter = await freshAdapter();
      const res = await adapter.listReceivables();
      expect(res.ok).toBe(true);
    });

    it("listDoctorSeenPatients calls the list_doctor_seen_patients RPC for an admin caller", async () => {
      asRole("admin");
      fixtures = { rowsFor: () => [], rpcResultFor: (name) => (name === "list_doctor_seen_patients" ? [] : null) };
      const adapter = await freshAdapter();
      const res = await adapter.listDoctorSeenPatients();
      expect(res.ok).toBe(true);
    });

    // Addendum 23, Phase 2, Stage 6: list_audit_log_readable is admin-only,
    // same boundary as audit_log/getAuditLog above.
    it("listAuditLogReadable calls the list_audit_log_readable RPC for an admin caller", async () => {
      asRole("admin");
      fixtures = { rowsFor: () => [], rpcResultFor: (name) => (name === "list_audit_log_readable" ? [] : null) };
      const adapter = await freshAdapter();
      const res = await adapter.listAuditLogReadable();
      expect(res.ok).toBe(true);
    });
  });

  describe("listAuditLogReadable is denied for non-admin callers", () => {
    it.each(["receptionist", "doctor", "pharmacy"] as const)("%s is denied", async (role) => {
      asRole(role);
      const adapter = await freshAdapter();
      await expect(adapter.listAuditLogReadable()).rejects.toThrow(/permission denied for rpc "list_audit_log_readable"/);
    });
  });
});
