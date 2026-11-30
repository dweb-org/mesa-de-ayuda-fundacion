"use server";
import "server-only";
// Staff Server Actions. Each is a public endpoint (SEC-NEXT-001): the core
// function it calls (staff.ts) checks the caller with staffCaller() through
// the request's own session (active staff at aal2, via staff_role()), then
// the role the action needs (spec §5.2), and validates the input before any
// service-role write.
import { refresh } from "next/cache";
import type { TicketStatus } from "@/lib/ticket-labels";
import * as staff from "./staff";
import { getSupabaseSession } from "./supabase-server";

export async function staffReply(number: string, body: string, internal: boolean, newStatus?: TicketStatus) {
  const result = await staff.staffReply(await getSupabaseSession(), number, body, internal, newStatus);
  if (result.ok) refresh();
  return result;
}

export async function setStatus(number: string, status: TicketStatus) {
  const result = await staff.setStatus(await getSupabaseSession(), number, status);
  if (result.ok) refresh();
  return result;
}

export async function reissueLink(number: string) {
  const result = await staff.reissueLink(await getSupabaseSession(), number);
  if (result.ok) refresh();
  return result;
}

export async function deleteTicket(number: string) {
  return staff.deleteTicket(await getSupabaseSession(), number);
}

/** 60-second signed view URLs of the ticket's images; read-only, so no refresh(). */
export async function attachmentUrls(number: string) {
  return staff.attachmentUrls(await getSupabaseSession(), number);
}
