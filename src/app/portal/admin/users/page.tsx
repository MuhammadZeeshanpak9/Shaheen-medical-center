"use client";

import { useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { Role } from "@/lib/data/contract";
import PortalButton from "@/components/portal/PortalButton";

const roles: Role[] = ["admin", "receptionist", "doctor", "pharmacy"];

export default function AdminUsersPage() {
  const { data: result, loading, refetch } = useContractQuery(() => data.getUsers({ pageSize: 100 }), undefined);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreate(formData: FormData) {
    setError(null);
    const res = await data.createUser({
      username: String(formData.get("username")),
      fullName: String(formData.get("fullName")),
      role: String(formData.get("role")) as Role,
      designation: String(formData.get("designation") || "") || undefined,
      password: String(formData.get("password")),
    });
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setShowCreate(false);
    refetch();
  }

  async function handleDeactivate(userId: string) {
    await data.deactivateUser(userId);
    refetch();
  }

  async function handleReactivate(userId: string) {
    await data.reactivateUser(userId);
    refetch();
  }

  async function handleResetPassword(userId: string) {
    const newPassword = prompt("New password:");
    if (!newPassword) return;
    await data.resetUserPassword(userId, newPassword);
    refetch();
  }

  async function handleChangeRole(userId: string, role: Role) {
    await data.changeUserRole(userId, role);
    refetch();
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="font-display text-xl font-semibold text-navy">Users</h1>
        <PortalButton onClick={() => setShowCreate((v) => !v)}>{showCreate ? "Cancel" : "Add user"}</PortalButton>
      </div>

      {showCreate && (
        <form
          action={handleCreate}
          className="mb-6 grid grid-cols-2 gap-3 rounded-md border border-line bg-white p-4"
        >
          <input name="username" placeholder="Username" required className="rounded-md border border-line px-3 py-2 text-sm" />
          <input name="fullName" placeholder="Full name" required className="rounded-md border border-line px-3 py-2 text-sm" />
          <select name="role" className="rounded-md border border-line px-3 py-2 text-sm">
            {roles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <input name="designation" placeholder="Designation (optional)" className="rounded-md border border-line px-3 py-2 text-sm" />
          <input name="password" placeholder="Password" type="password" required className="col-span-2 rounded-md border border-line px-3 py-2 text-sm" />
          {error && <p className="col-span-2 text-sm text-red-600">{error}</p>}
          <PortalButton type="submit" className="col-span-2">
            Create
          </PortalButton>
        </form>
      )}

      {loading && <p className="text-navy/60">Loading…</p>}

      {result && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-2">Username</th>
              <th className="py-2">Full name</th>
              <th className="py-2">Role</th>
              <th className="py-2">Status</th>
              <th className="py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((u) => (
              <tr key={u.id} className="border-b border-line/60">
                <td className="py-2">{u.username}</td>
                <td className="py-2">{u.fullName}</td>
                <td className="py-2">
                  <select value={u.role} onChange={(e) => handleChangeRole(u.id, e.target.value as Role)} className="rounded border border-line px-2 py-1 text-xs">
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-2">{u.isActive ? "Active" : "Deactivated"}</td>
                <td className="flex gap-2 py-2">
                  <button onClick={() => handleResetPassword(u.id)} className="text-blue underline">
                    Reset password
                  </button>
                  {u.isActive ? (
                    <button onClick={() => handleDeactivate(u.id)} className="text-red-600 underline">
                      Deactivate
                    </button>
                  ) : (
                    <button onClick={() => handleReactivate(u.id)} className="text-green-700 underline">
                      Reactivate
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
