import "server-only";
// The server's image check (addendum §5.2 step 3, Global Constraints): size
// first, then the magic number, then a fresh WebP encode with no metadata.
// The bytes are untrusted: the declared content type and the file name are
// never used. For JPEG, PNG and WebP, sharp's detected format must match the
// sniffed type. HEIC (only with HEIC_ENABLED) is decoded to raw pixels by
// libheif-js in a worker (heic-decode.ts); HEIC bytes never reach sharp.
//
// keepMetadata, withMetadata and withExif are never called, so EXIF, GPS, XMP
// and ICC are dropped and the output is sRGB.
import sharp, { type Sharp } from "sharp";
import { ATTACHMENT_RULES } from "@/lib/attachment-rules";
import { heicEnabled } from "./env";
import { decodeHeic } from "./heic-decode";
import { ImageRejectedError } from "./image-rejected";

export { ImageRejectedError, type RejectReason } from "./image-rejected";

export type ImageType = "jpeg" | "png" | "webp" | "heic";
export type CleanImage = { webp: Buffer; width: number; height: number; bytes: number };

const WEBP_QUALITY = 80;
const HEIC_BRANDS = new Set(["heic", "heix"]);
const HEIF_STRUCTURAL_BRANDS = new Set(["mif1", "msf1"]);

const ascii = (bytes: Uint8Array, start: number, end: number): string =>
  String.fromCharCode(...bytes.subarray(start, end));

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);
}

/**
 * HEIC: bytes 4–7 are "ftyp", and the major brand (bytes 8–11) is heic or heix,
 * or it is mif1/msf1 and a compatible brand in the ftyp box is heic or heix.
 * AVIF (avif/avis) is not HEIC.
 */
function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || ascii(bytes, 4, 8) !== "ftyp") return false;
  const major = ascii(bytes, 8, 12);
  if (HEIC_BRANDS.has(major)) return true;
  if (!HEIF_STRUCTURAL_BRANDS.has(major)) return false;
  const boxSize = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const end = Math.min(boxSize, bytes.length);
  for (let at = 16; at + 4 <= end; at += 4) {
    if (HEIC_BRANDS.has(ascii(bytes, at, at + 4))) return true;
  }
  return false;
}

/** The image type by magic number, or null for anything else (HTML, SVG, AVIF, GIF, …). */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp";
  if (isHeic(bytes)) return "heic";
  return null;
}

async function toWebp(image: Sharp): Promise<CleanImage> {
  const { maxSide } = ATTACHMENT_RULES;
  const { data, info } = await image
    .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
    .webp({ quality: WEBP_QUALITY })
    .toBuffer({ resolveWithObject: true });
  return { webp: data, width: info.width, height: info.height, bytes: data.length };
}

/**
 * A fresh WebP of the image: at most 2000 px on the long side, never enlarged,
 * no metadata. Throws ImageRejectedError: "size" over 8 MiB, "type" for an
 * unsupported or disguised file (and for HEIC while HEIC_ENABLED is off),
 * "decode" when it cannot be decoded or is over 50 megapixels.
 */
export async function reencodeImage(bytes: Uint8Array): Promise<CleanImage> {
  const { maxBytes, maxPixels } = ATTACHMENT_RULES;
  if (bytes.length > maxBytes) throw new ImageRejectedError("size");
  const type = sniffImageType(bytes);
  if (type === null) throw new ImageRejectedError("type");

  if (type === "heic") {
    if (!heicEnabled()) throw new ImageRejectedError("type");
    const { width, height, rgba } = await decodeHeic(bytes);
    try {
      // libheif has already applied the HEIF rotation and mirror.
      return await toWebp(sharp(rgba, { raw: { width, height, channels: 4 }, limitInputPixels: maxPixels }));
    } catch {
      throw new ImageRejectedError("decode");
    }
  }

  const image = sharp(bytes, { limitInputPixels: maxPixels, failOn: "error" });
  let format: string | undefined;
  try {
    format = (await image.metadata()).format;
  } catch {
    throw new ImageRejectedError("decode");
  }
  if (format !== type) throw new ImageRejectedError("type");
  try {
    return await toWebp(image.autoOrient());
  } catch {
    throw new ImageRejectedError("decode");
  }
}
