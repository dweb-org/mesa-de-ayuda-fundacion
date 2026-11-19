// The case page's image picker (addendum §5.5): which chosen files it sends,
// the alt text, and the exact copy. This is a convenience for the sender; the
// server checks every byte again and trusts neither the type nor the name. A
// file's name is read only to recognise an iPhone photo with an empty type;
// it is never sent or stored.
import { ATTACHMENT_RULES } from "./attachment-rules";

export const PICKER_COPY = {
  button: "Adjuntar imágenes",
  hint: "Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una",
  hintNoHeic: "Hasta 3 imágenes (JPG, PNG o WebP), máximo 8 MB cada una",
  remove: "Quitar",
  refused: "No pudimos usar esta imagen",
  overLimit: "Ya alcanzaste el máximo de imágenes",
} as const;

const BASE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const HEIC_TYPES = ["image/heic", "image/heif"];
const HEIC_EXTENSIONS = [".heic", ".heif"];

/** The hint under the button: HEIC is named only while HEIC_ENABLED is on. */
export function pickerHint(heic: boolean): string {
  return heic ? PICKER_COPY.hint : PICKER_COPY.hintNoHeic;
}

/** The file input's accept list. */
export function pickerAccept(heic: boolean): string {
  return (heic ? [...BASE_TYPES, ...HEIC_TYPES, ...HEIC_EXTENSIONS] : BASE_TYPES).join(",");
}

/** True for a HEIC/HEIF file: by its type, or by its name when the browser gave no type. */
export function isHeicFile(file: { type: string; name?: string }): boolean {
  if (HEIC_TYPES.includes(file.type)) return true;
  const name = (file.name ?? "").toLowerCase();
  return file.type === "" && HEIC_EXTENSIONS.some((ext) => name.endsWith(ext));
}

/** The type the upload declares: the browser's, or image/heic for a typeless .heic/.heif. */
export function uploadType(file: { type: string; name?: string }): string {
  return file.type === "" && isHeicFile(file) ? "image/heic" : file.type;
}

/**
 * Splits the chosen files (by index) into the ones to upload and the ones
 * refused for their type or size. `alreadyChosen` images are on the reply
 * already; past 3 in all, `overLimit` is true and the extra files are in
 * neither list (the page says "Ya alcanzaste el máximo de imágenes").
 */
export function checkChosenFiles(
  files: { type: string; size: number; name?: string }[],
  alreadyChosen: number,
  options: { heic?: boolean } = {},
): { accepted: number[]; refused: number[]; overLimit: boolean } {
  const heic = options.heic ?? true;
  const accepted: number[] = [];
  const refused: number[] = [];
  let overLimit = false;
  files.forEach((file, index) => {
    const typeOk = BASE_TYPES.includes(file.type) || (heic && isHeicFile(file));
    if (!typeOk || file.size <= 0 || file.size > ATTACHMENT_RULES.maxBytes) {
      refused.push(index);
    } else if (alreadyChosen + accepted.length >= ATTACHMENT_RULES.perMessage) {
      overLimit = true;
    } else {
      accepted.push(index);
    }
  });
  return { accepted, refused, overLimit };
}

/** "Imagen adjunta N de M", for every thumbnail, preview and placeholder. */
export function altText(index: number, total: number): string {
  return `Imagen adjunta ${index + 1} de ${total}`;
}
