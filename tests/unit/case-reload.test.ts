import { describe, expect, it } from "vitest";
import { afterQuietReload } from "@/lib/case-reload";

type Load = { kind: "loading" } | { kind: "invalid" } | { kind: "busy" } | { kind: "error" } | { kind: "ready"; data: string };

describe("the quiet reload after a sent reply", () => {
  const shown: Load = { kind: "ready", data: "caso con 'Respuesta enviada'" };

  it("replaces the page with the reloaded case", () => {
    const next: Load = { kind: "ready", data: "caso con la respuesta nueva" };
    expect(afterQuietReload(shown, next)).toBe(next);
  });

  it("keeps the page (and its 'Respuesta enviada') when the reload fails", () => {
    for (const next of [{ kind: "error" }, { kind: "busy" }, { kind: "invalid" }, { kind: "loading" }] as Load[]) {
      expect(afterQuietReload(shown, next)).toBe(shown);
    }
  });
});
