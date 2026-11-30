"use client";

import { useActionState, useEffect, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { redeemAccountLink, type LinkState } from "@/server/account-actions";

const initial: LinkState = { error: null };

/** The fragment as first read on this page load (it is removed right after). */
let fragment: string | undefined;
const readFragment = () => (fragment ??= window.location.hash.slice(1));
/** On the server (and while hydrating) there is no fragment yet. */
const SERVER = "\u0000";
const noSubscribe = () => () => {};

/**
 * Reads `t` and `tipo` from the URL fragment once, then removes the fragment
 * from the address bar and the history entry (history.replaceState), so the
 * token is not kept there. Only the "Continuar" button posts it.
 */
export function LinkForm() {
  const raw = useSyncExternalStore(noSubscribe, readFragment, () => SERVER);
  const [state, action, pending] = useActionState(redeemAccountLink, initial);

  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  if (raw === SERVER) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Cargando…
      </p>
    );
  }
  const params = new URLSearchParams(raw);
  const t = params.get("t");
  const tipo = params.get("tipo");
  if (!t || !tipo) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Este enlace no está completo. Ábrelo de nuevo desde el correo.
      </p>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="t" value={t} />
      <input type="hidden" name="tipo" value={tipo} />
      <p role="alert" className="min-h-5 text-sm text-destructive">
        {state.error}
      </p>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Un momento…" : "Continuar"}
      </Button>
    </form>
  );
}
