// Status and warning badges (interface spec §5): a text label and an icon,
// so colour is never the only signal.
import { Badge } from "@/components/ui/badge";
import { STATUS_LABELS, type TicketStatus } from "@/lib/ticket-labels";
import { cn } from "@/lib/utils";

const STYLE: Record<TicketStatus, { icon: string; className: string }> = {
  new: { icon: "●", className: "bg-status-new-bg text-status-new" },
  waiting_on_staff: { icon: "◐", className: "bg-status-waiting-staff-bg text-status-waiting-staff" },
  waiting_on_requester: { icon: "○", className: "bg-status-waiting-requester-bg text-status-waiting-requester" },
  resolved: { icon: "✓", className: "bg-status-resolved-bg text-status-resolved" },
  closed: { icon: "■", className: "bg-status-closed-bg text-status-closed" },
};

/** label replaces the staff wording, for example with the sender's plain words. */
export function StatusBadge({ status, label }: { status: TicketStatus; label?: string }) {
  const { icon, className } = STYLE[status];
  return (
    <Badge className={cn("h-auto min-h-5", className)}>
      <span aria-hidden="true">{icon}</span>
      {label ?? STATUS_LABELS[status]}
    </Badge>
  );
}

export function MailFailedBadge() {
  return (
    <Badge className="h-auto min-h-5 bg-status-mail-failed-bg text-status-mail-failed">
      <span aria-hidden="true">⚠</span>
      Correo no enviado
    </Badge>
  );
}
