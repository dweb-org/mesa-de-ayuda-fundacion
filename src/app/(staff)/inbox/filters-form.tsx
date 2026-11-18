"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  SENDER_KIND_LABELS,
  SENDER_KIND_VALUES,
  SOURCE_LABELS,
  SOURCE_VALUES,
  STATUS_LABELS,
  TICKET_STATUSES,
} from "@/lib/ticket-labels";

const ALL = "all";

function FilterSelect({
  id,
  name,
  label,
  value,
  options,
}: {
  id: string;
  name: string;
  label: string;
  value: string | undefined;
  options: readonly (readonly [string, string])[];
}) {
  return (
    <div className="flex min-w-44 flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select name={name} defaultValue={value ?? ALL}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Todos</SelectItem>
          {options.map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Search and filters as a GET form, so the URL holds the view. "Todos" ("all") is read as no filter. */
export function FiltersForm(props: { q: string; status?: string; source?: string; kind?: string }) {
  return (
    <form
      method="get"
      action="/inbox"
      role="search"
      className="flex flex-col gap-4 lg:flex-row lg:items-end"
    >
      <div className="flex flex-1 flex-col gap-2">
        <Label htmlFor="q">Buscar por número o asunto</Label>
        <Input id="q" name="q" type="search" maxLength={150} defaultValue={props.q} placeholder="SOP-000123" />
      </div>
      <FilterSelect
        id="status"
        name="status"
        label="Estado"
        value={props.status}
        options={TICKET_STATUSES.map((s) => [s, STATUS_LABELS[s]] as const)}
      />
      <FilterSelect
        id="source"
        name="source"
        label="Origen"
        value={props.source}
        options={SOURCE_VALUES.map((s) => [s, SOURCE_LABELS[s]] as const)}
      />
      <FilterSelect
        id="kind"
        name="kind"
        label="Tipo de remitente"
        value={props.kind}
        options={SENDER_KIND_VALUES.map((k) => [k, SENDER_KIND_LABELS[k]] as const)}
      />
      <div className="flex gap-2">
        <Button type="submit">Filtrar</Button>
        <Button asChild variant="outline">
          <Link href="/inbox">Limpiar</Link>
        </Button>
      </div>
    </form>
  );
}
