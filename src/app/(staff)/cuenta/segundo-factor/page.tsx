// The two-factor step of the staff sign-in (spec §5.5, TASK-019): set up the
// authenticator (no factor that counts, setup window open) or enter the code.
// Anyone with no step open (not an active member, window closed, a factor
// set up outside the window), or whose browser holds no code-step proof for
// them (the login_pending cookie of a fresh password sign-in, ruling R24), is
// signed out and sent to /login. The actions check the step again
// (mfa-actions.ts); this page only picks the form.
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { codeStep, endSession } from "@/server/mfa-limit";
import { getSupabaseSession } from "@/server/supabase-server";
import { CodeForm, SetupForm } from "./factor-form";

export const metadata: Metadata = { title: "Segundo factor · Mesa de ayuda" };

export default function SecondFactorPage({ searchParams }: PageProps<"/cuenta/segundo-factor">) {
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl/8 font-semibold">Verificación en dos pasos</h1>
          </CardTitle>
          <CardDescription>Usa la aplicación de autenticación de tu teléfono.</CardDescription>
        </CardHeader>
        <CardContent>
          <Suspense
            fallback={
              <p role="status" className="text-sm text-muted-foreground">
                Cargando…
              </p>
            }
          >
            <FactorStep searchParams={searchParams} />
          </Suspense>
        </CardContent>
      </Card>
    </main>
  );
}

async function FactorStep({ searchParams }: { searchParams: PageProps<"/cuenta/segundo-factor">["searchParams"] }) {
  const session = await getSupabaseSession();
  const step = await codeStep(session);
  if (!step) {
    // A Server Component cannot clear cookies; the sign-out still ends the
    // session at Supabase, and the proxy drops the stale cookie.
    await endSession(session);
    redirect("/login");
  }
  if (step.step === "setup") return <SetupForm />;
  const { siguiente } = await searchParams;
  return <CodeForm siguiente={siguiente === "contrasena" ? "contrasena" : undefined} />;
}
