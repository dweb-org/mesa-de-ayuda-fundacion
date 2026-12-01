import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Entrar · Mesa de ayuda" };

/** Shown after the session limits closed the session (spec §5.5, staff-pages.ts). */
const SESSION_ENDED = "Tu sesión se cerró por inactividad o por tiempo. Vuelve a entrar.";

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl/8 font-semibold">Mesa de ayuda</h1>
          </CardTitle>
          <CardDescription>Entra con tu correo y contraseña.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Suspense fallback={null}>
            <SessionNotice searchParams={searchParams} />
          </Suspense>
          <LoginForm />
        </CardContent>
      </Card>
    </main>
  );
}

/** The notice for `motivo=sesion` only; any other value shows nothing. */
async function SessionNotice({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const { motivo } = await searchParams;
  if (motivo !== "sesion") return null;
  return (
    <p role="status" className="rounded-lg bg-muted p-3 text-sm">
      {SESSION_ENDED}
    </p>
  );
}
