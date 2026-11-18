import { describe, expect, it } from "vitest";
import { caseCreatedEmail, ownerNotifyEmail, staffReplyEmail } from "@/server/mail-templates";

const LINK = "https://soporte.example.org/c/SOP-000123#k=abc";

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
