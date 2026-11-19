"use client";
// The sender's case, loaded in the browser: the token is read from the URL
// fragment (#k=…) and posted in the request body, never put in a URL. The URL
// is left as it is, so the link keeps working. Every message is rendered as
// text (React escapes it); the page never shows the email, the full name or an
// internal note, because the server never sends them.
//
// Photo attachments (addendum §5.3, §5.5), only while the server reports
// attachmentsEnabled: the picker ("Adjuntar imágenes") asks for upload slots
// with a Turnstile token, PUTs each file straight to its one-time Storage URL,
// then asks the server to check them; the reply sends the ready ids. Images
// are shown only as <img> with their alt text, from 60-second signed URLs.
import Script from "next/script";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AttachmentGallery } from "@/components/attachment-dialog";
import { StatusBadge } from "@/components/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  altText,
  checkChosenFiles,
  isHeicFile,
  PICKER_COPY,
  pickerAccept,
  pickerHint,
  uploadType,
} from "@/lib/attachment-picker";
import { afterQuietReload } from "@/lib/case-reload";
import { formatDate } from "@/lib/format";
import { REQUESTER_REPLY_MAX, REQUESTER_STATUS, type TicketStatus } from "@/lib/ticket-labels";
import { cn } from "@/lib/utils";

type CaseImage = { id: string; url: string; width: number; height: number };

type CaseData = {
  subject: string;
  status: TicketStatus;
  firstName: string;
  attachmentsEnabled: boolean;
  heicEnabled: boolean;
  messages: { author: "staff" | "requester"; body: string; created_at: string; attachments: CaseImage[] }[];
};

type Load =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "busy" }
  | { kind: "error" }
  // `at`: when the case (and its 60-second image URLs) arrived.
  | { kind: "ready"; data: CaseData; at: number };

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
    if (res.status === 200) return { kind: "ready", data: (await res.json()) as CaseData, at: Date.now() };
    if (res.status === 404) return { kind: "invalid" };
    if (res.status === 429) return { kind: "busy" };
    return { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

/** Image URLs older than this are refreshed before the full-size view opens (they last 60 s). */
const IMAGE_URL_FRESH_MS = 45_000;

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
              {/* An image-only reply has an empty body: show its images, no empty text. */}
              {m.body ? <p className="text-base/6 break-words whitespace-pre-wrap">{m.body}</p> : null}
              {data.attachmentsEnabled && m.attachments.length > 0 ? (
                <AttachmentGallery
                  images={m.attachments}
                  className="flex flex-wrap gap-2 pt-1"
                  onOpen={() => {
                    if (Date.now() - load.at > IMAGE_URL_FRESH_MS) fetchCase(true);
                  }}
                />
              ) : null}
            </li>
          ))}
        </ol>
      </section>

      {data.status === "closed" ? (
        <ClosedNotice />
      ) : (
        <ReplyForm
          number={number}
          attachmentsEnabled={data.attachmentsEnabled}
          heicEnabled={data.heicEnabled}
          onSent={() => fetchCase(true)}
          onInvalid={() => setLoad({ kind: "invalid" })}
          onClosed={() => setLoad({ ...load, data: { ...data, status: "closed" } })}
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

/** One image chosen for the reply. Only `id` (once ready) is ever sent with the reply. */
type Picked = {
  key: number;
  /** A local blob: URL for the preview (revoked when the image is removed). */
  preview: string;
  /** The preview could not be shown (HEIC outside Safari, or a broken file): a neutral placeholder. */
  previewFailed: boolean;
  id: string | null;
  state: "uploading" | "checking" | "ready" | "failed";
  progress: number;
};

type SlotResponse = { slots: { id: string; uploadUrl: string }[] };
type ConfirmResponse = { ready: string[]; rejected: string[] };

/**
 * PUTs one file to its one-time signed Storage URL, reporting progress. No
 * cookies and no referrer (the case page sends none); true when stored.
 */
function putFile(url: string, file: File, onProgress: (percent: number) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("content-type", uploadType(file));
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = () => resolve(false);
    xhr.onabort = () => resolve(false);
    xhr.send(file);
  });
}

/** Safari (desktop or iOS) is the only browser that shows a HEIC preview. */
function isSafari(): boolean {
  const ua = navigator.userAgent;
  return /Safari\//.test(ua) && !/Chrome\/|Chromium\/|CriOS\/|FxiOS\/|Edg\//.test(ua);
}

function ReplyForm({
  number,
  attachmentsEnabled,
  heicEnabled,
  onSent,
  onInvalid,
  onClosed,
}: {
  number: string;
  attachmentsEnabled: boolean;
  heicEnabled: boolean;
  onSent: () => void;
  onInvalid: () => void;
  onClosed: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [scriptReady, setScriptReady] = useState(false);
  const [images, setImages] = useState<Picked[]>([]);
  const widgetBox = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const nextKey = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  const tooLong = text.length > REQUESTER_REPLY_MAX;
  const readyIds = images.flatMap((i) => (i.state === "ready" && i.id ? [i.id] : []));
  const busy = images.some((i) => i.state === "uploading" || i.state === "checking");
  const chosen = images.filter((i) => i.state !== "failed").length;
  // Owner, 2026-11-18: text or at least one ready image.
  const canSend = text.trim().length > 0 || readyIds.length > 0;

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

  // Revoke every preview URL when the form goes away.
  const previews = useRef<Set<string>>(new Set());
  useEffect(() => {
    const urls = previews.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, []);

  function resetCaptcha() {
    setCaptcha(null);
    if (widgetId.current) window.turnstile?.reset(widgetId.current);
  }

  const update = (key: number, change: Partial<Picked>) =>
    setImages((list) => list.map((i) => (i.key === key ? { ...i, ...change } : i)));

  function removeImage(key: number) {
    setImages((list) => {
      const gone = list.find((i) => i.key === key);
      if (gone) {
        URL.revokeObjectURL(gone.preview);
        previews.current.delete(gone.preview);
      }
      return list.filter((i) => i.key !== key);
    });
  }

  function dropAll(keys: number[]) {
    for (const key of keys) removeImage(key);
  }

  async function pickFiles(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (fileInput.current) fileInput.current.value = "";
    if (files.length === 0 || busy) return;
    if (!captcha) {
      setResult({ ok: false, text: "Completa la verificación antes de adjuntar imágenes." });
      return;
    }
    const check = checkChosenFiles(files, chosen, { heic: heicEnabled });
    const notes: string[] = [];
    if (check.refused.length > 0) notes.push(`${PICKER_COPY.refused}.`);
    if (check.overLimit) notes.push(`${PICKER_COPY.overLimit}.`);
    if (check.accepted.length === 0) {
      setResult({ ok: false, text: notes.join(" ") });
      return;
    }

    const accepted = check.accepted.map((index) => files[index]);
    const added: Picked[] = accepted.map((file) => {
      const preview = URL.createObjectURL(file);
      previews.current.add(preview);
      return {
        key: nextKey.current++,
        preview,
        // Only Safari shows HEIC. Elsewhere it is a placeholder; no decoder is sent to the browser.
        previewFailed: isHeicFile(file) && !isSafari(),
        id: null,
        state: "uploading",
        progress: 0,
      };
    });
    const keys = added.map((p) => p.key);
    setImages((current) => [...current, ...added]);
    setResult({ ok: true, text: [...notes, accepted.length === 1 ? "Subiendo la imagen…" : "Subiendo las imágenes…"].join(" ") });

    const token = fragmentToken();
    let slots: SlotResponse["slots"];
    try {
      const res = await postJson("/api/case/attachments", {
        number,
        token,
        count: accepted.length,
        turnstileToken: captcha,
      });
      if (res.status === 200) {
        slots = ((await res.json()) as SlotResponse).slots;
      } else {
        dropAll(keys);
        if (res.status === 404) return onInvalid();
        const error = res.status === 409 || res.status === 422 ? ((await res.json()) as { error?: string }).error : null;
        if (error === "closed") return onClosed();
        setResult({
          ok: false,
          text:
            error === "limit"
              ? `${PICKER_COPY.overLimit}.`
              : error === "turnstile"
                ? "No pudimos completar la verificación. Hazla de nuevo e intenta otra vez."
                : res.status === 429
                  ? "Espera un momento antes de volver a adjuntar imágenes."
                  : "No pudimos subir las imágenes. Intenta de nuevo.",
        });
        return;
      }
    } catch {
      dropAll(keys);
      setResult({ ok: false, text: "No pudimos subir las imágenes. Intenta de nuevo." });
      return;
    } finally {
      // A Turnstile token is good for one check only; the reply needs a fresh one.
      resetCaptcha();
    }

    const uploaded: string[] = [];
    await Promise.all(
      slots.map(async (slot, i) => {
        const key = keys[i];
        update(key, { id: slot.id });
        const ok = await putFile(slot.uploadUrl, accepted[i], (progress) => update(key, { progress }));
        if (ok) {
          uploaded.push(slot.id);
          update(key, { state: "checking", progress: 100 });
        } else {
          update(key, { state: "failed" });
        }
      }),
    );

    let confirmed: ConfirmResponse = { ready: [], rejected: uploaded };
    if (uploaded.length > 0) {
      try {
        const res = await postJson("/api/case/attachments/confirm", { number, token, ids: uploaded });
        if (res.status === 200) confirmed = (await res.json()) as ConfirmResponse;
        else if (res.status === 404) return onInvalid();
      } catch {
        // Reported below as not usable.
      }
    }
    const ready = new Set(confirmed.ready);
    setImages((list) =>
      list.map((p) =>
        keys.includes(p.key) && p.state !== "failed"
          ? { ...p, state: p.id && ready.has(p.id) ? "ready" : "failed" }
          : p,
      ),
    );
    const failedCount = keys.length - ready.size;
    setResult(
      failedCount > 0
        ? { ok: false, text: `${PICKER_COPY.refused}. Quítala y elige otra.` }
        : { ok: true, text: ready.size === 1 ? "Imagen lista para enviar." : "Imágenes listas para enviar." },
    );
  }

  async function send() {
    if (sending || busy) return;
    if (!canSend) {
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
        ...(readyIds.length > 0 ? { attachmentIds: readyIds } : {}),
      });
      if (res.status === 200) {
        setText("");
        dropAll(images.map((i) => i.key));
        setResult({ ok: true, text: "Respuesta enviada. Te avisaremos por correo cuando haya una respuesta." });
        onSent();
      } else if (res.status === 404) {
        onInvalid();
      } else if (res.status === 409) {
        onClosed();
      } else if (res.status === 429) {
        setResult({ ok: false, text: "Espera un momento antes de volver a enviar." });
      } else if (res.status === 422) {
        const body = (await res.json()) as { error?: string; fields?: string[] };
        setResult({
          ok: false,
          text:
            body.error === "turnstile"
              ? "No pudimos completar la verificación. Hazla de nuevo e intenta otra vez."
              : body.fields?.includes("attachmentIds")
                ? `${PICKER_COPY.refused}. Quita las imágenes y elígelas de nuevo.`
                : "No se pudo enviar. Tu texto sigue aquí; intenta de nuevo.",
        });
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

  const pickerDisabled = !captcha || busy || sending || chosen >= 3;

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

        {attachmentsEnabled ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col items-start gap-1">
              {/* A real file input, visually hidden but focusable: Enter or Space opens the picker. */}
              <input
                ref={fileInput}
                id="case-attach"
                type="file"
                accept={pickerAccept(heicEnabled)}
                multiple
                className="peer sr-only"
                disabled={pickerDisabled}
                aria-describedby="case-attach-hint"
                onChange={(e) => void pickFiles(e.target.files)}
              />
              <label
                htmlFor="case-attach"
                className={cn(
                  buttonVariants({ variant: "outline" }),
                  "h-11 cursor-pointer px-4 text-base peer-focus-visible:border-ring peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
                )}
              >
                {PICKER_COPY.button}
              </label>
              <p id="case-attach-hint" className="text-sm text-muted-foreground">
                {pickerHint(heicEnabled)}
                {chosen >= 3
                  ? ` · ${PICKER_COPY.overLimit}.`
                  : !captcha
                    ? " · Completa la verificación para adjuntar."
                    : ""}
              </p>
            </div>
            {images.length > 0 ? (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Imágenes elegidas">
                {images.map((image, i) => {
                  const alt = altText(i, images.length);
                  return (
                    <li key={image.key} className="flex flex-col gap-2 rounded-lg border border-border p-2">
                      <div className="aspect-square overflow-hidden rounded-md bg-muted">
                        {image.previewFailed ? (
                          <span role="img" aria-label={alt} className="block size-full bg-muted" />
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element -- a local blob: preview
                          <img
                            src={image.preview}
                            alt={alt}
                            className="size-full object-cover"
                            onError={() => update(image.key, { previewFailed: true })}
                          />
                        )}
                      </div>
                      {image.state === "uploading" ? (
                        <progress max={100} value={image.progress} aria-label={`Subiendo: ${alt}`} className="h-2 w-full" />
                      ) : null}
                      <p className={cn("text-sm", image.state === "failed" ? "text-destructive" : "text-muted-foreground")}>
                        {image.state === "uploading"
                          ? "Subiendo…"
                          : image.state === "checking"
                            ? "Revisando…"
                            : image.state === "ready"
                              ? "Lista"
                              : PICKER_COPY.refused}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-10 text-base"
                        onClick={() => removeImage(image.key)}
                        aria-label={`${PICKER_COPY.remove}: ${alt}`}
                      >
                        {PICKER_COPY.remove}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        ) : null}

        {SITE_KEY ? (
          <>
            <Script src={TURNSTILE_SCRIPT} strategy="afterInteractive" onReady={() => setScriptReady(true)} />
            <div ref={widgetBox} className="min-h-[65px]" aria-label="Verificación" />
          </>
        ) : (
          <p className="text-sm text-destructive">La verificación no está disponible en este momento.</p>
        )}

        <Button
          type="submit"
          className="h-12 w-full text-base"
          disabled={sending || busy || !SITE_KEY || (attachmentsEnabled && !canSend)}
        >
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
