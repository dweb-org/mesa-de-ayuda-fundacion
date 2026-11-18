"use client";
// The sender's case, loaded in the browser: the token is read from the URL
// fragment (#k=…) and posted in the request body, never put in a URL. The URL
// is left as it is, so the link keeps working. Every message is rendered as
// text (React escapes it); the page never shows the email, the full name or an
// internal note, because the server never sends them.
import Script from "next/script";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { afterQuietReload } from "@/lib/case-reload";
import { formatDate } from "@/lib/format";
import { REQUESTER_REPLY_MAX, REQUESTER_STATUS, type TicketStatus } from "@/lib/ticket-labels";
import { cn } from "@/lib/utils";

type CaseData = {
  subject: string;
  status: TicketStatus;
  firstName: string;
  messages: { author: "staff" | "requester"; body: string; created_at: string }[];
};

type Load =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "busy" }
  | { kind: "error" }
  | { kind: "ready"; data: CaseData };

type Result = { ok: boolean; text: string } | null;

type Turnstile = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

export const CLOSED_TEXT =
  "Este caso está cerrado. Para una consulta nueva, abre un caso nuevo desde el sitio donde lo enviaste.";

/** The token from the URL fragment (#k=…), or "" when there is none. */
function fragmentToken(): string {
  return new URLSearchParams(window.location.hash.slice(1)).get("k") ?? "";
}

/** POSTs JSON to a case route. The URL never carries the token. */
function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
}

/** Loads the case for the number in the path and the token in the fragment. */
async function loadCase(number: string): Promise<Load> {
  const token = fragmentToken();
  if (!token) return { kind: "invalid" };
  try {
    const res = await postJson("/api/case", { number, token });
    if (res.status === 200) return { kind: "ready", data: (await res.json()) as CaseData };
    if (res.status === 404) return { kind: "invalid" };
    if (res.status === 429) return { kind: "busy" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

export function CaseLoading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <p className="sr-only" role="status">
        Cargando tu caso…
      </p>
      <Skeleton className="h-9 w-1/2" />
      <Skeleton className="h-5 w-1/3" />
      <Skeleton className="h-24" />
      <Skeleton className="h-24" />
      <Skeleton className="h-40" />
    </div>
  );
}

export function CaseView() {
  const { number } = useParams<{ number: string }>();
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  const fetchCase = useCallback(
    (quiet: boolean) => {
      if (!quiet) setLoad({ kind: "loading" });
      void loadCase(number).then((next) => setLoad((current) => (quiet ? afterQuietReload(current, next) : next)));
    },
    [number],
  );

  useEffect(() => {
    let live = true;
    let request = 0;
    // A fragment change does not reload the page: load the case again for the new token.
    const run = () => {
      const mine = ++request;
      void loadCase(number).then((next) => {
        if (live && mine === request) setLoad(next);
      });
    };
    run();
    const onHashChange = () => {
      setLoad({ kind: "loading" });
      run();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => {
      live = false;
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [number]);

  if (load.kind === "loading") return <CaseLoading />;
  if (load.kind === "invalid") return <InvalidLink />;
  if (load.kind === "busy" || load.kind === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-4 rounded-xl bg-card p-6">
        <p>
          {load.kind === "busy"
            ? "Espera un momento antes de volver a abrir tu caso."
            : "No pudimos cargar tu caso. Intenta de nuevo."}
        </p>
        <Button className="h-11 px-4 text-base" onClick={() => fetchCase(false)}>
          Intentar de nuevo
        </Button>
      </div>
    );
  }

  const { data } = load;
  const status = REQUESTER_STATUS[data.status];
  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="text-[2rem]/9 font-semibold break-words">
          {data.firstName ? `Hola, ${data.firstName}` : "Hola"}
        </h1>
        <p className="text-sm text-muted-foreground">Caso {number}</p>
        <h2 className="text-2xl/8 font-semibold break-words">{data.subject}</h2>
        <div className="flex flex-col items-start gap-2 pt-1">
          <StatusBadge status={data.status} label={status.label} />
          {data.status === "closed" ? null : <p className="text-base/6 text-muted-foreground">{status.detail}</p>}
        </div>
      </header>

      <section aria-labelledby="thread-title" className="flex flex-col gap-3">
        <h2 id="thread-title" className="sr-only">
          Conversación
        </h2>
        <ol className="flex flex-col gap-3">
          {data.messages.map((m, i) => (
            <li
              key={`${m.created_at}-${i}`}
              className={cn(
                "flex max-w-[90%] flex-col gap-1 rounded-xl border border-border p-3",
                m.author === "requester" ? "self-end bg-card" : "self-start bg-muted",
              )}
            >
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="font-semibold">{m.author === "requester" ? "Tú" : "Equipo de soporte"}</span>
                <time dateTime={m.created_at} className="text-muted-foreground">
                  {formatDate(m.created_at)}
                </time>
              </p>
              <p className="text-base/6 break-words whitespace-pre-wrap">{m.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {data.status === "closed" ? (
        <ClosedNotice />
      ) : (
        <ReplyForm
          number={number}
          onSent={() => fetchCase(true)}
          onInvalid={() => setLoad({ kind: "invalid" })}
          onClosed={() => setLoad({ kind: "ready", data: { ...data, status: "closed" } })}
        />
      )}
    </>
  );
}

function InvalidLink() {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-xl bg-card p-6">
      <h1 className="text-2xl/8 font-semibold">Enlace no válido</h1>
      <p className="text-base/6">
        Este enlace no abre ningún caso. Revisa que lo abriste completo, tal como llegó en el correo. Si te enviamos un
        enlace nuevo, usa ese: al reenviarlo, los anteriores dejan de funcionar.
      </p>
    </div>
  );
}

function ClosedNotice() {
  return (
    <div role="alert" className="rounded-xl bg-card p-6">
      <p className="text-base/6">{CLOSED_TEXT}</p>
    </div>
  );
}

function ReplyForm({
  number,
  onSent,
  onInvalid,
  onClosed,
}: {
  number: string;
  onSent: () => void;
  onInvalid: () => void;
  onClosed: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [scriptReady, setScriptReady] = useState(false);
  const widgetBox = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  const tooLong = text.length > REQUESTER_REPLY_MAX;

  useEffect(() => {
    const box = widgetBox.current;
    if (!scriptReady || !SITE_KEY || !box || !window.turnstile || widgetId.current) return;
    widgetId.current = window.turnstile.render(box, {
      sitekey: SITE_KEY,
      language: "es",
      theme: "auto",
      size: "flexible",
      callback: (token: string) => setCaptcha(token),
      "expired-callback": () => setCaptcha(null),
      "error-callback": () => setCaptcha(null),
    });
    return () => {
      if (widgetId.current) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [scriptReady]);

  function resetCaptcha() {
    setCaptcha(null);
    if (widgetId.current) window.turnstile?.reset(widgetId.current);
  }

  async function send() {
    if (sending) return;
    if (text.trim().length === 0) {
      setResult({ ok: false, text: "Escribe tu respuesta antes de enviarla." });
      return;
    }
    if (tooLong) {
      setResult({ ok: false, text: `Tu respuesta supera los ${REQUESTER_REPLY_MAX} caracteres.` });
      return;
    }
    if (!captcha) {
      setResult({ ok: false, text: "Completa la verificación antes de enviar." });
      return;
    }
    setSending(true);
    setResult(null);
    try {
      const res = await postJson("/api/case/reply", {
        number,
        token: fragmentToken(),
        body: text,
        turnstileToken: captcha,
      });
      if (res.status === 200) {
        setText("");
        setResult({ ok: true, text: "Respuesta enviada. Te avisaremos por correo cuando haya una respuesta." });
        onSent();
      } else if (res.status === 404) {
        onInvalid();
      } else if (res.status === 409) {
        onClosed();
      } else if (res.status === 429) {
        setResult({ ok: false, text: "Espera un momento antes de volver a enviar." });
      } else if (res.status === 422 && ((await res.json()) as { error?: string }).error === "turnstile") {
        setResult({ ok: false, text: "No pudimos completar la verificación. Hazla de nuevo e intenta otra vez." });
      } else {
        setResult({ ok: false, text: "No se pudo enviar. Tu texto sigue aquí; intenta de nuevo." });
      }
    } catch {
      setResult({ ok: false, text: "No se pudo enviar. Tu texto sigue aquí; intenta de nuevo." });
    } finally {
      setSending(false);
      // A Turnstile token is good for one check only.
      resetCaptcha();
    }
  }

  return (
    <section aria-labelledby="reply-title" className="flex flex-col gap-4 rounded-xl bg-card p-4">
      <h2 id="reply-title" className="text-lg/6 font-semibold">
        Responder
      </h2>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="case-reply" className="text-base">
            Tu respuesta
          </Label>
          <Textarea
            id="case-reply"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={6}
            className="min-h-32 bg-card text-base md:text-base"
            aria-describedby="case-reply-count"
            aria-invalid={tooLong ? true : undefined}
          />
          <p
            id="case-reply-count"
            className={cn("text-sm", tooLong ? "text-destructive" : "text-muted-foreground")}
          >
            {text.length}/{REQUESTER_REPLY_MAX}
            {tooLong ? " · El texto supera el máximo de caracteres." : ""}
          </p>
        </div>

        {SITE_KEY ? (
          <>
            <Script src={TURNSTILE_SCRIPT} strategy="afterInteractive" onReady={() => setScriptReady(true)} />
            <div ref={widgetBox} className="min-h-[65px]" aria-label="Verificación" />
          </>
        ) : (
          <p className="text-sm text-destructive">La verificación no está disponible en este momento.</p>
        )}

        <Button type="submit" className="h-12 w-full text-base" disabled={sending || !SITE_KEY}>
          {sending ? "Enviando…" : "Enviar respuesta"}
        </Button>
        <p
          role="status"
          aria-live="polite"
          className={cn("text-base/6", result && !result.ok ? "text-destructive" : "text-foreground")}
        >
          {result?.text}
        </p>
      </form>
    </section>
  );
}
