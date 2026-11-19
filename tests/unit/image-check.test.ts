// The server's image check (addendum §5.2 step 3): magic numbers, size, and a
// re-encode to WebP without metadata. Fixtures are made with sharp at test time.
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ATTACHMENT_RULES } from "@/lib/attachment-rules";
import { ImageRejectedError, reencodeImage, sniffImageType } from "@/server/image-check";
import {
  avifBytes,
  heicGps,
  jpegBytes,
  jpegWithGps,
  png,
  pngBytes,
  svgBytes,
  webpBytes,
  withMajorBrand,
} from "../fixtures/images";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ATTACHMENT_RULES", () => {
  it("holds the owner-approved limits", () => {
    expect(ATTACHMENT_RULES).toMatchObject({
      perMessage: 3,
      perTicket: 20,
      maxBytes: 8_388_608,
      maxSide: 2000,
      maxPixels: 50_000_000,
    });
  });
});

describe("sniffImageType", () => {
  it("sniffs JPEG, PNG and WebP by magic number and nothing else", () => {
    expect(sniffImageType(jpegBytes)).toBe("jpeg");
    expect(sniffImageType(pngBytes)).toBe("png");
    expect(sniffImageType(webpBytes)).toBe("webp");
    expect(sniffImageType(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniffImageType(svgBytes)).toBeNull();
    expect(sniffImageType(avifBytes)).toBeNull();
    expect(sniffImageType(new Uint8Array(0))).toBeNull();
    expect(sniffImageType(Buffer.from("RIFF\0\0\0\0WAVE"))).toBeNull();
  });

  it("sniffs HEIC by its ftyp brands and refuses AVIF", () => {
    expect(sniffImageType(heicGps)).toBe("heic");
    expect(sniffImageType(withMajorBrand(heicGps, "mif1", ["heic"]))).toBe("heic");
    expect(sniffImageType(withMajorBrand(heicGps, "heix", []))).toBe("heic");
    expect(sniffImageType(withMajorBrand(heicGps, "msf1", ["heix"]))).toBe("heic");
    expect(sniffImageType(withMajorBrand(heicGps, "avif", ["mif1"]))).toBeNull();
    expect(sniffImageType(withMajorBrand(heicGps, "mif1", ["avif", "miaf"]))).toBeNull();
    expect(sniffImageType(withMajorBrand(heicGps, "avis", ["heic"]))).toBeNull();
  });
});

describe("reencodeImage", () => {
  it("GPS EXIF is gone after re-encoding", async () => {
    expect((await sharp(await jpegWithGps()).metadata()).exif).toBeDefined();
    const out = await reencodeImage(await jpegWithGps());
    const m = await sharp(out.webp).metadata();
    expect(m.format).toBe("webp");
    expect(m.exif).toBeUndefined();
    expect(m.icc).toBeUndefined();
    expect(m.xmp).toBeUndefined();
    expect(out.bytes).toBe(out.webp.length);
  });

  it("re-encodes PNG and WebP input to WebP", async () => {
    for (const input of [pngBytes, webpBytes, jpegBytes]) {
      const out = await reencodeImage(input);
      expect(out).toMatchObject({ width: 40, height: 30 });
      expect((await sharp(out.webp).metadata()).format).toBe("webp");
    }
  });

  it("scales the long side to 2000 px and never enlarges", async () => {
    expect(await reencodeImage(await png(4000, 1000))).toMatchObject({ width: 2000, height: 500 });
    expect(await reencodeImage(await png(1000, 4000))).toMatchObject({ width: 500, height: 2000 });
    expect(await reencodeImage(await png(300, 200))).toMatchObject({ width: 300, height: 200 });
  });

  it("rejects 8388609 bytes as size and accepts the bound by size", async () => {
    await expect(reencodeImage(new Uint8Array(8_388_609))).rejects.toMatchObject({ reason: "size" });
    const small = await png(20, 20);
    const atBound = Buffer.concat([small, Buffer.alloc(ATTACHMENT_RULES.maxBytes - small.length)]);
    expect(atBound.length).toBe(8_388_608);
    expect(await reencodeImage(atBound)).toMatchObject({ width: 20, height: 20 });
  });

  it("rejects a truncated JPEG as decode and an image over 50 MP as decode", async () => {
    const big = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#888" } })
      .jpeg()
      .toBuffer();
    await expect(reencodeImage(big.subarray(0, 200))).rejects.toMatchObject({ reason: "decode" });
    await expect(reencodeImage(await png(8000, 7000))).rejects.toMatchObject({ reason: "decode" });
  });

  it("rejects anything that is not a JPEG, PNG, WebP or HEIC as type", async () => {
    for (const bad of [Buffer.from("<html><script>alert(1)</script></html>"), svgBytes, avifBytes]) {
      const error = await reencodeImage(bad).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ImageRejectedError);
      expect(error).toMatchObject({ reason: "type" });
    }
  });

  it("rejects a PNG behind a JPEG magic number", async () => {
    const disguised = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), pngBytes]);
    await expect(reencodeImage(disguised)).rejects.toBeInstanceOf(ImageRejectedError);
  });

  it("PNG with an appended payload is stored only as fresh WebP", async () => {
    const out = await reencodeImage(Buffer.concat([await png(50, 50), Buffer.from("<script>x</script>")]));
    expect(out.webp.subarray(8, 12).toString()).toBe("WEBP");
    expect(out.webp.includes(Buffer.from("<script"))).toBe(false);
  });

  it("with HEIC_ENABLED off (the default), a HEIC is refused as type", async () => {
    vi.stubEnv("HEIC_ENABLED", "");
    await expect(reencodeImage(heicGps)).rejects.toMatchObject({ reason: "type" });
    vi.stubEnv("HEIC_ENABLED", "1");
    await expect(reencodeImage(heicGps)).rejects.toMatchObject({ reason: "type" });
  });
});
