"use client";

import { useActionState, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setPassword, type PasswordState } from "@/server/account-actions";

const initial: PasswordState = { error: null };

export function PasswordForm() {
  const [state, action, pending] = useActionState(setPassword, initial);
  const [mismatch, setMismatch] = useState(false);
  const error = mismatch ? "Las contraseñas no coinciden." : state.error;

  // The repeat field is checked here only; the server receives `password`.
  function check(event: FormEvent<HTMLFormElement>) {
    const data = new FormData(event.currentTarget);
    const differ = data.get("password") !== data.get("repeat");
    setMismatch(differ);
    if (differ) event.preventDefault();
  }

  return (
    <form action={action} onSubmit={check} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="password">Contraseña nueva</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={1024}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "password-error" : undefined}
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="repeat">Repite la contraseña</Label>
        <Input
          id="repeat"
          name="repeat"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={1024}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "password-error" : undefined}
        />
      </div>
      <p id="password-error" role="alert" className="min-h-5 text-sm text-destructive">
        {error}
      </p>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Guardando…" : "Guardar contraseña"}
      </Button>
    </form>
  );
}
