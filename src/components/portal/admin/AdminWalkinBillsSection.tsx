"use client";

import WalkinBillsList from "@/components/portal/walkin/WalkinBillsList";

export default function AdminWalkinBillsSection() {
  return <WalkinBillsList canVoid pageSize={100} title="Walk-in bills" />;
}
