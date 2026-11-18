"use server";
import "server-only";
// Login and logout. Email and password only (no sign-up, no social login, no
// second factor: ADR-014 §11). A user outside `staff` is signed out again and
// gets the same message as a wrong password.
import { redirect } from "next/navigation";
import { z } from "zod";
import { staffUserId } from "./staff";
import { getSupabaseSession } from "./supabase-server";

export type LoginState = { error: string | null; email: string };

const LOGIN_ERROR = "Correo o contraseña incorrectos.";
const Credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(1024) });

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const raw = { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") };
  const input = Credentials.safeParse(raw);
  if (!input.success) return { error: LOGIN_ERROR, email: raw.email.slice(0, 254) };
  const session = await getSupabaseSession();
  const { error } = await session.auth.signInWithPassword(input.data);
  if (error || !(await staffUserId(session))) {
    if (!error) await session.auth.signOut();
    return { error: LOGIN_ERROR, email: input.data.email };
  }
  redirect("/inbox");
}

export async function signOut(): Promise<void> {
  const session = await getSupabaseSession();
  await session.auth.signOut();
  redirect("/login");
}
