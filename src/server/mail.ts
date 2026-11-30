import "server-only";
// Outgoing mail over SMTP (Brevo's relay in production; docs/operations/deployment.md). Throws on failure.
import nodemailer, { type Transporter } from "nodemailer";
import { mailEnv } from "./env";

// Every SMTP wait is bounded, so a hanging server fails the send instead of
// holding the intake response until the platform kills the function.
export const TRANSPORT_TIMEOUTS = {
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 15_000,
} as const;

let transport: Transporter | undefined;
let from = "";

export async function sendMail(to: string, subject: string, text: string, html?: string): Promise<void> {
  if (!transport) {
    const env = mailEnv();
    transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      // 465 is implicit TLS; any other port must upgrade with STARTTLS or fail,
      // so the SMTP password (a Brevo SMTP key in production) never travels in clear.
      secure: env.SMTP_PORT === 465,
      requireTLS: env.SMTP_PORT !== 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      ...TRANSPORT_TIMEOUTS,
    });
    from = env.MAIL_FROM;
  }
  await transport.sendMail({ from, to, subject, text, ...(html ? { html } : {}) });
}
