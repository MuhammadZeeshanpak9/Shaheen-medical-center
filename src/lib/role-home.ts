import type { UserProfile } from "@/lib/data/contract";

/** Each role's portal landing page — shared by TopBar's logo link and SessionGuard's "reload to the correct home" action. */
export const roleHome: Record<UserProfile["role"], string> = {
  admin: "/portal/admin",
  receptionist: "/portal/reception",
  doctor: "/portal/doctor",
  pharmacy: "/portal/pharmacy",
};
