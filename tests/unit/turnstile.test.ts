// Server-side Turnstile check. fetch is stubbed; nothing reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SITEVERIFY_URL, verifyTurnstile } from "@/server/turnstile";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TURNSTILE_SECRET", "secret-1");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("verifyTurnstile", () => {
  it("posts the secret and the token to siteverify and accepts success: true", async () => {
    fetchMock.mockResolvedValue(Response.json({ success: true }));
    expect(await verifyTurnstile("tok-1")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(SITEVERIFY_URL);
    expect(SITEVERIFY_URL).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(init?.method).toBe("POST");
    const body = new URLSearchParams(init?.body as URLSearchParams);
    expect(body.get("secret")).toBe("secret-1");
    expect(body.get("response")).toBe("tok-1");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses success: false, a non-JSON answer and an HTTP error", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ success: false }));
    expect(await verifyTurnstile("tok")).toBe(false);
    fetchMock.mockResolvedValueOnce(new Response("oops"));
    expect(await verifyTurnstile("tok")).toBe(false);
    fetchMock.mockResolvedValueOnce(Response.json({ success: true }, { status: 500 }));
    expect(await verifyTurnstile("tok")).toBe(false);
    fetchMock.mockRejectedValueOnce(new TypeError("network"));
    expect(await verifyTurnstile("tok")).toBe(false);
  });

  it("refuses when siteverify does not answer within the timeout", async () => {
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const started = Date.now();
    expect(await verifyTurnstile("tok", { timeoutMs: 30 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("refuses a missing, empty, non-string or oversized token without calling Cloudflare", async () => {
    for (const token of [undefined, null, "", 5, "a".repeat(2049)]) {
      expect(await verifyTurnstile(token)).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses everything when TURNSTILE_SECRET is not set", async () => {
    vi.stubEnv("TURNSTILE_SECRET", "");
    expect(await verifyTurnstile("tok")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
