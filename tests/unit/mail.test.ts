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
  it("sends the HTML part as the alternative when given", async () => {
    Object.assign(process.env, {
      SMTP_HOST: "smtp.example.org",
      SMTP_PORT: "587",
      SMTP_USER: "user",
      SMTP_PASS: "pass",
      MAIL_FROM: "soporte@example.org",
    });
    await sendMail("ana@example.org", "Asunto", "Texto", "<p>Texto</p>");
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Texto", html: "<p>Texto</p>" }));
  });
});

describe("SMTP transport security", () => {
  const env = (port: string) => ({
    SMTP_HOST: "smtp.example.org",
    SMTP_PORT: port,
    SMTP_USER: "user",
    SMTP_PASS: "pass",
    MAIL_FROM: "soporte@example.org",
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function transportOptionsFor(port: string) {
    vi.resetModules();
    createTransport.mockClear();
    for (const [k, v] of Object.entries(env(port))) vi.stubEnv(k, v);
    const { sendMail: send } = await import("@/server/mail");
    await send("ana@example.org", "Asunto", "Texto");
    return (createTransport.mock.calls as unknown as [Record<string, unknown>][])[0][0];
  }

  it("requires STARTTLS on a port other than 465, so credentials never travel in clear", async () => {
    for (const port of ["587", "25", "2525"]) {
      expect(await transportOptionsFor(port)).toEqual(expect.objectContaining({ secure: false, requireTLS: true }));
    }
  });

  it("uses implicit TLS on port 465", async () => {
    const options = await transportOptionsFor("465");
    expect(options.secure).toBe(true);
    expect(options.requireTLS).toBeFalsy();
  });
});
