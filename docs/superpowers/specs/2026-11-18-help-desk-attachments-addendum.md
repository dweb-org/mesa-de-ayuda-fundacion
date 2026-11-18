# Help Desk Addendum: Photo Attachments (v1.1)

**Date:** 2026-11-18 · **Status:** draft for the owner's approval (Gate 1, GOV-AUTH-012) · **Amends:** `2026-11-18-help-desk-design.md` §2 (removes "Attachments" from the non-goals), §5.3, §5.5, §5.6, §5.8 · **Updates when approved:** `docs/design/api-contract.md`, `docs/design/interface-spec.md`, `docs/security/threat-model.md`

## 1. Intent

**Why:** senders describe technical problems in words. A screenshot of what they saw often makes the fix quicker, and lets the owner answer the first time.

**What it adds:** a sender can attach photos to their case, and the owner sees them in the ticket view.

## 2. Goals, non-goals, anti-goals

**Goals**
- From the case page, a sender attaches up to 3 images to a reply, or to a first message sent right after opening the case.
- The owner sees thumbnails in the thread and can open each image full size.
- Images are deleted with their ticket: retention, erasure and "Eliminar caso".

**Non-goals (v1.1)**
- Attachments in the PHP sites' forms. The recruitment site and voluntariado stay as planned, and the intake contract is unchanged.
- Attachments from the owner to the sender.
- Files other than images (PDF, documents, video).
- Editing or deleting a single attachment. Deleting the whole ticket remains the only removal.

**Anti-goals**
- A public or guessable URL to any image.
- An image that keeps its GPS location or other hidden metadata.
- A file that is not really an image reaching the owner's browser.
- An image that outlives its ticket.

## 3. Constraints

- **Personal data (Ley 1581):** screenshots often show personal data, sometimes of other people. The data protection adviser's approval, already the go-live gate, must name image attachments.
- **Storage:**
  - the plan is the same Supabase project, region `sa-east-1`;
  - the free plan has 1 GB of storage, which is enough for testing; the paid plan comes before real data (spec §6 step 8).
- **Request size:** Vercel functions accept request bodies up to about 4.5 MB. Images therefore go from the browser to Supabase Storage directly, never through a function.
- **Harness:** K060 (Supabase), K065 (Next.js: route handlers are public endpoints, no per-user caching), the ASVS 5.0.0 level recorded in the threat model, file handling under the input-validation rules (K034), and the licence policy for any new dependency.

## 4. Approaches

| # | Approach | Trade-off | Outcome |
|---|---|---|---|
| A | **Two private buckets with a check step:** the browser uploads to a quarantine bucket through a one-time signed URL; the server then validates and re-encodes the image into the final private bucket | Images are cleaned and verified before anyone sees them. One extra request per image | **Recommended** |
| B | Upload straight to the final bucket, with only the bucket's type and size limits | Simpler, but metadata such as GPS stays, and the stored file type depends on what the browser declared | Rejected: misses two anti-goals |
| C | Upload through a Next.js route | Simplest code, but bound by the about 4.5 MB request limit, and every byte costs function time | Rejected |

## 5. Design

### 5.1 Data model (new migration)

- **Buckets.** Both are private, with no Storage policies for `anon` or `authenticated`. Only the service role reads or writes.

  | Bucket | Holds | Limits |
  |---|---|---|
  | `attachments-incoming` | Quarantine for uploads | 8 MB per file; image types only |
  | `attachments` | Clean images | — |

- **`attachments` table:**

  | Column | Meaning |
  |---|---|
  | `id` | Identifier |
  | `ticket_id` | FK, ON DELETE CASCADE |
  | `message_id` | Null until the reply is sent |
  | `storage_path` | `<ticket_id>/<random id>.webp` |
  | `width`, `height` | Image size |
  | `bytes` | File size |
  | `status` | `pending`, `ready` or `rejected` |
  | `created_at` | Creation time |

  - It has no original file name, because a name can carry personal data.
  - RLS is on. Staff may select through `is_staff()`. No write policies: all writes go through the service role.
- **`storage_deletions` table:** `storage_path`, `bucket`, `requested_at`, `attempts`. It records files still to be deleted from Storage, because deleting a database row does not delete its file.
- **Grants:** every new object is revoked from public, anon and authenticated, and the pgTAP catalog assertions cover them.

### 5.2 Upload flow (sender, case page)

1. **Ask for a slot.** The sender picks up to 3 images. The page calls `POST /api/case/attachments`, which:
   - receives `{ number, token, count, turnstileToken }`;
   - applies the reply route's checks: Turnstile first, then the active link, then the per-link rate limit;
   - refuses a closed case with 409;
   - creates `pending` rows and one signed upload URL per image in `attachments-incoming` (Supabase Storage `createSignedUploadUrl`);
   - returns `{ id, uploadUrl }` per image.
2. **Upload.** The browser uploads each file straight to its signed URL. The CSP `connect-src` already allows the Supabase origin.
3. **Check.** The page calls `POST /api/case/attachments/confirm` with `{ number, token, ids }`. For each id, the server:
   - downloads the object from quarantine;
   - checks the real bytes, which must be JPEG, PNG, WebP or HEIC by magic number, and the size, which must be 8 MB or less;
   - **re-encodes it with `sharp`** to WebP at 2000 px or less on the long side, dropping all metadata: EXIF, GPS, ICC except sRGB;
   - writes it to `attachments`;
   - deletes the quarantine object;
   - marks the row `ready`, or `rejected` with no file kept.

   The answer is `{ ready: [ids], rejected: [ids] }`.
4. **Attach.** The reply route accepts `attachmentIds` (only `ready` ids of the same ticket and the same link session) and links them to the new message in the same transaction.

Limits:
- 3 images per message and 20 per ticket.
- 10 slot requests per link per hour.
- The plan-level rate limits stay as they are.

Expired or never-confirmed uploads are deleted by the daily cron: quarantine objects older than 1 hour, and `pending` rows with them.

### 5.3 Viewing

- **Owner's ticket view:** shows a thumbnail per attachment. A server action creates **signed URLs valid for 60 seconds** (`createSignedUrl`), only after the staff check. Images render with `<img>`, never inline HTML. Clicking one opens the full image in a dialog.
- **Case page:** shows the sender's own attachments the same way, after the token check.
- **No caching:** signed URLs are made per request (SEC-NEXT-006).
- **Headers:** the CSP `img-src` gains the Supabase Storage origin. Stored files are WebP served by Supabase with their content type, never `image/svg+xml` or HTML.

### 5.4 Deletion

- **What is deleted:** when a ticket is deleted (retention, erasure, "Eliminar caso"), the same database transaction collects its attachment paths into `storage_deletions`. The server then deletes those files from Storage and removes the rows that succeed.
- **Retries:** the daily cron retries the rest. A ticket's files are therefore gone within one day at the latest, even if Storage is down.
- **Monitoring:** the inbox shows nothing for this. The cron's summary event counts `files_deleted` and `files_pending`.

### 5.5 Interface (interface spec additions)

- **Case page:**
  - an "Adjuntar imágenes" button with the hint "Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una";
  - a preview for each chosen image with "Quitar";
  - an upload progress state;
  - the states "No pudimos usar esta imagen" (rejected), "Ya alcanzaste el máximo de imágenes" (limit) and the existing too-many-requests message.
- **Ticket view:** a thumbnail grid under each message, with alt text "Imagen adjunta 1 de 3" and so on. The full-size dialog follows the existing keyboard rules.
- **Accessibility:** the file picker is a labelled button usable by keyboard, and upload errors are announced through `aria-live`.

### 5.6 Threat model additions

- **Spoofing:** a file disguised as an image. Covered by the magic-number check and re-encoding, which turns a disguised file into an error rather than a stored file.
- **Information disclosure:**
  - GPS and other metadata: covered by re-encoding with metadata dropped;
  - other people's data in screenshots: the adviser's approval and the retention period;
  - guessable URLs: private buckets, 60-second signed URLs, random file names.
- **Denial of service and cost:** large or many uploads. Covered by the per-file, per-message, per-ticket and per-link limits, the bucket size limit, and the hourly quarantine cleanup.
- **Tampering:** attaching another ticket's file. Ids are checked against the same ticket and the same active link inside the transaction.
- **Repudiation:** audit events `attachment_added` and `attachment_rejected`, with only counts and ids, no names.

### 5.7 Dependencies

- **`sharp`:** already in the tree through Next.js. It becomes a direct dependency, pinned exactly, with a K087 record. The libvips LGPL judgement the owner confirmed on 2026-11-18 already covers it.
- **HEIC decoding:** whether `sharp`'s prebuilt binaries decode HEIC is **to be verified** in the build task. If they don't, HEIC is dropped from the accepted types (phones usually send JPEG through browsers anyway).

## 6. Order of work (K082 tasks, after the current build)

| # | Task | Includes |
|---|---|---|
| A1 | Data and storage | Migration for buckets, tables, grants and RLS; pgTAP, including that anon and authenticated cannot read either bucket |
| A2 | Upload and check | Slot and confirm routes, re-encoding, the reply route's `attachmentIds`. Tests: wrong type, oversize, disguised file, GPS stripped, another ticket's id refused, limits, closed case |
| A3 | Viewing | Signed URLs for staff and sender; thumbnails, dialog; CSP `img-src` |
| A4 | Deletion and cleanup | `storage_deletions`; deletion on retention, erasure and "Eliminar caso"; cron retries and quarantine cleanup. Tests: no file left after each deletion path, including when Storage fails once |

Each task updates the API contract, the interface spec and the threat model where it touches them.

## 7. Decided by the owner

- Attachments come from the case page only, as photos of the technical issue (owner, 2026-11-18).

## 8. Proposed, open to the owner's change

These values are proposals:
- **Limits:** 3 images per message, 20 per ticket, 8 MB per file; the 60-second view URL.
- **Formats:** WebP output at 2000 px or less; HEIC subject to verification.
- **Timing:** the 1-hour quarantine cleanup; one day at most for deletion.

## 9. Open questions for the owner

1. **Limits:** are 3 images per message and 20 per ticket enough for the problems people report?
2. **Data protection:** should attachments wait for the adviser's approval, or can they be built now and switched off by configuration until then? Proposed: build now, behind `ATTACHMENTS_ENABLED`, off by default.
