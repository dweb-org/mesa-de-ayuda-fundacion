import "server-only";
// Email text (Spanish). It never holds the case text or an answer; the owner's
// notice names only the ticket number and the source. The HTML part uses the
// foundation layout of reclutamiento (app/api/mailer.php, email_html_layout).
import { SOURCE_LABELS } from "@/lib/ticket-labels";
import { appUrl } from "./env";
import type { Source } from "./signing";

type Email = { subject: string; text: string; html: string };

const SIGNATURE = "\n\nMesa de ayuda\nEste es un mensaje automático; no respondas a este correo.";

const BRAND = "#730073";

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A paragraph of plain text, escaped. */
const p = (text: string) => `<p style="margin:0 0 16px;">${escapeHtml(text)}</p>`;

/** A paragraph holding the case link (built by the system), escaped. */
const linkP = (url: string) => {
  const u = escapeHtml(url);
  return `<p style="margin:0 0 16px;"><a href="${u}" style="color:${BRAND};word-break:break-all">${u}</a></p>`;
};

function layout(inner: string): string {
  const logo = escapeHtml(`${appUrl()}/email/logo-fundacion-320.png`);
  return (
    '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>' +
    '<body style="margin:0;padding:0;background:#FFF6E8;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFF6E8;padding:24px 12px;"><tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #EAD9F0;">' +
    `<tr><td style="background:${BRAND};height:6px;font-size:0;line-height:0;">&nbsp;</td></tr>` +
    `<tr><td align="center" style="padding:24px 24px 0;"><img src="${logo}" alt="Fundación Mujeres de Luz" width="140" style="display:block;max-width:140px;height:auto;border:0;"></td></tr>` +
    `<tr><td style="padding:20px 28px 8px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#3A1233;">${inner}</td></tr>` +
    '<tr><td style="padding:16px 28px 24px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#6b5a68;border-top:1px solid #F1E6F4;">' +
    "Fundación Mujeres de Luz · Mesa de ayuda · Este es un mensaje automático; no respondas a este correo.</td></tr>" +
    "</table></td></tr></table></body></html>"
  );
}

export function caseCreatedEmail(number: string, link: string): Email {
  return {
    subject: `Recibimos tu caso ${number}`,
    text:
      `Hola:\n\nRecibimos tu caso ${number}. Te escribiremos cuando haya una respuesta.\n\n` +
      `Puedes ver tu caso y responder en este enlace:\n${link}\n\n` +
      `El enlace es personal: no lo compartas.` +
      SIGNATURE,
    html: layout(
      p("Hola:") +
        p(`Recibimos tu caso ${number}. Te escribiremos cuando haya una respuesta.`) +
        p("Puedes ver tu caso y responder en este enlace:") +
        linkP(link) +
        p("El enlace es personal: no lo compartas."),
    ),
  };
}

export function staffReplyEmail(number: string, link: string): Email {
  return {
    subject: `Tienes una respuesta en tu caso ${number}`,
    text:
      `Hola:\n\nTienes una respuesta en tu caso ${number}.\n\n` +
      `Para leerla y responder, abre este enlace:\n${link}\n\n` +
      `El enlace es personal: no lo compartas.` +
      SIGNATURE,
    html: layout(
      p("Hola:") +
        p(`Tienes una respuesta en tu caso ${number}.`) +
        p("Para leerla y responder, abre este enlace:") +
        linkP(link) +
        p("El enlace es personal: no lo compartas."),
    ),
  };
}

export function ownerNotifyEmail(number: string, source: Source, kind: "nuevo" | "respuesta"): Email {
  const label = SOURCE_LABELS[source];
  if (kind === "nuevo") {
    const lead = `Llegó un caso nuevo: ${number}, desde ${label}.`;
    return {
      subject: `Nuevo caso ${number} (${label})`,
      text: `${lead}\n\nRevísalo en la bandeja de entrada.`,
      html: layout(p(lead) + p("Revísalo en la bandeja de entrada.")),
    };
  }
  const lead = `Hay una respuesta nueva en el caso ${number}, desde ${label}.`;
  return {
    subject: `Nueva respuesta en ${number} (${label})`,
    text: `${lead}\n\nRevísala en la bandeja de entrada.`,
    html: layout(p(lead) + p("Revísala en la bandeja de entrada.")),
  };
}

// Staff account emails (spec §5.4, TASK-021). They hold no email address; the
// link (built by account-links.ts) carries its token in the fragment.
const LINK_EXPIRES = "El enlace vence en una hora y solo se puede usar una vez.";

export function inviteEmail(name: string, link: string): Email {
  const greeting = `Hola, ${name}:`;
  const lead =
    "Te invitaron a la mesa de ayuda de la Fundación Mujeres de Luz. Para crear tu contraseña y configurar la verificación en dos pasos, abre este enlace:";
  const ignore = "Si no esperabas esta invitación, ignora este correo.";
  return {
    subject: "Te invitaron a la mesa de ayuda de la Fundación",
    text: `${greeting}\n\n${lead}\n${link}\n\n${LINK_EXPIRES} ${ignore}` + SIGNATURE,
    html: layout(p(greeting) + p(lead) + linkP(link) + p(LINK_EXPIRES) + p(ignore)),
  };
}

export function passwordResetEmail(link: string): Email {
  const lead =
    "Pediste restablecer tu contraseña de la mesa de ayuda. Abre este enlace para elegir una nueva; antes te pediremos el código de tu aplicación de autenticación:";
  const ignore = "Si no lo pediste, ignora este correo: tu contraseña no cambia.";
  return {
    subject: "Restablece tu contraseña de la mesa de ayuda",
    text: `Hola:\n\n${lead}\n${link}\n\n${LINK_EXPIRES} ${ignore}` + SIGNATURE,
    html: layout(p("Hola:") + p(lead) + linkP(link) + p(LINK_EXPIRES) + p(ignore)),
  };
}

export function factorResetNoticeEmail(): Email {
  const lead =
    "Quien administra la mesa de ayuda restableció tu verificación en dos pasos. La próxima vez que entres con tu correo y contraseña, configura de nuevo la aplicación de autenticación.";
  const unexpected = "Si no esperabas este cambio, avísale a quien administra la mesa de ayuda.";
  return {
    subject: "Se restableció tu verificación en dos pasos",
    text: `Hola:\n\n${lead}\n\n${unexpected}` + SIGNATURE,
    html: layout(p("Hola:") + p(lead) + p(unexpected)),
  };
}
