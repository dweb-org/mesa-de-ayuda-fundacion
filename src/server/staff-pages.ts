import "server-only";
// Access check for staff pages, where they load data (SEC-NEXT-005: the proxy
// is not the check). Returns the caller's session; reads through it go
// through RLS, which also limits them to staff.
import type { SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { staffUserId } from "./staff";
import { getSupabaseSession } from "./supabase-server";

export async function requireStaffSession(): Promise<SupabaseClient> {
  const session = await getSupabaseSession();
  if (!(await staffUserId(session))) redirect("/login");
  return session;
}
