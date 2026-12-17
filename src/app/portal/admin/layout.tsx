"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const tabs = [
  { href: "/portal/admin/users", label: "Users" },
  { href: "/portal/admin/lists", label: "Lists" },
  { href: "/portal/admin/walkin-services", label: "Walk-in services" },
  { href: "/portal/admin/settings", label: "Settings" },
  { href: "/portal/admin/visits", label: "Visits" },
  { href: "/portal/admin/sales", label: "Sales report" },
  { href: "/portal/admin/doctor-stats", label: "Doctor stats" },
  { href: "/portal/admin/receivables", label: "Receivables" },
  { href: "/portal/admin/audit", label: "Audit" },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div>
      <nav className="mb-6 flex justify-center gap-1 border-b border-line">
        {tabs.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            className={`px-4 py-2 text-sm font-medium ${pathname === t.href ? "border-b-2 border-blue text-navy" : "text-navy/50 hover:text-navy"}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
