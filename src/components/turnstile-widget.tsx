"use client";
// Cloudflare Turnstile for a server-checked form (login, and the account
// pages). Loads the explicit-render script once, renders the widget with
// NEXT_PUBLIC_TURNSTILE_SITE_KEY and puts the token in the hidden input
// `cf-turnstile-response` of the surrounding form; the server action checks
// it with verifyTurnstile(). A token is single-use: the widget resets when
// `resetKey` changes (after each answer from the server). Same
// render/remove/reset pattern as the case page's reply box (CaseView.tsx).
import Script from "next/script";
import { useEffect, useRef, useState } from "react";

const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

export function TurnstileWidget({ resetKey }: { resetKey?: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const lastResetKey = useRef(resetKey);
  // The script may already be on the page (a client-side navigation back here).
  const [scriptReady, setScriptReady] = useState(() => typeof window !== "undefined" && !!window.turnstile);
  const [token, setToken] = useState("");

  useEffect(() => {
    const el = box.current;
    if (!scriptReady || !SITE_KEY || !el || !window.turnstile || widgetId.current) return;
    widgetId.current = window.turnstile.render(el, {
      sitekey: SITE_KEY,
      language: "es",
      theme: "auto",
      size: "flexible",
      // The token goes in our own hidden input below, not Turnstile's.
      "response-field": false,
      callback: (t: string) => setToken(t),
      "expired-callback": () => setToken(""),
      "error-callback": () => setToken(""),
    });
    return () => {
      if (widgetId.current) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [scriptReady]);

  // A new resetKey drops the used token at once (during render, so the next
  // submit never carries it) and gets the widget a new one.
  const [seenKey, setSeenKey] = useState(resetKey);
  if (!Object.is(seenKey, resetKey)) {
    setSeenKey(resetKey);
    setToken("");
  }
  useEffect(() => {
    if (Object.is(lastResetKey.current, resetKey)) return;
    lastResetKey.current = resetKey;
    if (widgetId.current) window.turnstile?.reset(widgetId.current);
  }, [resetKey]);

  if (!SITE_KEY) {
    return <p className="text-sm text-destructive">La verificación no está disponible en este momento.</p>;
  }
  return (
    <>
      <Script src={TURNSTILE_SCRIPT} strategy="afterInteractive" onReady={() => setScriptReady(true)} />
      <div ref={box} className="min-h-[65px]" aria-label="Verificación" />
      <input type="hidden" name="cf-turnstile-response" value={token} />
    </>
  );
}
