"use client";
// Per-row Equipo actions (spec §5.3), each behind a confirmation. Which ones
// show follows the person's state; the server decides what is allowed
// (team.ts and staff_team_action()), so a stale page only gets a refusal.

import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { ActionError } from "@/server/staff";
import { removeMember, resendInvite, resetFactor, restoreMember } from "@/server/team-actions";
import type { TeamMember } from "@/server/team";

/** The admin-facing text for a refused Equipo action. */
export function teamErrorMessage(error: ActionError | undefined): string {
  switch (error) {
    case "self":
      return "No puedes hacer esto con tu propia cuenta.";
    case "last_admin":
      return "Debe quedar al menos una persona con rol de administración.";
    case "exists":
      return "Ese correo ya tiene una cuenta.";
    case "orphan":
      return "No se pudo completar la invitación y puede haber quedado una cuenta sin usar con ese correo. Quien administra el proyecto puede borrarla en el panel de Supabase (Authentication → Users); después invita de nuevo.";
    case "forbidden":
      return "No tienes permiso para hacer esto. Vuelve a entrar.";
    case "invalid":
      return "Esta acción ya no aplica a esta persona. Actualiza la página.";
    case "not_found":
      return "No encontramos a esta persona. Actualiza la página.";
    default:
      return "No se pudo completar la acción. Intenta de nuevo.";
  }
}

type Outcome = { ok: true; message: string; warning?: boolean } | { ok: false; error?: ActionError };

function ConfirmAction({
  label,
  title,
  description,
  pendingLabel,
  destructive,
  run,
}: {
  label: string;
  title: string;
  description: string;
  pendingLabel: string;
  destructive?: boolean;
  run: () => Promise<Outcome>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const r: Outcome = await run().catch(() => ({ ok: false }));
      setOpen(false);
      if (!r.ok) toast.error(teamErrorMessage(r.error));
      else if (r.warning) toast.warning(r.message);
      else toast.success(r.message);
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant={destructive ? "destructive" : "outline"}>
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            disabled={pending}
            onClick={(e) => {
              // Keep the dialog open until the action answers.
              e.preventDefault();
              confirm();
            }}
          >
            {pending ? pendingLabel : label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function MemberActions({ member }: { member: Pick<TeamMember, "userId" | "name" | "state"> }) {
  const { userId, name, state } = member;
  return (
    <div className="flex flex-wrap gap-2">
      {state === "invited" ? (
        <ConfirmAction
          label="Reenviar invitación"
          pendingLabel="Enviando…"
          title={`¿Reenviar la invitación a ${name}?`}
          description="Enviaremos un enlace nuevo a su correo y tendrá 72 horas para configurar su cuenta. El enlace anterior dejará de funcionar."
          run={async () => {
            const r = await resendInvite(userId);
            if (!r.ok) return r;
            return r.mailed
              ? { ok: true, message: "Enviamos una invitación nueva." }
              : {
                  ok: true,
                  warning: true,
                  message: "El enlace anterior ya no funciona, pero no se pudo enviar el correo. Intenta de nuevo.",
                };
          }}
        />
      ) : null}
      {state === "active" ? (
        <ConfirmAction
          label="Restablecer segundo factor"
          pendingLabel="Restableciendo…"
          title={`¿Restablecer el segundo factor de ${name}?`}
          description="Se cerrarán sus sesiones abiertas y se borrará su aplicación de autenticación. La próxima vez que entre, deberá configurarla de nuevo (tiene 72 horas). Le avisaremos por correo."
          run={async () => {
            const r = await resetFactor(userId);
            if (!r.ok) return r;
            if (!r.factorsRemoved) {
              return {
                ok: true,
                warning: true,
                message: "Cerramos sus sesiones, pero no se pudo borrar su aplicación de autenticación. Intenta de nuevo.",
              };
            }
            return r.mailed
              ? { ok: true, message: "Restablecimos el segundo factor y le avisamos por correo." }
              : {
                  ok: true,
                  warning: true,
                  message: "Restablecimos el segundo factor, pero no se pudo enviar el aviso por correo. Avísale tú.",
                };
          }}
        />
      ) : null}
      {state === "removed" ? (
        <ConfirmAction
          label="Restaurar acceso"
          pendingLabel="Restaurando…"
          title={`¿Restaurar el acceso de ${name}?`}
          description="Podrá volver a entrar con su correo, su contraseña y su aplicación de autenticación. Si ya no la tiene, restablece su segundo factor después."
          run={async () => {
            const r = await restoreMember(userId);
            return r.ok ? { ok: true, message: "Restauramos el acceso." } : r;
          }}
        />
      ) : (
        <ConfirmAction
          label="Quitar acceso"
          pendingLabel="Quitando…"
          destructive
          title={`¿Quitar el acceso de ${name}?`}
          description="Se cerrarán sus sesiones y no podrá entrar. Sus notas y respuestas se conservan con su nombre. Puedes restaurar el acceso después."
          run={async () => {
            const r = await removeMember(userId);
            return r.ok ? { ok: true, message: "Quitamos el acceso." } : r;
          }}
        />
      )}
    </div>
  );
}
