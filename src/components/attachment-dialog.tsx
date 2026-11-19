"use client";
// Photo attachments under a message (interface spec §4, addendum §5.3): a grid
// of thumbnails and a full-size view in the shadcn Dialog, which keeps the
// Dialog's keyboard rules (focus moves in and is trapped, Escape and "Cerrar"
// close it, focus returns to the thumbnail). Images are rendered only with
// <img> and their alt text ("Imagen adjunta N de M"); URLs are 60-second signed
// Storage URLs made by the server for this request.
import { useRef, useState, type RefObject } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { altText } from "@/lib/attachment-picker";

export type GalleryImage = { id: string; width: number; height: number; url?: string };

export function AttachmentDialog({
  image,
  alt,
  open,
  onOpenChange,
  returnFocusTo,
}: {
  image: GalleryImage | null;
  alt: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The thumbnail that opened the dialog: focus goes back to it on close. */
  returnFocusTo?: RefObject<HTMLElement | null>;
}) {
  // Keyed by URL: a new URL (after a refresh) clears an earlier load failure.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = image?.url;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] gap-3 sm:max-w-3xl"
        onCloseAutoFocus={(e) => {
          // The dialog has no DialogTrigger, so return focus to the thumbnail ourselves.
          if (returnFocusTo?.current) {
            e.preventDefault();
            returnFocusTo.current.focus();
          }
        }}
      >
        <DialogTitle className="pr-8 text-base">{alt}</DialogTitle>
        <DialogDescription className="sr-only">Vista a tamaño completo. Pulsa Escape para cerrar.</DialogDescription>
        <div className="flex min-h-40 items-center justify-center overflow-hidden rounded-lg bg-muted">
          {!image || !url ? (
            <p role="status" className="p-6 text-sm text-muted-foreground">
              Cargando la imagen…
            </p>
          ) : failedUrl === url ? (
            <p role="alert" className="p-6 text-sm">
              No pudimos mostrar la imagen. Ciérrala y vuelve a abrirla.
            </p>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed Storage URL; next/image would proxy and cache it
            <img
              src={url}
              alt={alt}
              width={image.width}
              height={image.height}
              referrerPolicy="no-referrer"
              className="h-auto max-h-[calc(100dvh-8rem)] w-auto max-w-full object-contain"
              onError={() => setFailedUrl(url)}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The thumbnails of one message. A thumbnail without a URL yet (staff, while
 * attachmentUrls answers) is a neutral placeholder with the same alt text.
 * `onOpen` runs when a thumbnail is opened, so the caller can fetch fresh URLs.
 */
export function AttachmentGallery({
  images,
  onOpen,
  className,
}: {
  images: GalleryImage[];
  onOpen?: () => void;
  className?: string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  if (images.length === 0) return null;
  const index = images.findIndex((i) => i.id === openId);
  return (
    <>
      <ul className={className ?? "flex flex-wrap gap-2"} aria-label="Imágenes adjuntas">
        {images.map((image, i) => {
          const alt = altText(i, images.length);
          return (
            <li key={image.id}>
              <button
                type="button"
                className="block size-24 overflow-hidden rounded-lg border border-border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:size-28"
                onClick={(e) => {
                  opener.current = e.currentTarget;
                  setOpenId(image.id);
                  onOpen?.();
                }}
              >
                {image.url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed Storage URL; next/image would proxy and cache it
                  <img
                    src={image.url}
                    alt={alt}
                    width={image.width}
                    height={image.height}
                    // Not lazy: a URL lasts 60 s, so a thumbnail must load now, not when scrolled to later (≤ 20 per ticket).
                    referrerPolicy="no-referrer"
                    className="size-full object-cover"
                  />
                ) : (
                  <span role="img" aria-label={alt} className="block size-full bg-muted" />
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <AttachmentDialog
        image={index >= 0 ? images[index] : null}
        alt={index >= 0 ? altText(index, images.length) : ""}
        open={index >= 0}
        returnFocusTo={opener}
        onOpenChange={(open) => {
          if (!open) setOpenId(null);
        }}
      />
    </>
  );
}
