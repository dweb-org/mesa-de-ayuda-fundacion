import type { SupabaseClient } from "@supabase/supabase-js";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { MailFailedBadge, StatusBadge } from "@/components/status-badge";
import { StaffShell } from "@/components/staff-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAge, formatDate } from "@/lib/format";
import {
  SENDER_KIND_LABELS,
  SOURCE_LABELS,
  TICKET_STATUSES,
  type TicketStatus,
} from "@/lib/ticket-labels";
import { signOut } from "@/server/auth-actions";
import { requireStaffSession } from "@/server/staff-pages";
import { INBOX_PAGE_SIZE, InboxFilters, listTickets, statusCounts } from "@/server/staff-queries";
import { FiltersForm } from "./filters-form";

export const metadata: Metadata = { title: "Casos · Mesa de ayuda" };

function inboxHref(f: InboxFilters, change: Partial<InboxFilters> = {}): string {
  const next = { ...f, ...change };
  const params = new URLSearchParams();
  if (next.status) params.set("status", next.status);
  if (next.source) params.set("source", next.source);
  if (next.kind) params.set("kind", next.kind);
  if (next.q) params.set("q", next.q);
  if (next.page > 1) params.set("page", String(next.page));
  const qs = params.toString();
  return qs ? `/inbox?${qs}` : "/inbox";
}

const heading = <h1 className="text-3xl/9 font-semibold">Casos</h1>;

// The shell needs the caller's role (the Equipo link), so it renders with the
// content; while that loads, the fallback shows it without admin links.
export default function InboxPage({ searchParams }: PageProps<"/inbox">) {
  return (
    <Suspense
      fallback={
        <StaffShell role={null} signOutAction={signOut}>
          {heading}
          <InboxSkeleton />
        </StaffShell>
      }
    >
      <InboxContent searchParams={searchParams} />
    </Suspense>
  );
}

function InboxSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <p className="sr-only" role="status">
        Cargando casos…
      </p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {TICKET_STATUSES.map((s) => (
          <Skeleton key={s} className="h-20" />
        ))}
      </div>
      <Skeleton className="h-24" />
      <div className="flex flex-col gap-2">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-10" />
        ))}
      </div>
    </div>
  );
}

async function InboxContent({ searchParams }: { searchParams: PageProps<"/inbox">["searchParams"] }) {
  const { session, role } = await requireStaffSession();
  const filters = InboxFilters.parse(await searchParams);
  return (
    <StaffShell role={role} signOutAction={signOut}>
      {heading}
      <InboxBody session={session} filters={filters} />
    </StaffShell>
  );
}

async function InboxBody({ session, filters }: { session: SupabaseClient; filters: InboxFilters }) {
  let counts: Record<TicketStatus, number>;
  let list: Awaited<ReturnType<typeof listTickets>>;
  try {
    [counts, list] = await Promise.all([statusCounts(session), listTickets(session, filters)]);
  } catch {
    console.error("inbox: tickets could not be loaded");
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl bg-card p-6">
        <p>Ocurrió un error al cargar los casos. Intenta de nuevo.</p>
        <Button asChild>
          <Link href={inboxHref(filters)}>Actualizar</Link>
        </Button>
      </div>
    );
  }

  const now = new Date();
  const pages = Math.max(1, Math.ceil(list.total / INBOX_PAGE_SIZE));
  return (
    <>
      <section aria-label="Casos por estado" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {TICKET_STATUSES.map((s) => (
          <Link
            key={s}
            href={inboxHref(filters, { status: s, page: 1 })}
            aria-current={filters.status === s ? "true" : undefined}
            className="group rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring"
          >
            <Card className="h-full group-aria-[current=true]:ring-2 group-aria-[current=true]:ring-primary" size="sm">
              <CardContent className="flex flex-col gap-2">
                <StatusBadge status={s} />
                <span className="text-2xl/8 font-semibold">{counts[s]}</span>
              </CardContent>
            </Card>
          </Link>
        ))}
      </section>

      <Card>
        <CardContent>
          <FiltersForm
            key={inboxHref(filters)}
            q={filters.q ?? ""}
            status={filters.status}
            source={filters.source}
            kind={filters.kind}
          />
        </CardContent>
      </Card>

      {list.rows.length === 0 ? (
        <p role="status" className="rounded-xl bg-card p-6">
          No hay casos con estos filtros.
        </p>
      ) : (
        <Card className="py-0">
          <Table>
            <TableCaption className="sr-only">Casos, con la actividad más reciente primero</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Número</TableHead>
                <TableHead>Asunto</TableHead>
                <TableHead>Origen</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead>Antigüedad</TableHead>
                <TableHead>
                  <span className="sr-only">Avisos</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((t) => (
                <TableRow key={t.number}>
                  <TableCell className="font-medium">
                    <Link href={`/tickets/${t.number}`} className="text-primary underline-offset-4 hover:underline">
                      {t.number}
                    </Link>
                  </TableCell>
                  <TableCell className="max-w-80 truncate">{t.subject}</TableCell>
                  <TableCell>{SOURCE_LABELS[t.source]}</TableCell>
                  <TableCell>{SENDER_KIND_LABELS[t.sender_kind]}</TableCell>
                  <TableCell>
                    <StatusBadge status={t.status} />
                  </TableCell>
                  <TableCell>
                    <time dateTime={t.created_at} title={formatDate(t.created_at)}>
                      {formatAge(t.created_at, now)}
                    </time>
                  </TableCell>
                  <TableCell>{t.notify_failed_at ? <MailFailedBadge /> : null}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {list.total > INBOX_PAGE_SIZE ? (
        <nav aria-label="Paginación" className="flex items-center justify-between gap-4">
          {filters.page > 1 ? (
            <Button asChild variant="outline">
              <Link href={inboxHref(filters, { page: filters.page - 1 })}>Anterior</Link>
            </Button>
          ) : (
            <span />
          )}
          <p className="text-sm text-muted-foreground">
            Página {Math.min(filters.page, pages)} de {pages}
          </p>
          {filters.page < pages ? (
            <Button asChild variant="outline">
              <Link href={inboxHref(filters, { page: filters.page + 1 })}>Siguiente</Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </>
  );
}
