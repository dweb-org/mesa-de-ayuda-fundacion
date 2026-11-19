// The case page's picker rules (addendum §5.5): which chosen files are sent,
// the alt text and the exact copy. The server still checks every byte.
import { describe, expect, it } from "vitest";
import { altText, checkChosenFiles, PICKER_COPY, pickerAccept, pickerHint } from "@/lib/attachment-picker";

describe("checkChosenFiles", () => {
  it("accepts up to 3 JPEG/PNG/WebP/HEIC files of at most 8388608 bytes", () => {
    expect(
      checkChosenFiles(
        [
          { type: "image/heic", size: 10 },
          { type: "image/png", size: 8_388_609 },
          { type: "image/gif", size: 10 },
        ],
        0,
      ),
    ).toEqual({ accepted: [0], refused: [1, 2], overLimit: false });
    expect(checkChosenFiles([{ type: "", size: 10, name: "IMG_0001.HEIC" }], 0).accepted).toEqual([0]);
    expect(checkChosenFiles([{ type: "", size: 10, name: "foto.heif" }], 0).accepted).toEqual([0]);
    expect(checkChosenFiles([{ type: "", size: 10, name: "foto.jpg" }], 0).refused).toEqual([0]);
    expect(checkChosenFiles([{ type: "", size: 10 }], 0).refused).toEqual([0]);
    expect(checkChosenFiles(Array(2).fill({ type: "image/jpeg", size: 1 }), 2).overLimit).toBe(true);
  });

  it("8388608 bytes is accepted; an empty file is refused", () => {
    expect(checkChosenFiles([{ type: "image/webp", size: 8_388_608 }, { type: "image/jpeg", size: 0 }], 0)).toEqual({
      accepted: [0],
      refused: [1],
      overLimit: false,
    });
  });

  it("over the limit, only the files that fit are accepted", () => {
    const four = Array(4).fill({ type: "image/jpeg", size: 1 });
    expect(checkChosenFiles(four, 0)).toEqual({ accepted: [0, 1, 2], refused: [], overLimit: true });
    expect(checkChosenFiles(four, 3)).toEqual({ accepted: [], refused: [], overLimit: true });
  });

  it("with HEIC off, HEIC/HEIF files are refused like any other unsupported type", () => {
    const files = [
      { type: "image/heic", size: 10 },
      { type: "image/heif", size: 10 },
      { type: "", size: 10, name: "IMG_0001.HEIC" },
      { type: "image/jpeg", size: 10 },
    ];
    expect(checkChosenFiles(files, 0, { heic: false })).toEqual({ accepted: [3], refused: [0, 1, 2], overLimit: false });
  });
});

describe("copy", () => {
  it("alt text reads 'Imagen adjunta 1 de 3'", () => expect(altText(0, 3)).toBe("Imagen adjunta 1 de 3"));

  it("hint names JPG, PNG, WebP and HEIC", () =>
    expect(PICKER_COPY.hint).toBe("Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una"));

  it("the hint and the accept list omit HEIC while HEIC_ENABLED is off", () => {
    expect(pickerHint(true)).toBe(PICKER_COPY.hint);
    expect(pickerHint(false)).toBe("Hasta 3 imágenes (JPG, PNG o WebP), máximo 8 MB cada una");
    expect(pickerAccept(true)).toBe("image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif");
    expect(pickerAccept(false)).toBe("image/jpeg,image/png,image/webp");
  });

  it("holds the exact interface strings of addendum §5.5", () => {
    expect(PICKER_COPY).toMatchObject({
      button: "Adjuntar imágenes",
      remove: "Quitar",
      refused: "No pudimos usar esta imagen",
      overLimit: "Ya alcanzaste el máximo de imágenes",
    });
  });
});
