// Outgoing mail over SMTP (the foundation's mailbox). Throws on failure.
import nodemailer, { type Transporter } from "nodemailer";
import { mailEnv } from "./env";

let transport: Transporter | undefined;
let from = "";

export async function sendMail(to: string, subject: string, text: string): Promise<void> {
  if (!transport) {
    const env = mailEnv();
    transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    });
    from = env.MAIL_FROM;
  }
  await transport.sendMail({ from, to, subject, text });
}
