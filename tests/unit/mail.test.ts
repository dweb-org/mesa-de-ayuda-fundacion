import { afterEach, describe, expect, it, vi } from "vitest";

const { sent, createTransport } = vi.hoisted(() => {
  const sent = vi.fn(async () => ({}));
  return { sent, createTransport: vi.fn(() => ({ sendMail: sent })) };
});
vi.mock("nodemailer", () => ({ default: { createTransport } }));

import { sendMail } from "@/server/mail";

describe("sendMail", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("bounds every SMTP wait so a hanging server cannot hold the intake response", async () => {
    Object.assign(process.env, {
      SMTP_HOST: "smtp.example.org",
      SMTP_PORT: "587",
      SMTP_USER: "user",
      SMTP_PASS: "pass",
      MAIL_FROM: "Mesa de ayuda <soporte@example.org>",
    });
    await sendMail("ana@example.org", "Asunto", "Texto");

    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 }),
    );
    expect(sent).toHaveBeenCalledWith({
      from: "Mesa de ayuda <soporte@example.org>",
      to: "ana@example.org",
      subject: "Asunto",
      text: "Texto",
    });
  });
});
