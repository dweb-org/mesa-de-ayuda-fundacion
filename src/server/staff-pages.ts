import "server-only";
// Access checks for staff pages, where they load data (SEC-NEXT-005: the proxy
// is not the check). Each returns the caller's session; reads through it go
// through RLS, which also limits them to staff. The role only decides which
// controls a page shows: every action checks it again on the server (staff.ts).
// A member whose session the session limits refuse (spec §5.5: idle, too old,
// cut off, or no valid cookie) has this browser's session signed out and goes
// to /login?motivo=sesion.
import type { SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { endSession } from "./mfa-limit";
import { staffAccess, type StaffRole } from "./staff";
import { getSupabaseSession } from "./supabase-server";

/** Active staff within the session limits, else a redirect to /login. */
async function pageCaller(): Promise<{ session: SupabaseClient; userId: string; role: StaffRole }> {
  const session = await getSupabaseSession();
  const access = await staffAccess(session);
  if (!access.ok) {
    if (access.expired) {
      // Only this browser's session (scope "local"); other devices keep theirs.
      await endSession(session);
      redirect("/login?motivo=sesion");
    }
    redirect("/login");
  }
  return { session, userId: access.userId, role: access.role };
}

/** Any active staff member at aal2; anyone else goes to /login. */
export async function requireStaffSession(): Promise<{ session: SupabaseClient; role: StaffRole }> {
  const { session, role } = await pageCaller();
  return { session, role };
}

/** An admin only; a lector goes to /inbox and anyone else to /login. */
export async function requireAdminSession(): Promise<{ session: SupabaseClient; userId: string }> {
  const { session, userId, role } = await pageCaller();
  if (role !== "admin") redirect("/inbox");
  return { session, userId };
}
