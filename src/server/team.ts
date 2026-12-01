import "server-only";
// The Equipo screen (spec §5.3, TASK-022; APR-007, APR-008). Every function
// takes the caller's own Supabase session and checks it is an active admin
// within the session limits (staffCaller) before any service-role call: the
// page guard does not protect these (SEC-NEXT-001). The database part of each
// action (guards, cutoff, setup window, one staff_audit row) is one
// transaction in staff_team_action(), which also re-checks the actor and holds
// a lock on the active admin rows, so the last admin can never be removed,
// not even by two admins removing each other at once. Auth-side steps run
// around it in the order the rulings set: a factor reset and a removal cut
// sessions off (sessions_valid_after, database clock) before any factor is
// deleted or any notice is sent; a new link is made before the database step
// and mailed only after it succeeded. A failure after the database step is
// reported to the admin (mailed / factorsRemoved false), never hidden.
// Logs carry no names, emails or ids.
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { z } from "zod";
import { AccountLinkError, sendAccountLink } from "./account-links";
import { mailSendBudgetMs } from "./env";
import { sendMail } from "./mail";
import { withinBudget } from "./mail-budget";
import { factorResetNoticeEmail } from "./mail-templates";
import { type ActionError, type ActionResult, staffCaller, type StaffRole } from "./staff";
import { getSupabaseAdmin } from "./supabase-admin";

export type TeamMember = {
  userId: string;
  name: string;
  email: string;
  role: StaffRole;
  state: "invited" | "active" | "removed";
  hasFactor: boolean;
  lastSignInAt: string | null;
};

type TeamAction = "invite" | "resend" | "reset_factor" | "remove" | "restore";

const WINDOW_MS = 72 * 3600 * 1000;
const forbidden = { ok: false, error: "forbidden" } as const;
const invalid = { ok: false, error: "invalid" } as const;
const failed = { ok: false, error: "failed" } as const;

const UserId = z.uuid();
const InviteInput = z.object({
  name: z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1).max(80)),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email().max(254)),
  role: z.enum(["admin", "lector"]),
});

/** The admin's user id, or null for anyone else (a lector included). */
async function adminId(session: SupabaseClient): Promise<string | null> {
  const caller = await staffCaller(session);
  return caller?.role === "admin" ? caller.userId : null;
}

/** staff_team_action(): "ok" or a refusal code, mapped to an ActionError; failed on an error. */
async function teamAction(
  actor: string,
  target: string,
  action: TeamAction,
  invite?: { role: StaffRole; name: string },
): Promise<"ok" | ActionError> {
  const { data, error } = await getSupabaseAdmin().rpc("staff_team_action", {
    p_actor: actor,
    p_target: target,
    p_action: action,
    p_role: invite?.role ?? null,
    p_display_name: invite?.name ?? null,
  });
  if (error) {
    console.error(`team: ${action} failed [${error.code}]`);
    return "failed";
  }
  switch (data) {
    case "ok":
    case "exists":
    case "last_admin":
    case "self":
    case "forbidden":
    case "invalid":
    case "not_found":
      return data;
    default:
      return "failed";
  }
}

/** A verified factor created inside the 72-hour window ending at `until` (as is_staff() counts it). */
function counts(factor: { status: string; created_at: string }, until: string | null): boolean {
  const end = until === null ? NaN : Date.parse(until);
  if (!Number.isFinite(end)) return false;
  const created = Date.parse(factor.created_at);
  return factor.status === "verified" && created <= end && created >= end - WINDOW_MS;
}

/** True when an Auth user with this email exists (any state). Pages through the users; throws on an error. */
async function authUserExists(email: string): Promise<boolean> {
  const admin = getSupabaseAdmin();
  const wanted = email.toLowerCase();
  const perPage = 1000;
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error("staff lookup failed: users");
    if (data.users.some((u) => u.email?.toLowerCase() === wanted)) return true;
    if (data.users.length < perPage) return false;
  }
}

async function authUser(userId: string): Promise<User | null> {
  const { data, error } = await getSupabaseAdmin().auth.admin.getUserById(userId);
  return error || !data.user ? null : data.user;
}

/**
 * Every staff member for the Equipo table, removed members included, sorted
 * by name; null when the caller is not an active admin. State: removed when
 * removed_at is set, active with a verified factor that counts, else invited.
 * Throws when a lookup fails (the page shows its error).
 */
export async function listTeam(session: SupabaseClient): Promise<TeamMember[] | null> {
  if (!(await adminId(session))) return null;
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.from("staff").select("user_id, role, display_name, removed_at, mfa_setup_until");
  if (error) throw new Error(`staff lookup failed: ${error.code}`);
  const rows = (data ?? []) as {
    user_id: string;
    role: StaffRole;
    display_name: string;
    removed_at: string | null;
    mfa_setup_until: string | null;
  }[];
  const members = await Promise.all(
    rows.map(async (row): Promise<TeamMember> => {
      const [user, factors] = await Promise.all([
        admin.auth.admin.getUserById(row.user_id),
        admin.auth.admin.mfa.listFactors({ userId: row.user_id }),
      ]);
      if (user.error || !user.data.user || factors.error) throw new Error("staff lookup failed: auth");
      const hasFactor = factors.data.factors.some((f) => counts(f, row.mfa_setup_until));
      return {
        userId: row.user_id,
        name: row.display_name,
        email: user.data.user.email ?? "",
        role: row.role,
        state: row.removed_at !== null ? "removed" : hasFactor ? "active" : "invited",
        hasFactor,
        lastSignInAt: user.data.user.last_sign_in_at ?? null,
      };
    }),
  );
  return members.sort((a, b) => a.name.localeCompare(b.name, "es"));
}

/**
 * "Invitar": refused with `exists` when the email already has an account
 * (a staff row, or any Auth user: no staff rights are attached to an
 * existing account). Otherwise the invite link creates the Auth user, the
 * database step inserts the row with a 72-hour window and the audit row, and
 * only then is the invitation mailed. `mailed` false: the person is invited
 * but the email was not sent (resend it). When the database step does not
 * succeed, the Auth user this call created is deleted again (R35), so the
 * email can be invited later; `orphan` when that cleanup failed.
 */
export async function inviteMember(
  session: SupabaseClient,
  input: { name: string; email: string; role: StaffRole },
): Promise<ActionResult<{ mailed: boolean }>> {
  const actor = await adminId(session);
  if (!actor) return forbidden;
  const parsed = InviteInput.safeParse(input);
  if (!parsed.success) return invalid;
  const { name, email, role } = parsed.data;
  try {
    if (await authUserExists(email)) return { ok: false, error: "exists" };
  } catch {
    console.error("team: invite lookup failed");
    return failed;
  }
  // Written by the database step inside sendAccountLink (an object: closures are not narrowed).
  const step: { outcome: "ok" | ActionError; userId: string | null } = { outcome: "failed", userId: null };
  const started = Date.now();
  try {
    const { mailed } = await sendAccountLink("invite", email, name, "invite", async (userId) => {
      step.userId = userId;
      step.outcome = await teamAction(actor, userId, "invite", { role, name });
      return step.outcome === "ok";
    });
    if (step.outcome === "ok") return { ok: true, mailed };
  } catch (error) {
    // email_exists: an account was confirmed between the lookup and the link (nothing was created).
    if (error instanceof AccountLinkError && error.reason === "email_exists") return { ok: false, error: "exists" };
    if (step.outcome === "ok") return { ok: true, mailed: false };
  }
  if (step.outcome === "failed") console.error("team: invite failed");
  // The link was made but no staff row came of it: remove the Auth user this call created (R35).
  if (step.userId && (await removeOrphanInvite(step.userId, started)) === "failed") {
    console.error("team: invite left an account behind");
    return { ok: false, error: "orphan" };
  }
  return { ok: false, error: step.outcome };
}

/** Margin for the Auth server's clock when telling whether a user was created by this call. */
const CREATED_SKEW_MS = 2000;

/**
 * After an invite whose database step did not succeed (ruling R35): deletes
 * the Auth user only when this call created it (created at or after
 * `started`, less the clock margin), it never confirmed or signed in, and it
 * has no staff row (re-checked here: a concurrent invite of the same email
 * may own it). A staff row inserted meanwhile also makes the delete fail
 * (staff.user_id is ON DELETE RESTRICT), so a member is never deleted.
 * "removed" (deleted or already gone), "kept" (not this call's, or in use),
 * "failed" (an orphan may remain).
 */
async function removeOrphanInvite(userId: string, started: number): Promise<"removed" | "kept" | "failed"> {
  const admin = getSupabaseAdmin();
  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error?.status === 404) return "removed";
    if (error || !data.user) return "failed";
    const user = data.user;
    const created = Date.parse(user.created_at);
    if (!Number.isFinite(created) || created < started - CREATED_SKEW_MS) return "kept";
    if (user.email_confirmed_at || user.confirmed_at || user.last_sign_in_at) return "kept";
    const hasRow = async () => {
      const { data: row, error: rowError } = await admin.from("staff").select("user_id").eq("user_id", userId).maybeSingle();
      if (rowError) throw rowError;
      return row !== null;
    };
    if (await hasRow()) return "kept";
    const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
    if (!deleteError) return "removed";
    return (await hasRow()) ? "kept" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * "Reenviar invitación", for an invited person (active row, no factor that
 * counts): a new link (`invite` while the Auth user is unconfirmed, else
 * `recovery`; the old link stops working), then the database step reopens
 * the 72-hour window, then the email. A refused database step sends nothing.
 */
export async function resendInvite(session: SupabaseClient, userId: string): Promise<ActionResult<{ mailed: boolean }>> {
  const actor = await adminId(session);
  if (!actor) return forbidden;
  const target = UserId.safeParse(userId);
  if (!target.success) return invalid;
  if (target.data === actor) return { ok: false, error: "self" };
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("staff")
    .select("display_name, removed_at, mfa_setup_until")
    .eq("user_id", target.data)
    .maybeSingle();
  if (error) {
    console.error(`team: resend lookup failed [${error.code}]`);
    return failed;
  }
  const row = data as { display_name: string; removed_at: string | null; mfa_setup_until: string | null } | null;
  const user = row ? await authUser(target.data) : null;
  if (!row || !user?.email) return { ok: false, error: "not_found" };
  // Checked again by the database step; checked here too so no link is made
  // (which would replace a pending reset link) for someone who is not invited.
  if (row.removed_at !== null) return invalid;
  const { data: factors, error: factorError } = await admin.auth.admin.mfa.listFactors({ userId: target.data });
  if (factorError) {
    console.error("team: resend lookup failed [factors]");
    return failed;
  }
  if (factors.factors.some((f) => counts(f, row.mfa_setup_until))) return invalid;
  const type = user.email_confirmed_at ? "recovery" : "invite";
  const step: { outcome: "ok" | ActionError } = { outcome: "failed" };
  try {
    const { mailed } = await sendAccountLink(type, user.email, row.display_name, "resend", async (id) => {
      step.outcome = id === target.data ? await teamAction(actor, target.data, "resend") : "failed";
      return step.outcome === "ok";
    });
    if (step.outcome !== "ok") return { ok: false, error: step.outcome };
    return { ok: true, mailed };
  } catch {
    if (step.outcome === "ok") return { ok: true, mailed: false };
    console.error("team: resend failed");
    return failed;
  }
}

/**
 * "Restablecer segundo factor": the database step first (sessions cut off
 * now, window reopened, audit row), then the person's factors are deleted
 * and the notice mailed. The old factor no longer counts as soon as the
 * window moves, so a failed deletion leaves no access; it is still reported
 * (`factorsRemoved` false) so the admin can try again.
 */
export async function resetFactor(
  session: SupabaseClient,
  userId: string,
): Promise<ActionResult<{ mailed: boolean; factorsRemoved: boolean }>> {
  const actor = await adminId(session);
  if (!actor) return forbidden;
  const target = UserId.safeParse(userId);
  if (!target.success) return invalid;
  const outcome = await teamAction(actor, target.data, "reset_factor");
  if (outcome !== "ok") return { ok: false, error: outcome };

  const admin = getSupabaseAdmin();
  let factorsRemoved = false;
  try {
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId: target.data });
    if (error) throw error;
    const results = await Promise.all(
      data.factors.map((f) => admin.auth.admin.mfa.deleteFactor({ userId: target.data, id: f.id })),
    );
    factorsRemoved = results.every((r) => !r.error);
  } catch {
    factorsRemoved = false;
  }
  if (!factorsRemoved) console.error("team: factor reset left factors");

  let mailed = false;
  try {
    const user = await authUser(target.data);
    if (user?.email) {
      const mail = factorResetNoticeEmail();
      const to = user.email;
      await withinBudget(mailSendBudgetMs(), () => sendMail(to, mail.subject, mail.text, mail.html));
      mailed = true;
    }
  } catch {
    mailed = false;
  }
  if (!mailed) console.error("team: factor reset notice not sent");
  return { ok: true, mailed, factorsRemoved };
}

/** "Quitar acceso": removed_at and sessions_valid_after now; the row and the user are kept. */
export async function removeMember(session: SupabaseClient, userId: string): Promise<ActionResult> {
  return simpleAction(session, userId, "remove");
}

/** "Restaurar acceso": clears removed_at only (no new window, the cutoff stays). */
export async function restoreMember(session: SupabaseClient, userId: string): Promise<ActionResult> {
  return simpleAction(session, userId, "restore");
}

async function simpleAction(session: SupabaseClient, userId: string, action: "remove" | "restore"): Promise<ActionResult> {
  const actor = await adminId(session);
  if (!actor) return forbidden;
  const target = UserId.safeParse(userId);
  if (!target.success) return invalid;
  const outcome = await teamAction(actor, target.data, action);
  return outcome === "ok" ? { ok: true } : { ok: false, error: outcome };
}
