"use client";

import { useRouter } from "next/navigation";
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
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { deleteTicket, reissueLink } from "@/server/staff-actions";

/** "Reenviar enlace": revokes every earlier link and emails a new one, after a confirmation. */
export function ReissueLinkButton({ number }: { number: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const r = await reissueLink(number).catch(() => null);
      setOpen(false);
      if (r?.ok && r.mailed) toast.success("Enviamos un enlace nuevo a la persona.");
      else if (r?.ok) toast.error("Los enlaces anteriores ya no funcionan, pero no se pudo enviar el correo. Intenta de nuevo.");
      else toast.error("No se pudo reenviar el enlace. Intenta de nuevo.");
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
      <DialogTrigger asChild>
        <Button variant="outline">Reenviar enlace</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>¿Reenviar el enlace del caso {number}?</DialogTitle>
          <DialogDescription>
            Enviaremos un enlace nuevo al correo de la persona. Los enlaces anteriores dejarán de funcionar.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={pending}>
              Cancelar
            </Button>
          </DialogClose>
          <Button onClick={confirm} disabled={pending}>
            {pending ? "Enviando…" : "Reenviar enlace"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Eliminar caso": deletes the ticket and everything in it, after a destructive confirmation. */
export function DeleteTicketButton({ number }: { number: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const r = await deleteTicket(number).catch(() => null);
      if (r?.ok) {
        toast.success(`Eliminamos el caso ${number}.`);
        router.push("/inbox");
      } else {
        setOpen(false);
        toast.error("No se pudo eliminar el caso. Intenta de nuevo.");
      }
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
      <AlertDialogTrigger asChild>
        <Button variant="destructive">Eliminar caso</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Eliminar el caso {number}?</AlertDialogTitle>
          <AlertDialogDescription>
            Se borrarán el caso, sus mensajes y sus enlaces. Esta acción no se puede deshacer.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(e) => {
              // Keep the dialog open until the action answers.
              e.preventDefault();
              confirm();
            }}
          >
            {pending ? "Eliminando…" : "Eliminar caso"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
