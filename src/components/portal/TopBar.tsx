"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import Logo from "@/components/ui/Logo";
import PortalButton from "./PortalButton";
import { data } from "@/lib/data";
import type { UserProfile } from "@/lib/data/contract";

const roleHome: Record<UserProfile["role"], string> = {
  admin: "/portal/admin",
  receptionist: "/portal/reception",
  doctor: "/portal/doctor",
  pharmacy: "/portal/pharmacy",
};

export default function TopBar({ user }: { user: UserProfile }) {
  const router = useRouter();

  async function handleSignOut() {
    await data.signOut();
    router.push("/login");
  }

  return (
    <header className="flex items-center justify-between border-b border-line bg-white px-6 py-3">
      <div className="flex items-center gap-6">
        <Link href={roleHome[user.role]} className="flex items-center gap-2">
          <Logo />
          <span className="font-display text-sm font-semibold text-navy">Shaheen Medical Center — Staff Portal</span>
        </Link>
        {(user.role === "pharmacy" || user.role === "admin") && (
          <Link href="/portal/inventory" className="text-sm font-medium text-navy/70 hover:text-navy">
            Inventory
          </Link>
        )}
      </div>
      <div className="flex items-center gap-4">
        <span className="text-sm text-navy/70">
          {user.fullName} <span className="text-navy/40">({user.role})</span>
        </span>
        <PortalButton variant="secondary" onClick={handleSignOut}>
          Sign out
        </PortalButton>
      </div>
    </header>
  );
}
