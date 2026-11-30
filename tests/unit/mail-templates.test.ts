import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseCreatedEmail, ownerNotifyEmail, staffReplyEmail } from "@/server/mail-templates";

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
