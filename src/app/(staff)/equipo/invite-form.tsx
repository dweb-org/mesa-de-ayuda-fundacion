"use client";
// "Invitar" (spec §5.3): name, email and role (lector preselected), confirmed
// before the invitation is sent. The server checks the caller and the input.

import { useRef, useState, useTransition } from "react";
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
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { inviteMember } from "@/server/team-actions";
import { teamErrorMessage } from "./member-actions";

type Role = "admin" | "lector";

/** roleLabels: the role names the page shows (passed in: a client module's constants do not reach server code). */
export function InviteForm({ roleLabels }: { roleLabels: Record<Role, string> }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [role, setRole] = useState<Role>("lector");
  const [draft, setDraft] = useState<{ name: string; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function review(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") ?? "").trim();
    const email = String(form.get("email") ?? "").trim();
    if (!name || name.length > 80 || !email.includes("@")) {
      setError("Escribe el nombre (hasta 80 caracteres) y un correo válido.");
      return;
    }
    setError(null);
    setDraft({ name, email });
  }

  function send() {
    if (!draft) return;
    startTransition(async () => {
      const r = await inviteMember({ ...draft, role }).catch(() => null);
      setDraft(null);
      if (r?.ok) {
        formRef.current?.reset();
        setRole("lector");
        if (r.mailed) toast.success(`Enviamos la invitación a ${draft.email}.`);
        else toast.warning("La persona quedó invitada, pero no se pudo enviar el correo. Usa “Reenviar invitación”.");
      } else {
        setError(r?.ok === false && r.error === "invalid" ? "Revisa el nombre y el correo." : teamErrorMessage(r?.error));
      }
    });
  }

  return (
    <form ref={formRef} onSubmit={review} className="flex flex-col gap-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor="invite-name">Nombre</Label>
          <Input id="invite-name" name="name" autoComplete="off" maxLength={80} required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="invite-email">Correo</Label>
          <Input id="invite-email" name="email" type="email" autoComplete="off" required />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="invite-role">Rol</Label>
          <Select value={role} onValueChange={(v) => setRole(v as Role)}>
            <SelectTrigger id="invite-role" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="lector">{roleLabels.lector}</SelectItem>
              <SelectItem value="admin">{roleLabels.admin}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <p role="alert" className="min-h-5 text-sm text-destructive">
        {error}
      </p>
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Enviando…" : "Invitar"}
        </Button>
      </div>

      <AlertDialog open={draft !== null} onOpenChange={(o) => !o && !pending && setDraft(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Invitar a {draft?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Enviaremos una invitación a {draft?.email} con el rol “{roleLabels[role]}”. Tendrá 72 horas para crear su
              contraseña y configurar su aplicación de autenticación.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                send();
              }}
            >
              {pending ? "Enviando…" : "Enviar invitación"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}
