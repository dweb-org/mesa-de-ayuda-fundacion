// Equipo (spec §5.3, TASK-022): admin only. A lector is sent to /inbox and
// anyone else to /login (requireAdminSession). The table and the invite form;
// every action checks the admin role again on the server (team.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { StaffShell } from "@/components/staff-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { signOut } from "@/server/auth-actions";
import { requireAdminSession } from "@/server/staff-pages";
import { listTeam, type TeamMember } from "@/server/team";
import { InviteForm } from "./invite-form";
import { MemberActions } from "./member-actions";

export const metadata: Metadata = { title: "Equipo · Mesa de ayuda" };

const heading = <h1 className="text-3xl/9 font-semibold">Equipo</h1>;

const ROLE_LABELS: Record<TeamMember["role"], string> = {
  admin: "Administración",
  lector: "Lectura y notas",
};

const STATE_LABELS: Record<TeamMember["state"], string> = {
  invited: "Invitación pendiente",
  active: "Activa",
  removed: "Sin acceso",
};

const STATE_VARIANTS: Record<TeamMember["state"], "secondary" | "default" | "destructive"> = {
  invited: "secondary",
  active: "default",
  removed: "destructive",
};

export default function TeamPage() {
  return (
    <Suspense
      fallback={
        <StaffShell role={null} signOutAction={signOut}>
          {heading}
          <TeamSkeleton />
        </StaffShell>
      }
    >
      <TeamContent />
    </Suspense>
  );
}

function TeamSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <p className="sr-only" role="status">
        Cargando el equipo…
      </p>
      <Skeleton className="h-40" />
      <div className="flex flex-col gap-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-10" />
        ))}
      </div>
    </div>
  );
}

async function TeamContent() {
  const { session, userId } = await requireAdminSession();
  return (
    <StaffShell role="admin" signOutAction={signOut}>
      {heading}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-xl/7 font-semibold">Invitar</h2>
          </CardTitle>
          <CardDescription>
            “Lectura y notas” puede ver los casos y agregar notas internas. “Administración” puede además responder,
            cambiar estados y gestionar el equipo.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <InviteForm roleLabels={ROLE_LABELS} />
        </CardContent>
      </Card>
      <TeamTable session={session} self={userId} />
    </StaffShell>
  );
}

async function TeamTable({ session, self }: { session: SupabaseClient; self: string }) {
  let members: TeamMember[] | null;
  try {
    members = await listTeam(session);
  } catch {
    console.error("team: members could not be loaded");
    members = null;
  }
  if (!members) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl bg-card p-6">
        <p>Ocurrió un error al cargar el equipo. Intenta de nuevo.</p>
        <Button asChild>
          <Link href="/equipo">Actualizar</Link>
        </Button>
      </div>
    );
  }
  return (
    <Card className="py-0">
      <Table>
        <TableCaption className="sr-only">Personas del equipo</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Nombre</TableHead>
            <TableHead>Correo</TableHead>
            <TableHead>Rol</TableHead>
            <TableHead>Segundo factor</TableHead>
            <TableHead>Último ingreso</TableHead>
            <TableHead>Estado</TableHead>
            <TableHead>
              <span className="sr-only">Acciones</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((m) => (
            <TableRow key={m.userId}>
              <TableCell className="font-medium">
                {m.name}
                {m.userId === self ? <span className="text-muted-foreground"> (tú)</span> : null}
              </TableCell>
              <TableCell className="max-w-64 truncate">{m.email}</TableCell>
              <TableCell>{ROLE_LABELS[m.role]}</TableCell>
              <TableCell>{m.hasFactor ? "Configurado" : "Sin configurar"}</TableCell>
              <TableCell>
                {m.lastSignInAt ? <time dateTime={m.lastSignInAt}>{formatDate(m.lastSignInAt)}</time> : "Nunca"}
              </TableCell>
              <TableCell>
                <Badge variant={STATE_VARIANTS[m.state]}>{STATE_LABELS[m.state]}</Badge>
              </TableCell>
              <TableCell>
                {m.userId === self ? null : <MemberActions member={{ userId: m.userId, name: m.name, state: m.state }} />}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
