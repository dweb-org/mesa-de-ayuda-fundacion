import "server-only";
// Email text (Spanish). It never holds the case text or an answer; the owner's
// notice names only the ticket number and the source.
import { SOURCE_LABELS } from "@/lib/ticket-labels";
import type { Source } from "./signing";

type Email = { subject: string; text: string };

const SIGNATURE = "\n\nMesa de ayuda\nEste es un mensaje automático; no respondas a este correo.";

export function caseCreatedEmail(number: string, link: string): Email {
  return {
    subject: `Recibimos tu caso ${number}`,
    text:
      `Hola:\n\nRecibimos tu caso ${number}. Te escribiremos cuando haya una respuesta.\n\n` +
      `Puedes ver tu caso y responder en este enlace:\n${link}\n\n` +
      `El enlace es personal: no lo compartas.` +
      SIGNATURE,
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
  };
}

export function ownerNotifyEmail(number: string, source: Source, kind: "nuevo" | "respuesta"): Email {
  const label = SOURCE_LABELS[source];
  if (kind === "nuevo") {
    return {
      subject: `Nuevo caso ${number} (${label})`,
      text: `Llegó un caso nuevo: ${number}, desde ${label}.\n\nRevísalo en la bandeja de entrada.`,
    };
  }
  return {
    subject: `Nueva respuesta en ${number} (${label})`,
    text: `Hay una respuesta nueva en el caso ${number}, desde ${label}.\n\nRevísala en la bandeja de entrada.`,
  };
}
