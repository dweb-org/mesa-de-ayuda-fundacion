import type { NextConfig } from "next";

// Security headers for every route (K065 SEC-NEXT-007). CSP strategy: no
// nonces, 'unsafe-inline' for scripts and styles accepted on record in
// docs/architecture/decisions/ADR-0001-csp.md. Values are fixed at build time.
const dev = process.env.NODE_ENV === "development";
const TURNSTILE = "https://challenges.cloudflare.com";

function supabaseOrigin(): string[] {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    return url ? [new URL(url).origin] : [];
  } catch {
    return [];
  }
}

function contentSecurityPolicy(): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", TURNSTILE, ...(dev ? ["'unsafe-eval'"] : [])],
    // Inline style attributes from React, Radix and Sonner.
    "style-src": ["'self'", "'unsafe-inline'"],
    // Supabase Storage: 60-second signed view URLs of attachment thumbnails
    // (ADR-0001 consequences). blob: is the picker's local preview.
    "img-src": ["'self'", "data:", "blob:", ...supabaseOrigin()],
    "font-src": ["'self'"],
    "connect-src": ["'self'", ...supabaseOrigin(), ...(dev ? ["ws://localhost:*", "ws://127.0.0.1:*"] : [])],
    "frame-src": [TURNSTILE],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "object-src": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

const CASE_PAGE_HEADERS = [
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Cache-Control", value: "no-store" },
  { key: "X-Robots-Tag", value: "noindex" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The HEIC decoder (LGPL-3.0) stays an unmodified, separate package in
  // node_modules, never bundled or minified into the app's chunks
  // (docs/registers/dependencies/DEP-libheif-js.json). sharp is on Next's own list.
  serverExternalPackages: ["libheif-js"],
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy() },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
          // Set by the project itself, not left to the platform (threat model §4). No preload: this is for the dedicated help desk subdomain only, never the foundation apex domain.
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      // The sender's case page and its routes (spec §5.6). Listed after the
      // global rule: for the same key the last matching rule wins, so the
      // case page's no-referrer replaces the global Referrer-Policy.
      ...["/c/:path*", "/api/case/:path*"].map((source) => ({ source, headers: CASE_PAGE_HEADERS })),
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
