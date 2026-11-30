// "¿Olvidaste tu contraseña?" (spec §5.5, TASK-021): email and Turnstile,
// always the same answer (requestPasswordReset).
import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ForgotForm } from "./forgot-form";

export const metadata: Metadata = { title: "Olvidé mi contraseña · Mesa de ayuda" };

export default function ForgotPasswordPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1 className="text-2xl/8 font-semibold">Restablecer la contraseña</h1>
          </CardTitle>
          <CardDescription>
            Escribe tu correo. Si corresponde a una cuenta, te enviaremos un enlace. Para usarlo necesitarás tu
            aplicación de autenticación.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ForgotForm />
          <Link href="/login" className="text-center text-sm underline underline-offset-4">
            Volver a entrar
          </Link>
        </CardContent>
      </Card>
    </main>
  );
}
