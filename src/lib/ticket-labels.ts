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

export const SENDER_KIND_VALUES = ["candidate", "volunteer", "manager"] as const;
export type SenderKind = (typeof SENDER_KIND_VALUES)[number];
export const SENDER_KIND_LABELS: Record<SenderKind, string> = {
  candidate: "Candidata/o",
  volunteer: "Voluntaria/o",
  manager: "Gestor/a",
};

export const CATEGORY_LABELS: Record<string, string> = {
  postulacion: "Mi postulación",
  cuenta: "Mi cuenta",
  documentos: "Documentos",
  eventos_horas: "Eventos y horas",
  otro: "Otro",
};

export const TICKET_NUMBER = /^SOP-\d{6}$/;
export const STAFF_BODY_MAX = 5000;
