"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { STATUS_LABELS, TICKET_STATUSES, type TicketStatus } from "@/lib/ticket-labels";
import { setStatus } from "@/server/staff-actions";

export function StatusSelect({ number, status }: { number: string; status: TicketStatus }) {
  const [value, setValue] = useState(status);
  const [pending, startTransition] = useTransition();

  function change(next: TicketStatus) {
    const previous = value;
    setValue(next);
    startTransition(async () => {
      const ok = await setStatus(number, next).then((r) => r.ok, () => false);
      if (ok) {
        toast.success(`Estado cambiado a “${STATUS_LABELS[next]}”.`);
      } else {
        setValue(previous);
        toast.error("No se pudo cambiar el estado. Intenta de nuevo.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-2 sm:w-72">
      <Label htmlFor="ticket-status">Estado</Label>
      <Select value={value} onValueChange={(v) => change(v as TicketStatus)} disabled={pending}>
        <SelectTrigger id="ticket-status" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {TICKET_STATUSES.map((s) => (
            <SelectItem key={s} value={s}>
              {STATUS_LABELS[s]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
