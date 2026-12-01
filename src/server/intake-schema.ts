import "server-only";
// Bodies of the intake API. Text is kept exactly as sent (no trimming or
// escaping): it is stored as given and always rendered as text.
import { z } from "zod";

export const SENDER_KINDS = ["candidate", "volunteer", "manager", "visitor"] as const;
export const CATEGORIES = [
  "postulacion",
  "cuenta",
  "documentos",
  "eventos_horas",
  "otro",
  "sitio",
  "acceso",
  "sugerencia",
] as const;

const senderFields = {
  request_id: z.uuid(),
  sender_kind: z.enum(SENDER_KINDS),
  sender_ref: z.string().min(1).max(64),
};

export const IntakeCase = z.object({
  ...senderFields,
  name: z.string().min(1).max(120),
  email: z.email().max(254),
  category: z.enum(CATEGORIES),
  subject: z.string().min(1).max(150),
  message: z.string().min(1).max(5000),
  context: z.string().max(500).optional(),
  // Images the sender will upload to the new case; the answer carries one upload slot each.
  attachments: z.number().int().min(0).max(3).optional(),
});
export type IntakeCase = z.infer<typeof IntakeCase>;

export const EraseRequest = z.object(senderFields);
export type EraseRequest = z.infer<typeof EraseRequest>;
