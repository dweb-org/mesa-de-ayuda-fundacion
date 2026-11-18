// The case page and its routes add three headers on top of the global ones
// (spec §5.6). Rules are applied in order and a later rule wins for the same
// key, as Next.js does, so the case page's Referrer-Policy must come last.
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const { match } = require_("next/dist/compiled/path-to-regexp") as {
  match: (source: string) => (path: string) => false | object;
};

async function headersAt(path: string): Promise<Record<string, string>> {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "production");
  const config = (await import("../../next.config")).default;
  const rules = await config.headers!();
  const out: Record<string, string> = {};
  for (const rule of rules) {
    if (!match(rule.source)(path)) continue;
    for (const { key, value } of rule.headers) out[key] = value;
  }
  return out;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const CASE_HEADERS = {
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};

describe("case page headers", () => {
  for (const path of ["/c/SOP-000123", "/api/case", "/api/case/reply"]) {
    it(`${path} gets no-referrer, no-store and noindex on top of the global headers`, async () => {
      const h = await headersAt(path);
      expect(h).toMatchObject(CASE_HEADERS);
      expect(h["Content-Security-Policy"]).toContain("default-src 'self'");
      expect(h["X-Frame-Options"]).toBe("DENY");
      expect(h["X-Content-Type-Options"]).toBe("nosniff");
    });
  }

  for (const path of ["/inbox", "/tickets/SOP-000123", "/api/intake/v1/cases", "/api/cases", "/cases"]) {
    it(`${path} keeps the global referrer policy and no case-page headers`, async () => {
      const h = await headersAt(path);
      expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
      expect(h["X-Robots-Tag"]).toBeUndefined();
    });
  }
});
