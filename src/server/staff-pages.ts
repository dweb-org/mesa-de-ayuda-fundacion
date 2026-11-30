import "server-only";
// Access checks for staff pages, where they load data (SEC-NEXT-005: the proxy
// is not the check). Each returns the caller's session; reads through it go
// through RLS, which also limits them to staff. The role only decides which
// controls a page shows: every action checks it again on the server (staff.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { staffCaller, type StaffRole } from "./staff";
import { getSupabaseSession } from "./supabase-server";

/** Any active staff member at aal2; anyone else goes to /login. */
export async function requireStaffSession(): Promise<{ session: SupabaseClient; role: StaffRole }> {
  const session = await getSupabaseSession();
  const caller = await staffCaller(session);
  if (!caller) redirect("/login");
  return { session, role: caller.role };
}

/** An admin only; a lector goes to /inbox and anyone else to /login. */
export async function requireAdminSession(): Promise<{ session: SupabaseClient; userId: string }> {
  const session = await getSupabaseSession();
  const caller = await staffCaller(session);
  if (!caller) redirect("/login");
  if (caller.role !== "admin") redirect("/inbox");
  return { session, userId: caller.userId };
}
