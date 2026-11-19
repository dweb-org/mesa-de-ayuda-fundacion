// Image fixtures for the attachment tests. JPEG, PNG, WebP, SVG and AVIF are
// made with sharp at test time; the two HEIC files are the only committed
// binaries (nothing in the tree can encode HEVC; see tests/fixtures/heic/README.md).
// Every malformed HEIC is derived from gps-64x48.heic here.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const heicFile = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./heic/${name}`, import.meta.url)));

/** 64×48 HEIC (HEVC) with EXIF Make "Apple", Model "iPhone 15" and a GPS IFD. Synthetic. */
export const heicGps: Buffer = heicFile("gps-64x48.heic");
/** Two images: 32×24 first, 64×48 primary second. */
export const primarySecond: Buffer = heicFile("primary-second.heic");

/** A solid PNG of the given size (compresses to a few kB even at 56 MP). */
export function png(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 40, g: 120, b: 200 } } })
    .png()
    .toBuffer();
}

const base = () =>
  sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 60, b: 30 } } });

export const jpegBytes: Buffer = await base().jpeg().toBuffer();
export const pngBytes: Buffer = await png(40, 30);
export const webpBytes: Buffer = await base().webp().toBuffer();
export const avifBytes: Buffer = await base().avif().toBuffer();
export const svgBytes: Buffer = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
);

/** A JPEG whose EXIF carries a GPS IFD (latitude 4°35′ N). */
export function jpegWithGps(): Promise<Buffer> {
  return base()
    .jpeg()
    .withExif({ IFD0: { Make: "Apple", Model: "iPhone 15" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "4/1 35/1 0/1" } })
    .toBuffer();
}

/** `bytes` with its ftyp box replaced by one with this major brand and these compatible brands. */
export function withMajorBrand(bytes: Buffer, major: string, compatible: string[]): Buffer {
  const oldSize = bytes.readUInt32BE(0);
  const box = Buffer.alloc(16 + 4 * compatible.length);
  box.writeUInt32BE(box.length, 0);
  box.write("ftyp", 4, "latin1");
  box.write(major, 8, "latin1");
  box.writeUInt32BE(0, 12);
  compatible.forEach((brand, i) => box.write(brand, 16 + 4 * i, "latin1"));
  return Buffer.concat([box, bytes.subarray(oldSize)]);
}

/** A bare ftyp box with major brand "heic", followed by `rest`. */
function heicHeader(rest: Buffer): Buffer {
  const box = Buffer.alloc(24);
  box.writeUInt32BE(24, 0);
  box.write("ftypheic", 4, "latin1");
  box.writeUInt32BE(0, 12);
  box.write("mif1heic", 16, "latin1");
  return Buffer.concat([box, rest]);
}

/** heicGps with the payload of its mdat box overwritten with zeros. */
function zeroedMdat(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes);
  const at = copy.indexOf("mdat");
  if (at < 4) throw new Error("fixture has no mdat box");
  const size = copy.readUInt32BE(at - 4);
  copy.fill(0, at + 4, at - 4 + size);
  return copy;
}

/** Truncated, random-tailed, text-bodied and zero-payload HEICs; each must be rejected as "decode". */
export function malformedHeics(): Buffer[] {
  return [
    heicGps.subarray(0, 400),
    Buffer.concat([heicGps.subarray(0, 32), randomBytes(4000)]),
    heicHeader(Buffer.from("not an image")),
    zeroedMdat(heicGps),
  ];
}
