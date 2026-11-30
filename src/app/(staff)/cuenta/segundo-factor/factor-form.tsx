"use client";

import Image from "next/image";
import { useActionState, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmFactor, startFactorSetup, verifyCode, type FactorState } from "@/server/mfa-actions";

const initial: FactorState = { error: null };

/** The 6-digit code field shared by both forms. */
function CodeField({ error }: { error: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="code">Código de 6 dígitos</Label>
      <Input
        id="code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "code-error" : undefined}
      />
      <p id="code-error" role="alert" className="min-h-5 text-sm text-destructive">
        {error}
      </p>
    </div>
  );
}

/** Entering the code of an authenticator already set up. */
export function CodeForm({ siguiente }: { siguiente?: "contrasena" }) {
  const [state, action, pending] = useActionState(verifyCode, initial);
  return (
    <form action={action} className="flex flex-col gap-4">
      {siguiente ? <input type="hidden" name="siguiente" value={siguiente} /> : null}
      <CodeField error={state.error} />
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Verificando…" : "Verificar"}
      </Button>
    </form>
  );
}

type Setup = { qrSvg: string; secret: string; factorId: string };

/** Setting up the authenticator: QR code and secret, then one code to confirm. */
export function SetupForm() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [starting, startTransition] = useTransition();
  const [state, action, pending] = useActionState(confirmFactor, initial);

  function begin() {
    startTransition(async () => {
      const result = await startFactorSetup();
      if (result.ok) {
        setSetupError(null);
        setSetup({ qrSvg: result.qrSvg, secret: result.secret, factorId: result.factorId });
      } else {
        setSetupError(
          result.error === "forbidden"
            ? "No puedes configurar la verificación ahora. Vuelve a entrar o pide ayuda a quien administra la mesa."
            : "No pudimos empezar la configuración. Intenta de nuevo.",
        );
      }
    });
  }

  if (!setup) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          Para entrar necesitas una aplicación de autenticación en tu teléfono (por ejemplo, Google Authenticator o
          Microsoft Authenticator). Configúrala una sola vez.
        </p>
        <p role="alert" className="min-h-5 text-sm text-destructive">
          {setupError}
        </p>
        <Button type="button" size="lg" onClick={begin} disabled={starting}>
          {starting ? "Preparando…" : "Configurar la aplicación"}
        </Button>
      </div>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-4">
      <p className="text-sm">Escanea este código con la aplicación y escribe el código de 6 dígitos que te muestra.</p>
      {/* Shown as an image (data: URL), never inserted as markup. */}
      <Image
        src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qrSvg)}`}
        alt="Código QR para la aplicación de autenticación"
        width={200}
        height={200}
        unoptimized
        className="mx-auto rounded bg-white p-2"
      />
      <div className="flex flex-col gap-1 text-sm">
        <span>Si no puedes escanearlo, escribe esta clave en la aplicación:</span>
        <code className="break-all rounded bg-muted px-2 py-1 font-mono">{setup.secret}</code>
      </div>
      <input type="hidden" name="factorId" value={setup.factorId} />
      <CodeField error={state.error} />
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Verificando…" : "Confirmar"}
      </Button>
    </form>
  );
}
