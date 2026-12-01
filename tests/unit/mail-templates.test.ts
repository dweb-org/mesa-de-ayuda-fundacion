import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseCreatedEmail,
  factorResetNoticeEmail,
  inviteEmail,
  ownerNotifyEmail,
  passwordResetEmail,
  staffReplyEmail,
} from "@/server/mail-templates";

const LINK = "https://soporte.example.org/c/SOP-000123#k=abc";

// The HTML layout loads the logo from APP_URL.
beforeEach(() => {
  vi.stubEnv("APP_URL", "https://soporte.example.org/");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("email copy (Spanish; never the case text)", () => {
  it("the staff-reply email tells the sender they have an answer", () => {
    const mail = staffReplyEmail("SOP-000123", LINK);
    expect(mail.subject).toBe("Tienes una respuesta en tu caso SOP-000123");
    expect(mail.text).toContain("Tienes una respuesta en tu caso SOP-000123.");
    expect(mail.text).toContain(LINK);
  });

  it("the case-created email carries the number and the link", () => {
    const mail = caseCreatedEmail("SOP-000123", LINK);
    expect(mail.subject).toBe("Recibimos tu caso SOP-000123");
    expect(mail.text).toContain(LINK);
  });

  it("the owner's notices name the number and the source label only", () => {
    expect(ownerNotifyEmail("SOP-000123", "reclutamiento", "nuevo").subject).toBe(
      "Nuevo caso SOP-000123 (Reclutamiento)",
    );
    expect(ownerNotifyEmail("SOP-000123", "voluntariado", "nuevo").subject).toBe(
      "Nuevo caso SOP-000123 (Voluntariado)",
    );
    expect(ownerNotifyEmail("SOP-000123", "voluntariado", "respuesta").subject).toBe(
      "Nueva respuesta en SOP-000123 (Voluntariado)",
    );
    const text = ownerNotifyEmail("SOP-000123", "reclutamiento", "respuesta").text;
    expect(text).toContain("SOP-000123");
    expect(text).toContain("Reclutamiento");
    expect(text).not.toContain("http");
  });
});

describe("HTML part (foundation layout from reclutamiento)", () => {
  it("uses the foundation colors, logo and no-reply footer", () => {
    const { html } = caseCreatedEmail("SOP-000123", LINK);
    for (const color of ["#FFF6E8", "#730073", "#3A1233"]) expect(html).toContain(color);
    expect(html).toContain('src="https://soporte.example.org/email/logo-fundacion-320.png"');
    expect(html).toContain('alt="Fundación Mujeres de Luz"');
    expect(html).toContain("no respondas a este correo");
  });

  it("links only the case link in the sender emails", () => {
    for (const mail of [caseCreatedEmail("SOP-000123", LINK), staffReplyEmail("SOP-000123", LINK)]) {
      const hrefs = [...mail.html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);
      expect(hrefs).toEqual([LINK]);
      expect(mail.html).toContain("SOP-000123");
    }
  });

  it("escapes interpolated values", () => {
    const html = staffReplyEmail('<b>"x"</b>', 'https://e.org/"><script>').html;
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
  });

  it("escapes & first and single quotes, in text and in attributes", () => {
    const html = staffReplyEmail("A & B's <i>", "https://e.org/?a=1&b='x'").html;
    // Text: & becomes &amp; once (not &amp;lt;), ' becomes &#39;.
    expect(html).toContain("A &amp; B&#39;s &lt;i&gt;");
    expect(html).not.toContain("&amp;lt;");
    // Attribute: the href cannot be closed by a single quote.
    expect(html).toContain('href="https://e.org/?a=1&amp;b=&#39;x&#39;"');
    expect(html).not.toContain("b='x'");
  });

  it("owner notices carry no link", () => {
    for (const kind of ["nuevo", "respuesta"] as const) {
      const { html } = ownerNotifyEmail("SOP-000123", "voluntariado", kind);
      expect(html).not.toContain("<a ");
      expect(html).toContain("Voluntariado");
    }
  });
});

describe("staff account emails (TASK-021, spec §5.4)", () => {
  const ACCOUNT_LINK = "https://soporte.example.org/cuenta/enlace#t=0a1b2c&tipo=invite";
  const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

  it("the invitation names the person, says what the link is for, that it expires in one hour and may be ignored", () => {
    const mail = inviteEmail("Ana Pérez", ACCOUNT_LINK);
    expect(mail.subject).toBe("Te invitaron a la mesa de ayuda de la Fundación");
    expect(mail.text).toContain("Hola, Ana Pérez:");
    expect(mail.text).toContain(ACCOUNT_LINK);
    expect(mail.text).toContain("vence en una hora");
    expect(mail.text).toContain("Si no esperabas esta invitación, ignora este correo.");
    expect(mail.html).toContain("vence en una hora");
  });

  it("the password reset says the code comes first, that it expires in one hour and may be ignored", () => {
    const mail = passwordResetEmail(ACCOUNT_LINK);
    expect(mail.subject).toBe("Restablece tu contraseña de la mesa de ayuda");
    expect(mail.text).toContain(ACCOUNT_LINK);
    expect(mail.text).toContain("vence en una hora");
    expect(mail.text).toContain("Si no lo pediste, ignora este correo");
    expect(mail.text).toContain("código de tu aplicación de autenticación");
  });

  it("the factor reset notice carries no link and says what to do next", () => {
    const mail = factorResetNoticeEmail();
    expect(mail.subject).toBe("Se restableció tu verificación en dos pasos");
    expect(mail.text).toContain("configura de nuevo la aplicación de autenticación");
    expect(mail.text).not.toContain("http");
    expect(mail.html).not.toContain("<a ");
  });

  it("no subject or text holds an email address", () => {
    for (const mail of [inviteEmail("Ana", ACCOUNT_LINK), passwordResetEmail(ACCOUNT_LINK), factorResetNoticeEmail()]) {
      expect(mail.subject).not.toMatch(EMAIL);
      expect(mail.text).not.toMatch(EMAIL);
    }
  });

  it("the HTML links only the account link, escaped, in the foundation layout", () => {
    const link = "https://soporte.example.org/cuenta/enlace#t=ab&tipo=invite";
    for (const mail of [inviteEmail("Ana", link), passwordResetEmail(link)]) {
      const hrefs = [...mail.html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);
      expect(hrefs).toEqual(["https://soporte.example.org/cuenta/enlace#t=ab&amp;tipo=invite"]);
      expect(mail.html).not.toContain("t=ab&tipo");
      expect(mail.html).toContain("no respondas a este correo");
      expect(mail.html).toContain("#730073");
    }
  });

  it("escapes the name and the link", () => {
    const { html } = inviteEmail('<b>"Ana"</b>', 'https://e.org/"><script>');
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;&quot;Ana&quot;&lt;/b&gt;");
    expect(passwordResetEmail("https://e.org/'><img>").html).not.toContain("<img>");
  });
});
