"use client";
// A message's images in the staff ticket view. The page lists them without
// URLs; this asks the attachmentUrls server action for 60-second signed URLs
// on mount and again whenever an image is opened, because they expire.
import { useCallback, useEffect, useState } from "react";
import { AttachmentGallery } from "@/components/attachment-dialog";
import type { TicketAttachment } from "@/server/staff-queries";
import { attachmentUrls } from "@/server/staff-actions";

/** The URLs by attachment id, or null when they could not be had. */
async function fetchUrls(number: string): Promise<Record<string, string> | null> {
  try {
    const result = await attachmentUrls(number);
    return result.ok ? result.urls : null;
  } catch {
    return null;
  }
}

export function AttachmentGrid({ number, attachments }: { number: string; attachments: TicketAttachment[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);

  const apply = useCallback((result: Awaited<ReturnType<typeof fetchUrls>>) => {
    if (result) setUrls(result);
    setFailed(result === null);
  }, []);

  useEffect(() => {
    let live = true;
    void fetchUrls(number).then((result) => {
      if (live) apply(result);
    });
    return () => {
      live = false;
    };
  }, [number, apply]);

  if (attachments.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <AttachmentGallery
        images={attachments.map((a) => ({ ...a, url: urls[a.id] }))}
        onOpen={() => void fetchUrls(number).then(apply)}
      />
      {failed ? (
        <p role="status" className="text-sm text-muted-foreground">
          No se pudieron cargar las imágenes. Actualiza la página.
        </p>
      ) : null}
    </div>
  );
}
