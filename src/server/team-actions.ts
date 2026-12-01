"use server";
import "server-only";
// Equipo Server Actions (TASK-022). Each is a public endpoint (SEC-NEXT-001):
// the function it calls (team.ts) checks the request's own session is an
// active admin within the session limits before anything else, and
// staff_team_action() checks the actor again in the database. The page guard
// (requireAdminSession) is not the control.
import { refresh } from "next/cache";
import type { StaffRole } from "./staff";
import { getSupabaseSession } from "./supabase-server";
import * as team from "./team";

export async function inviteMember(input: { name: string; email: string; role: StaffRole }) {
  const result = await team.inviteMember(await getSupabaseSession(), input);
  if (result.ok) refresh();
  return result;
}

export async function resendInvite(userId: string) {
  const result = await team.resendInvite(await getSupabaseSession(), userId);
  if (result.ok) refresh();
  return result;
}

export async function resetFactor(userId: string) {
  const result = await team.resetFactor(await getSupabaseSession(), userId);
  if (result.ok) refresh();
  return result;
}

export async function removeMember(userId: string) {
  const result = await team.removeMember(await getSupabaseSession(), userId);
  if (result.ok) refresh();
  return result;
}

export async function restoreMember(userId: string) {
  const result = await team.restoreMember(await getSupabaseSession(), userId);
  if (result.ok) refresh();
  return result;
}
