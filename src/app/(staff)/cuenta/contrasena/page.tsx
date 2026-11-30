// Setting a password (spec §5.5, TASK-021): an invited person right after
// their email link, or a member resetting it right after the two-factor code
// (passwordAccess, ruling R27). A member with a factor who has not entered
// the code yet goes to the code step first; anyone else is signed out and
// sent to /login. The action checks again (account-actions.ts).
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { passwordAccess } from "@/server/account-links";
import { endSession } from "@/server/mfa-limit";
import { getSupabaseSession } from "@/server/supabase-server";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Contraseña · Mesa de ayuda" };

export default function PasswordPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl/8 font-semibold">Elige tu contraseña</h1>
          </CardTitle>
          <CardDescription>Usa al menos 12 caracteres. Una frase larga es fácil de recordar.</CardDescription>
        </CardHeader>
        <CardContent>
          <Suspense
            fallback={
              <p role="status" className="text-sm text-muted-foreground">
                Cargando…
              </p>
            }
          >
            <PasswordStep />
          </Suspense>
        </CardContent>
      </Card>
    </main>
  );
}

async function PasswordStep() {
  const session = await getSupabaseSession();
  const access = await passwordAccess(session);
  if (access === null) {
    await endSession(session);
    redirect("/login");
  }
  if (access === "code") redirect("/cuenta/segundo-factor?siguiente=contrasena");
  if (access === "stale") redirect("/inbox");
  return <PasswordForm />;
}
