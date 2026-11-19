// HEIC decode (Global Constraints "HEIC decode"): libheif-js in a worker
// thread, the primary image only, a pixel cap before allocation and a time
// limit; only raw pixels reach sharp. HEIC_ENABLED is on in this file.
//
// The fixture's EXIF is checked with sharp(heicGps).metadata(), which reads the
// container without decoding. This is the only place a HEIC goes to sharp, and
// it is a trusted, committed test file.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sharpCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock("sharp", async (importOriginal) => {
  const real = (await importOriginal<{ default: typeof import("sharp") }>()).default;
  const spy = (...args: unknown[]) => {
    sharpCalls.push(args);
    return (real as unknown as (...a: unknown[]) => unknown)(...args);
  };
  return { default: Object.assign(spy, real) };
});

import sharp from "sharp";
import { decodeHeic, HEIC_DECODE_TIMEOUT_MS } from "@/server/heic-decode";
import { reencodeImage } from "@/server/image-check";
import { heicGps, malformedHeics, primarySecond } from "../fixtures/images";

beforeAll(() => {
  vi.stubEnv("HEIC_ENABLED", "true");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const startsWithFtyp = (arg: unknown): boolean =>
  arg instanceof Uint8Array && arg.length >= 12 && Buffer.from(arg.subarray(4, 8)).toString("latin1") === "ftyp";

describe("decodeHeic and reencodeImage for HEIC", () => {
  it("the time limit is 10 seconds", () => {
    expect(HEIC_DECODE_TIMEOUT_MS).toBe(10_000);
  });

  it("a HEIC with GPS EXIF decodes and comes out clean", async () => {
    const m0 = await sharp(heicGps).metadata();
    expect(m0).toMatchObject({ format: "heif", compression: "hevc" });
    expect(m0.exif).toBeDefined(); // GPS IFD present
    const out = await reencodeImage(heicGps);
    expect(out).toMatchObject({ width: 64, height: 48 });
    const m = await sharp(out.webp).metadata();
    expect(m.format).toBe("webp");
    expect(m.exif).toBeUndefined();
    expect(m.icc).toBeUndefined();
    expect(m.xmp).toBeUndefined();
    expect(out.webp.includes(Buffer.from("Exif"))).toBe(false);
    expect(out.webp.includes(Buffer.from("GPS"))).toBe(false);
  });

  it("malformed HEIC is rejected without crashing", async () => {
    for (const bad of malformedHeics()) await expect(reencodeImage(bad)).rejects.toMatchObject({ reason: "decode" });
    expect((await reencodeImage(heicGps)).width).toBe(64); // the next good file still decodes
  });

  it("HEIC over 50 MP is rejected before decoding", async () => {
    await expect(decodeHeic(heicGps, { maxPixels: 64 * 48 - 1 })).rejects.toMatchObject({ reason: "decode" });
    expect(await decodeHeic(heicGps, { maxPixels: 64 * 48 })).toMatchObject({ width: 64, height: 48 });
  });

  it("a HEIC decode past the time limit is killed and rejected", async () => {
    const t = Date.now();
    await expect(decodeHeic(heicGps, { timeoutMs: 1 })).rejects.toMatchObject({ reason: "decode" });
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it("returns RGBA pixels: width × height × 4 bytes", async () => {
    const { width, height, rgba } = await decodeHeic(heicGps);
    expect(rgba.length).toBe(width * height * 4);
  });

  it("HEIC bytes never reach sharp", async () => {
    sharpCalls.length = 0;
    await reencodeImage(heicGps);
    expect(sharpCalls.some((args) => startsWithFtyp(args[0]))).toBe(false);
    expect(sharpCalls).toHaveLength(1);
    expect(sharpCalls[0][1]).toMatchObject({ raw: { width: 64, height: 48, channels: 4 } });
  });

  it("decodes the primary image, not the first one", async () => {
    expect(await reencodeImage(primarySecond)).toMatchObject({ width: 64, height: 48 }); // the first image is 32×24
  });
});
