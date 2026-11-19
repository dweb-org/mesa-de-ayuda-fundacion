// Worker-thread body of the HEIC decode (Global Constraints "HEIC decode").
// Started only by heic-decode.ts, one worker per image; the parent kills it
// after 10 seconds. This is the only module that loads libheif-js.
//
// No `import "server-only"` here, by exception: this file runs as the entry
// of a node:worker_threads Worker, outside React's module graph, where the
// "react-server" condition that makes server-only importable does not apply.
// It is reachable only through heic-decode.ts, which does import server-only,
// so no client bundle can include it.
//
// Steps: silence console.log (libheif-js prints "Could not parse HEIF file …"
// on bad input; rule 7) before loading the library; decode; take the image
// whose is_primary() is true; refuse more than maxPixels before display()
// allocates; display() to RGBA; free every handle and the decoder; post the
// pixels back as a transferred ArrayBuffer. Any failure posts { ok: false }.
import { parentPort, workerData } from "node:worker_threads";

type Input = { bytes: Uint8Array; maxPixels: number };
type HeifImage = {
  is_primary(): boolean;
  get_width(): number;
  get_height(): number;
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    done: (result: { data: Uint8ClampedArray } | null) => void,
  ): void;
  free(): void;
};
type HeifDecoder = { decoder: unknown; decode(bytes: Uint8Array): HeifImage[] };
type LibHeif = { HeifDecoder: new () => HeifDecoder; heif_context_free(context: unknown): void };

console.log = () => {};

async function decode({ bytes, maxPixels }: Input): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  const libheif = (await import("libheif-js/wasm-bundle.js")).default as LibHeif;
  const decoder = new libheif.HeifDecoder();
  let images: HeifImage[] = [];
  try {
    images = decoder.decode(bytes);
    const primary = images.find((image) => image.is_primary());
    if (!primary) throw new Error("no primary image");
    const width = primary.get_width();
    const height = primary.get_height();
    if (!(width > 0 && height > 0) || width * height > maxPixels) throw new Error("too many pixels");
    const rgba = await new Promise<Uint8ClampedArray>((resolve, reject) => {
      primary.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (result) =>
        result ? resolve(result.data) : reject(new Error("display failed")),
      );
    });
    return { width, height, rgba };
  } finally {
    for (const image of images) image.free();
    if (decoder.decoder) libheif.heif_context_free(decoder.decoder);
  }
}

decode(workerData as Input).then(
  ({ width, height, rgba }) => {
    const buffer = rgba.buffer as ArrayBuffer;
    parentPort?.postMessage({ ok: true, width, height, rgba: buffer }, [buffer]);
  },
  () => parentPort?.postMessage({ ok: false }),
);
