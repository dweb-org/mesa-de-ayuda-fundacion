"use server";
import "server-only";
// Staff account links and passwords (spec §5.4 and §5.5, TASK-021). Each
// action is a public endpoint (SEC-NEXT-001) and works through the request's
// own cookie session; only the "forgot password" lookup and the link itself
// use the service role (account-links.ts).
//   - redeemAccountLink: the POST of the link page's "Continuar" button (the
//     page itself does nothing on GET, so an email scanner that opens the link
//     does not use it). verifyOtp on the cookie session (aal1), then the
//     code-step proof (R24) and the next step: the password for an invited
//     person, the two-factor code for a member with a factor.
//   - setPassword: who may is decided by passwordAccess() (R27, R32): an
//     invited person right after their link, or a member at aal2 right after
//     a recovery link's code step (the one-use password-reset marker). Then the person's other sessions are signed out (scope "others").
//   - requestPasswordReset: Turnstile, the limits, and always the same
//     message; the lookup and the email run after the response.
// No token, email, code or password is logged or put in a URL.
// Contract: docs/design/api-contract.md.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { linkIssuedAfterCutoff, passwordAccess, RESET_LIMITS, resetLimitKeys, sendResetIfMember } from "./account-links";
import { safeErrorCode } from "./log-codes";
import { clientIp } from "./login-limit";
import { clearResetMarker, endSession, setCodeStepProof, signInStep } from "./mfa-limit";
import { getSupabaseSession } from "./supabase-server";
import { hitRateLimit } from "./tickets";
import { verifyTurnstile } from "./turnstile";

export type LinkState = { error: string | null };
export type PasswordState = { error: string | null };
export type ResetState = { message: string | null };

const LINK_ERROR = "El enlace ya se usó o venció.";
const PASSWORD_LENGTH = "La contraseña debe tener entre 12 y 1024 caracteres.";
const PASSWORD_SAME = "La contraseña nueva debe ser distinta de la anterior.";
const PASSWORD_FAILED = "No pudimos guardar la contraseña. Intenta de nuevo.";
const PASSWORD_REFUSED = "No puedes cambiar la contraseña ahora. Abre de nuevo el enlace del correo o vuelve a entrar.";
const RESET_MESSAGE = "Si el correo corresponde a una cuenta, te enviamos un enlace.";

const LinkInput = z.object({
  // Supabase's hashed token is hex; the bounds only keep junk out.
  t: z.string().regex(/^[0-9a-f]{20,128}$/),
  tipo: z.enum(["invite", "recovery"]),
});
const Password = z.string().min(12).max(1024);
const Email = z.email().max(254);

/** "Continuar" on the link page (fields `t`, `tipo`). */
export async function redeemAccountLink(_prev: LinkState, form: FormData): Promise<LinkState> {
  const input = LinkInput.safeParse({ t: form.get("t"), tipo: form.get("tipo") });
  if (!input.success) return { error: LINK_ERROR };
  const session = await getSupabaseSession();
  const { error } = await session.auth.verifyOtp({ token_hash: input.data.t, type: input.data.tipo });
  if (error) return { error: LINK_ERROR };
  // The next step follows the member's state, not the link type: a resent
  // invite to a confirmed user is a recovery link and still needs a password
  // first (spec §5.3).
  const step = await signInStep(session);
  // Refused, and signed out: not an active member or no step open; a link
  // issued before a factor reset or removal (R30: sessions_valid_after), so
  // email access alone never reaches a new setup window; an invite-type link
  // for a member who already has a factor (only a recovery link leads to the
  // code step, which the password-reset marker relies on, R32).
  if (
    !step ||
    !(await linkIssuedAfterCutoff(step.userId, input.data.tipo)) ||
    (step.step === "code" && input.data.tipo !== "recovery")
  ) {
    await endSession(session);
    return { error: LINK_ERROR };
  }
  try {
    // The email link is the fresh first-factor proof for the code step (R24).
    await setCodeStepProof({ userId: step.userId, keys: null });
  } catch (cookieError) {
    console.error(`account: pending cookie not set [${safeErrorCode(cookieError)}]`);
    await endSession(session);
    return { error: LINK_ERROR };
  }
  redirect(step.step === "setup" ? "/cuenta/contrasena" : "/cuenta/segundo-factor?siguiente=contrasena");
}

/** Sets the caller's password (field `password`, 12 to 1024 characters). */
export async function setPassword(_prev: PasswordState, form: FormData): Promise<PasswordState> {
  const session = await getSupabaseSession();
  const access = await passwordAccess(session);
  if (access === null) {
    await endSession(session);
    return { error: PASSWORD_REFUSED };
  }
  if (access !== "invite" && access !== "recovery") return { error: PASSWORD_REFUSED };
  const password = Password.safeParse(form.get("password"));
  if (!password.success) return { error: PASSWORD_LENGTH };
  const { error } = await session.auth.updateUser({ password: password.data });
  if (error) {
    if (error.code === "same_password") return { error: PASSWORD_SAME };
    if (error.code === "weak_password") return { error: PASSWORD_LENGTH };
    console.error(`account: password not set [${error.code ?? "unknown"}]`);
    return { error: PASSWORD_FAILED };
  }
  // The reset marker opens one password change only (R32).
  if (access === "recovery") await clearResetMarker();
  // Every other session of this person ends; this browser keeps its own.
  try {
    const { error: outError } = await session.auth.signOut({ scope: "others" });
    if (outError) console.error(`account: other sessions not signed out [${outError.code ?? "unknown"}]`);
  } catch (outError) {
    console.error(`account: other sessions not signed out [${safeErrorCode(outError)}]`);
  }
  redirect(access === "invite" ? "/cuenta/segundo-factor" : "/inbox");
}

/**
 * "¿Olvidaste tu contraseña?" (fields `email`, `cf-turnstile-response`).
 * Always the same message. Turnstile first; then every request counts per IP,
 * per email+IP and per email from any IP (R28); within the limits, the lookup and the email run after the
 * response, so neither the answer nor its timing says whether the email
 * belongs to anyone. Fails closed (no email) when a check is unavailable.
 */
export async function requestPasswordReset(_prev: ResetState, form: FormData): Promise<ResetState> {
  const done: ResetState = { message: RESET_MESSAGE };
  if (!(await verifyTurnstile(form.get("cf-turnstile-response")))) return done;
  const email = Email.safeParse(String(form.get("email") ?? "").trim());
  if (!email.success) return done;
  try {
    const keys = resetLimitKeys(email.data, clientIp(await headers()));
    const { perIp, perEmailIp, perEmail } = RESET_LIMITS;
    if (!(await hitRateLimit(keys.ip, perIp.limit, perIp.windowSeconds))) return done;
    if (!(await hitRateLimit(keys.emailIp, perEmailIp.limit, perEmailIp.windowSeconds))) return done;
    if (!(await hitRateLimit(keys.email, perEmail.limit, perEmail.windowSeconds))) return done;
  } catch (error) {
    console.error(`account: reset limit unavailable [${safeErrorCode(error)}]`);
    return done;
  }
  after(() => sendResetIfMember(email.data));
  return done;
}
