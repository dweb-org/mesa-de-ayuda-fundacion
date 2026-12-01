import type { SupabaseClient } from "@supabase/supabase-js";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { MailFailedBadge } from "@/components/status-badge";
import { StaffShell } from "@/components/staff-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { CATEGORY_LABELS, SENDER_KIND_LABELS, SOURCE_LABELS } from "@/lib/ticket-labels";
import { cn } from "@/lib/utils";
import { signOut } from "@/server/auth-actions";
import type { StaffRole } from "@/server/staff";
import { requireStaffSession } from "@/server/staff-pages";
import { getTicket, type TicketDetail } from "@/server/staff-queries";
import { AttachmentGrid } from "./attachment-grid";
import { Composer } from "./composer";
import { StatusSelect } from "./status-select";
import { DeleteTicketButton, ReissueLinkButton } from "./ticket-actions";

export const metadata: Metadata = { title: "Caso · Mesa de ayuda" };

const backLink = (
  <Link href="/inbox" className="text-sm text-primary underline-offset-4 hover:underline">
    ← Volver a los casos
  </Link>
);

// The shell and the controls depend on the caller's role, so they render with
// the content; while that loads, the fallback shows the shell without admin
// links. A lector sees a notes-only composer and no status or ticket actions;
// hiding them is not the control: every action checks the role (staff.ts).
export default function TicketPage({ params }: PageProps<"/tickets/[number]">) {
  return (
    <Suspense
      fallback={
        <StaffShell role={null} signOutAction={signOut}>
          {backLink}
          <TicketSkeleton />
        </StaffShell>
      }
    >
      <TicketContent params={params} />
    </Suspense>
  );
}

function TicketSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <p className="sr-only" role="status">
        Cargando el caso…
      </p>
      <Skeleton className="h-12 w-2/3" />
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex flex-col gap-3">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
          <Skeleton className="h-48" />
        </div>
        <Skeleton className="h-80" />
      </div>
    </div>
  );
}

async function TicketContent({ params }: { params: PageProps<"/tickets/[number]">["params"] }) {
  const { session, role } = await requireStaffSession();
  const { number } = await params;
  return (
    <StaffShell role={role} signOutAction={signOut}>
      {backLink}
      <TicketBody session={session} role={role} number={number} />
    </StaffShell>
  );
}

async function TicketBody({ session, role, number }: { session: SupabaseClient; role: StaffRole; number: string }) {
  const admin = role === "admin";
  let ticket: TicketDetail | null;
  try {
    ticket = await getTicket(session, number);
  } catch {
    console.error("ticket: could not be loaded");
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl bg-card p-6">
        <p>Ocurrió un error al cargar el caso. Intenta de nuevo.</p>
        <Button asChild>
          <Link href={`/tickets/${encodeURIComponent(number)}`}>Actualizar</Link>
        </Button>
      </div>
    );
  }
  if (!ticket) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-xl bg-card p-6">
        <h1 className="text-2xl/8 font-semibold">Caso no encontrado</h1>
        <p>No existe un caso con ese número, o fue eliminado.</p>
        <Button asChild>
          <Link href="/inbox">Volver a los casos</Link>
        </Button>
      </div>
    );
  }

  return (
    <>
      <header className="flex flex-col gap-4 rounded-xl bg-card p-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm text-muted-foreground">{ticket.number}</p>
          <h1 className="text-2xl/8 font-semibold break-words">{ticket.subject}</h1>
        </div>
        {/* Keyed by status so a refresh after a reply or status change remounts it with the new value. */}
        {admin ? <StatusSelect key={ticket.status} number={ticket.number} status={ticket.status} /> : null}
      </header>

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-label="Conversación" className="flex flex-col gap-3">
            {ticket.messages.map((m) => (
              <Card key={m.id} className={cn(m.internal && "bg-muted")}>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
                    <span>{m.author === "staff" ? (m.author_name ?? "Equipo") : ticket.contact_name}</span>
                    {m.internal ? <span className="rounded-md border border-border px-1.5">Nota interna</span> : null}
                    <time dateTime={m.created_at} className="font-normal text-muted-foreground">
                      {formatDate(m.created_at)}
                    </time>
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {/* An image-only reply has an empty body: show its images, no empty text. */}
                  {m.body ? <p className="text-base/6 break-words whitespace-pre-wrap">{m.body}</p> : null}
                  {/* getTicket lists no images while ATTACHMENTS_ENABLED is off. */}
                  {m.attachments.length > 0 ? (
                    <AttachmentGrid number={ticket.number} attachments={m.attachments} />
                  ) : null}
                </CardContent>
              </Card>
            ))}
          </section>
          <Composer number={ticket.number} canReply={admin} />
        </div>

        <aside aria-label="Datos del caso" className="flex flex-col gap-4">
          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="text-lg/6 font-semibold">Remitente</h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
                <Detail term="Nombre" value={ticket.contact_name} />
                <Detail term="Correo" value={ticket.contact_email} />
                <Detail term="Referencia" value={ticket.sender_ref} />
                <Detail term="Tipo" value={SENDER_KIND_LABELS[ticket.sender_kind]} />
                <Detail term="Origen" value={SOURCE_LABELS[ticket.source]} />
                <Detail term="Categoría" value={CATEGORY_LABELS[ticket.category] ?? ticket.category} />
                <Detail term="Creado" value={formatDate(ticket.created_at)} />
                <Detail term="Última actividad" value={formatDate(ticket.last_activity_at)} />
                {ticket.resolved_at ? <Detail term="Resuelto" value={formatDate(ticket.resolved_at)} /> : null}
                {ticket.closed_at ? <Detail term="Cerrado" value={formatDate(ticket.closed_at)} /> : null}
              </dl>
            </CardContent>
          </Card>
          {admin || ticket.notify_failed_at ? (
            <Card>
              <CardContent className="flex flex-col items-start gap-3">
                {ticket.notify_failed_at ? <MailFailedBadge /> : null}
                {admin ? (
                  <>
                    <ReissueLinkButton number={ticket.number} />
                    <DeleteTicketButton number={ticket.number} />
                  </>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
        </aside>
      </div>
    </>
  );
}

function Detail({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );
}
