// Ticket vocabularies and their Spanish labels (interface spec §5). Shared by
// server code and UI; holds no data access.

export const TICKET_STATUSES = ["new", "waiting_on_staff", "waiting_on_requester", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const STATUS_LABELS: Record<TicketStatus, string> = {
  new: "Nuevo",
  waiting_on_staff: "Esperando respuesta del equipo",
  waiting_on_requester: "Esperando a la persona",
  resolved: "Resuelto",
  closed: "Cerrado",
};

export const SOURCE_VALUES = ["reclutamiento", "voluntariado"] as const;
export type TicketSource = (typeof SOURCE_VALUES)[number];
export const SOURCE_LABELS: Record<TicketSource, string> = {
  reclutamiento: "Reclutamiento",
  voluntariado: "Voluntariado",
};

export const SENDER_KIND_VALUES = ["candidate", "volunteer", "manager", "visitor"] as const;
export type SenderKind = (typeof SENDER_KIND_VALUES)[number];
export const SENDER_KIND_LABELS: Record<SenderKind, string> = {
  candidate: "Candidata/o",
  volunteer: "Voluntaria/o",
  manager: "Gestor/a",
  visitor: "Visitante",
};

export const CATEGORY_LABELS: Record<string, string> = {
  postulacion: "Mi postulación",
  cuenta: "Mi cuenta",
  documentos: "Documentos",
  eventos_horas: "Eventos y horas",
  otro: "Otro",
  sitio: "Problema con el sitio",
  acceso: "No puedo entrar al panel",
  sugerencia: "Sugerencia",
};

export const TICKET_NUMBER = /^SOP-\d{6}$/;
export const STAFF_BODY_MAX = 5000;

/** Status in plain words for the sender's case page (interface spec, screen 4). */
export const REQUESTER_STATUS: Record<TicketStatus, { label: string; detail: string }> = {
  new: { label: "Recibido", detail: "Recibimos tu caso. Te escribiremos cuando haya una respuesta." },
  waiting_on_staff: { label: "En revisión", detail: "Estamos revisando tu caso y te avisaremos pronto." },
  waiting_on_requester: {
    label: "Te respondimos",
    detail: "Lee la respuesta. Si necesitas algo más, escríbenos abajo.",
  },
  resolved: {
    label: "Resuelto",
    detail: "Dimos tu caso por resuelto. Si aún necesitas ayuda, responde y lo revisaremos de nuevo.",
  },
  closed: { label: "Cerrado", detail: "Este caso está cerrado." },
};

export const REQUESTER_REPLY_MAX = 5000;
