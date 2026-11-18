import { afterEach, describe, expect, it, vi } from "vitest";

async function headersFor(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const config = (await import("../../next.config")).default;
  const rules = await config.headers!();
  // The global rule comes first; the case page's rules follow it (case-headers.test.ts).
  expect(rules[0].source).toBe("/:path*");
  expect(rules.slice(1).map((r) => r.source)).toEqual(["/c/:path*", "/api/case/:path*"]);
  return Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
}

const directives = (csp: string) =>
  Object.fromEntries(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("security headers (SEC-NEXT-007)", () => {
  it("sends an enforced CSP and the other headers on every route in production", async () => {
    const h = await headersFor({ NODE_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co/" });
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Permissions-Policy"]).toContain("camera=()");
    // The project sets HSTS itself, without preload: the help desk subdomain only (threat model §4; ADR-0001 consequences).
    expect(h["Strict-Transport-Security"]).toBe("max-age=63072000; includeSubDomains");
    expect(h["Content-Security-Policy-Report-Only"]).toBeUndefined();
    const csp = directives(h["Content-Security-Policy"]);
    expect(csp["default-src"]).toEqual(["'self'"]);
    expect(csp["script-src"]).toEqual(["'self'", "'unsafe-inline'", "https://challenges.cloudflare.com"]);
    expect(csp["frame-src"]).toEqual(["https://challenges.cloudflare.com"]);
    expect(csp["connect-src"]).toEqual(["'self'", "https://abc.supabase.co"]);
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'self'"]);
    expect(csp["form-action"]).toEqual(["'self'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(h["Content-Security-Policy"]).not.toContain("unsafe-eval");
    expect(h["Content-Security-Policy"]).not.toContain("ws:");
  });

  it("adds 'unsafe-eval' and local websockets only in development", async () => {
    const csp = directives((await headersFor({ NODE_ENV: "development" }))["Content-Security-Policy"]);
    expect(csp["script-src"]).toContain("'unsafe-eval'");
    expect(csp["connect-src"]).toEqual(["'self'", "ws://localhost:*", "ws://127.0.0.1:*"]);
  });
});

describe("framework fingerprint", () => {
  it("does not send X-Powered-By", async () => {
    vi.resetModules();
    const config = (await import("../../next.config")).default;
    expect(config.poweredByHeader).toBe(false);
  });
});
