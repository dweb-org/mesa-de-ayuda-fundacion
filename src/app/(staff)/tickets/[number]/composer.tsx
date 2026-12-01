"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { STAFF_BODY_MAX, STATUS_LABELS, TICKET_STATUSES, type TicketStatus } from "@/lib/ticket-labels";
import { staffReply } from "@/server/staff-actions";

type Mode = "reply" | "note";

/**
 * Reply or internal note, 1–5000 characters. On failure the text stays.
 * Without canReply (a lector) it offers internal notes only, with no status;
 * the server refuses anything else from a lector anyway.
 */
export function Composer({ number, canReply }: { number: string; canReply: boolean }) {
  const [chosen, setMode] = useState<Mode>("reply");
  const mode: Mode = canReply ? chosen : "note";
  const [texts, setTexts] = useState<Record<Mode, string>>({ reply: "", note: "" });
  const [status, setStatus] = useState<TicketStatus>("waiting_on_requester");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const body = texts[mode];
  const tooLong = body.length > STAFF_BODY_MAX;
  const empty = body.trim().length === 0;

  function send() {
    const internal = mode === "note";
    setResult(null);
    startTransition(async () => {
      let text: string;
      let ok = false;
      try {
        const r = await staffReply(number, body, internal, internal ? undefined : status);
        ok = r.ok;
        if (r.ok && internal) text = "Nota guardada.";
        else if (r.ok && r.mailed) text = "Respuesta enviada.";
        else if (r.ok) text = "Respuesta guardada, pero no se pudo enviar el correo. Usa “Reenviar enlace”.";
        else if (r.error === "forbidden") text = "Tu sesión terminó. Vuelve a entrar; tu texto sigue aquí.";
        else text = "No se pudo enviar. Tu texto sigue aquí; intenta de nuevo.";
      } catch {
        text = "No se pudo enviar. Tu texto sigue aquí; intenta de nuevo.";
      }
      setResult({ ok, text });
      if (ok) {
        setTexts((t) => ({ ...t, [mode]: "" }));
        toast.success(text);
      } else {
        toast.error(text);
      }
    });
  }

  const field = (m: Mode, label: string) => {
    const id = `composer-${m}`;
    const value = texts[m];
    return (
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Textarea
          id={id}
          value={value}
          onChange={(e) => setTexts((t) => ({ ...t, [m]: e.target.value }))}
          rows={6}
          aria-describedby={`${id}-count`}
          aria-invalid={value.length > STAFF_BODY_MAX ? true : undefined}
        />
        <p id={`${id}-count`} className={value.length > STAFF_BODY_MAX ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {value.length}/{STAFF_BODY_MAX}
          {value.length > STAFF_BODY_MAX ? " · El texto supera el máximo de caracteres." : ""}
        </p>
      </div>
    );
  };

  return (
    <Card>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!pending && !empty && !tooLong) send();
          }}
          className="flex flex-col gap-4"
        >
          {canReply ? (
            <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
              <TabsList>
                <TabsTrigger value="reply">Respuesta</TabsTrigger>
                <TabsTrigger value="note">Nota interna</TabsTrigger>
              </TabsList>
              <TabsContent value="reply" className="flex flex-col gap-4 pt-2">
                {field("reply", "Respuesta para la persona")}
                <div className="flex flex-col gap-2 sm:w-72">
                  <Label htmlFor="composer-status">Enviar y dejar en…</Label>
                  <Select value={status} onValueChange={(v) => setStatus(v as TicketStatus)}>
                    <SelectTrigger id="composer-status" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TICKET_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {STATUS_LABELS[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </TabsContent>
              <TabsContent value="note" className="flex flex-col gap-4 pt-2">
                {field("note", "Nota interna (la persona no la ve)")}
              </TabsContent>
            </Tabs>
          ) : (
            field("note", "Nota interna (la persona no la ve)")
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="lg" disabled={pending || empty || tooLong}>
              {pending ? "Enviando…" : mode === "note" ? "Guardar nota" : "Enviar"}
            </Button>
            <p role="status" aria-live="polite" className={result && !result.ok ? "text-sm text-destructive" : "text-sm"}>
              {result?.text}
            </p>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
