# Help Desk Photo Attachments (v1.1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sender attaches up to 3 cleaned photos to a reply from the case page, the owner sees them in the ticket view, and every file is deleted with its ticket. All of it sits behind `ATTACHMENTS_ENABLED`, which is off by default.

**Architecture:** The browser uploads each image straight to a private quarantine bucket (`attachments-incoming`) through a one-time signed upload URL. A confirm route then downloads the image, checks its magic number and size, re-encodes it with `sharp` to WebP with no metadata, and writes it to the private `attachments` bucket. A HEIC upload is first decoded to raw pixels on the server by `libheif-js` (WebAssembly) in a worker thread with a time limit, and only those pixels reach `sharp`. The reply RPC links `ready` rows to the new message in its own transaction. Viewing uses 60-second signed URLs created after the token or staff check. Deleting an attachment row (directly or through a ticket cascade) queues its paths in `storage_deletions`. The server drains that queue straight after a deletion, and the daily cron retries what is left.

**Tech Stack:** Next.js 16.4.6 (App Router, Route Handlers, Server Actions), @supabase/supabase-js 2.119.1 (Storage), Supabase Postgres with pgTAP (`npx supabase@3.1.0`), sharp 0.35.5 (made a direct dependency), libheif-js 1.23.5 (new, server only, HEIC decode), zod 4.6.7, Vitest 5.1.1.

**Spec:** `docs/superpowers/specs/2026-11-18-help-desk-attachments-addendum.md` (approved 2026-11-18, binding). It amends `docs/superpowers/specs/2026-11-18-help-desk-design.md`.

**Approval:** no task starts before the owner grants **APR-002** (`docs/registers/approvals/APR-002.json`, scope `TASK-009`–`TASK-012`). This plan does not create APR-002. The executor creates the record only from the owner's own words, using the format of APR-001.

## Global Constraints

- Flag: `ATTACHMENTS_ENABLED`. Only the exact string `"true"` turns it on; it is off when unset. When it is off, `POST /api/case/attachments` and `POST /api/case/attachments/confirm` answer 404 `{ "error": "not_found" }` before any other check. The reply route refuses a non-empty `attachmentIds`. The case page and the ticket view show no button and no thumbnails. Deletion and cleanup still run.
- Buckets: `attachments-incoming` and `attachments`. Both are private (`public = false`), with **no** `storage.objects` policies. Only the service role reads or writes them.
- Per-file limit: 8 MB, written as `8388608` bytes (8 MiB) everywhere: the bucket's `file_size_limit` for both buckets, and the server check. On the free plan the global limit is 50 MB, so the per-bucket limit stays below it.
- Accepted input types: **JPEG, PNG, WebP and HEIC** (the owner kept HEIC on 2026-11-18; see "Verified facts" #5 and #8). The `attachments-incoming` MIME types are `{image/jpeg,image/png,image/webp,image/heic,image/heif}` (`image/heif` because some browsers label iPhone files that way; the server trusts only the bytes); the `attachments` MIME types are `{image/webp}`.
- Magic numbers: JPEG `FF D8 FF`; PNG `89 50 4E 47 0D 0A 1A 0A`; WebP `52 49 46 46 ?? ?? ?? ?? 57 45 42 50` ("RIFF" + 4 bytes + "WEBP"); HEIC: bytes 4–7 are `ftyp`, and the major brand (bytes 8–11) is `heic` or `heix`, or it is `mif1`/`msf1` and a compatible brand in the `ftyp` box is `heic` or `heix`. Anything else is rejected (AVIF, whose brands are `avif`/`avis`, is not accepted). For JPEG, PNG and WebP, `sharp`'s detected `format` must match the sniffed type.
- HEIC decode (server only, in the confirm route's function):
  - **HEIC bytes never reach `sharp`**, not even `metadata()`: sharp's prebuilt libvips has a native libheif 1.23.5 parser, and keeping HEIC parsing inside WebAssembly is the containment (Verified facts #8).
  - `libheif-js/wasm-bundle` (libheif-js 1.23.5) runs in a `node:worker_threads` Worker, one per image, started with `resourceLimits: { maxOldGenerationSizeMb: 256 }`. The worker sets `console.log` to a no-op before loading the library (the library prints "Could not parse HEIF file …" on bad input; rule 7).
  - In the worker: `new HeifDecoder().decode(bytes)`; take the image whose `is_primary()` is true (not `images[0]`: `heic-decode` takes the first one, which is the wrong picture in Nokia conformance file C007); refuse when `width * height > 50_000_000` **before** `display()` allocates pixels; `display()` to RGBA; free every image handle and the decoder in `finally`; post the pixels back as a transferred `ArrayBuffer`.
  - The parent terminates the worker after **10 seconds** (`HEIC_DECODE_TIMEOUT_MS = 10_000`) and rejects the image with reason `decode`. A worker `error` or `exit` before a message, no primary image, too many pixels or a failed `display()` are all `decode`. None of them may throw out of `confirmUploads`.
  - The pixels then go through the same pipeline as the other types: `sharp(rgba, { raw: { width, height, channels: 4 }, limitInputPixels: 50_000_000 })` and the chain below. libheif has already applied the HEIF rotation and mirror, so `autoOrient()` has nothing to do. The pixels carry no colour profile, so Display P3 photos are treated as sRGB (slightly duller colours; accepted for support photos).
  - The confirm route exports `maxDuration = 60` (3 images × 10 s decode, plus downloads and uploads, with margin).
- Re-encoding: `sharp(bytes, { limitInputPixels: 50_000_000, failOn: "error" }).autoOrient().resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 })`. `keepMetadata`, `withMetadata` and `withExif` are never called, so EXIF, GPS, XMP and ICC are dropped and the output is sRGB. (`limitInputPixels` 50 MP and `quality` 80 were this plan's choices; the owner accepted them on 2026-11-18.)
- Storage paths:
  - clean file: `storage_path = <ticket_id>/<gen_random_uuid()>.webp`, set when the slot is created;
  - quarantine object: `<ticket_id>/<attachment id>`.
  - No original file name is stored anywhere.
- Limits (addendum §5.2, owner-approved):
  - 3 images per message and 20 per ticket (pending + ready rows);
  - 10 slot requests per link per hour (key `case:attach:<link id>`);
  - 10 confirm calls per link per hour (key `case:confirm:<link id>`; this plan's choice, accepted by the owner on 2026-11-18).
- Timers:
  - a signed view URL lasts `60` seconds;
  - quarantine: `pending` and `rejected` rows, and `attachments-incoming` objects, older than 1 hour are removed by the daily cron;
  - `ready` rows never attached to a message are removed after 24 hours (this plan's choice, accepted by the owner on 2026-11-18);
  - a confirm on a `pending` row older than 1 hour rejects it.
- Signed upload URLs from `createSignedUploadUrl` are valid for 2 hours and cannot be shortened in 2.119.1. The object sweep therefore works on `storage.objects.created_at`, not only on rows.
- Every new table and function is revoked from `public, anon, authenticated` and granted to `service_role` only. The one exception is the staff `select` policy on `attachments` (through `is_staff()`). Functions use `set search_path = ''` and schema-qualified names, and are SECURITY INVOKER.
- Migrations start at `20261118000014`. Schema changes go through migrations only (DB-SUPA-002). Buckets are created by migration; `supabase/config.toml` gets no `[storage.buckets]` entries, so there is one source.
- Logs and events follow rule 7: ticket number, ids and counts only. Never a file name, image bytes, token or personal data. Events: `attachment_added` `{ count, ids }` and `attachment_rejected` `{ id, reason }`, where `reason` is one of `type`, `size`, `decode`, `missing` or `expired`.
- Replies (owner, 2026-11-18): a reply needs text **or** at least one image. A reply with images and no text is allowed; a body that is empty or all whitespace is then stored as `''`. A reply with neither text nor images stays 422 `fields:["body"]`. Text, when given, is still at most 5000 characters. Staff messages and intake messages keep the 1–5000 rule.
- Backup (owner, 2026-11-18, against SEC-SUPA-013): **neither attachment bucket is backed up.** Reason: the images are short-lived support evidence that is deleted with its ticket, and a backup would keep copies after erasure ("Eliminar caso", erasure and retention). A lost image does not lose the case text. A4 records this line in the threat model and the backup plan.
- Interface copy (addendum §5.5, HEIC kept):
  - "Adjuntar imágenes"
  - hint: "Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una"
  - "Quitar"
  - "No pudimos usar esta imagen"
  - "Ya alcanzaste el máximo de imágenes"
  - alt text: "Imagen adjunta N de M"
- Dependency: `sharp` pinned exactly at `0.35.5`, the version `next@16.4.6` already installs, so `npm ls sharp` shows a single deduped copy. It gets a K087 record, `docs/registers/dependencies/DEP-sharp.json` (Apache-2.0; libvips LGPL-3.0 is covered by the owner's licence judgement of 2026-11-18).
- Dependency: `libheif-js` pinned exactly at `1.23.5` (`npm install --save-exact libheif-js@1.23.5`; integrity `sha512-umXZPthnWZtF3iG/5mQG+AZ2V6i0UeYpo3z2CkggTEgL8dKmIIwJT6TDuAMuabXa1yTW8uJ1ZAgR+CxNTklYYw==`). No other new package: `heic-decode` is not used (it decodes the first image, not the primary one, and adds nothing else). It is added to `serverExternalPackages` in `next.config.ts`, so it stays an unmodified, separate package in `node_modules` and is never bundled or minified into the app's chunks. It is imported only from `src/server/heic-worker.ts`, and `src/server/heic-decode.ts` starts with `import "server-only"`. It gets a K087 record, `docs/registers/dependencies/DEP-libheif-js.json`, with a licence review the owner must confirm (A2 Step 12). **The CSP does not change for HEIC**: nothing HEIC-related runs in the browser.
- Records:
  - tasks `TASK-009`…`TASK-012` (A1–A4);
  - requirement `REQ-008`;
  - test cases `TC-018` onward. TC-015–TC-017 already exist, so numbering continues from 018.
- Scope:
  - local repository and local Supabase (Docker) only, with test data;
  - nothing pushed, no cloud change;
  - the hosted checks below are listed for the deploy task, which needs its own go-ahead.

## Verified facts (checked 2026-11-18)

1. **`createSignedUploadUrl(path, options?: { upsert: boolean })`** returns `{ signedUrl, token, path }`. The URLs "are valid for 2 hours", and there is no expiry option. Sources: `node_modules/@supabase/storage-js` 2.119.1 `dist/index.d.mts`, and https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl.
2. **`uploadToSignedUrl(path, token, fileBody, fileOptions?)`** sends `PUT <storage>/object/upload/sign/<bucket>/<path>?token=…` with `x-upsert` and `content-type`. The browser therefore sends a plain `fetch(signedUrl, { method: "PUT", body: file, headers: { "content-type": file.type, "x-upsert": "false" } })` and needs no Supabase client. Source: storage-js 2.119.1 `dist/index.mjs`. **Not verified:** whether the hosted gateway takes the PUT without an `apikey` header. A2's integration test pins it on the local stack; the deploy task re-checks it on the hosted project.
3. **`createSignedUrl(path, expiresIn)` / `createSignedUrls(paths, expiresIn)`**: `expiresIn` is in seconds. Source: https://supabase.com/docs/reference/javascript/storage-from-createsignedurl. **`remove(paths)`** sends `DELETE /object/<bucket>` with `{ prefixes }`, up to 1000 per call. Sources: storage-js `dist/index.mjs`, and https://supabase.com/docs/guides/storage/management/delete-objects. **Not verified:** what `remove` does for a missing path. A4 pins it.
4. **Buckets and access:**
   - `storage.buckets` has `file_size_limit` and `allowed_mime_types` (https://supabase.com/docs/guides/storage/schema/design), and buckets may be created with `insert into storage.buckets` (https://supabase.com/docs/guides/storage/buckets/creating-buckets).
   - The storage schema is otherwise read-only. Deleting objects in SQL orphans the files, so every delete goes through the Storage API; SQL only reads `storage.objects`.
   - For a private bucket, "all operations are subject to access control via RLS policies", "Storage does not allow any uploads to buckets without RLS policies", and "Service keys entirely bypass RLS policies" (https://supabase.com/docs/guides/storage/buckets/fundamentals, https://supabase.com/docs/guides/storage/security/access-control). No policy therefore means no access for anon or authenticated. A1's pgTAP pins this.
   - `config.toml [storage.buckets.<name>]` accepts `public`, `file_size_limit` and `allowed_mime_types` (https://supabase.com/docs/guides/local-development/cli/config). It is not used, because the migration is the single source.
5. **HEIC: sharp's prebuilt binaries cannot decode it; HEIC is kept through a separate decoder (#8).**
   - The sharp 0.35.5 prebuilt binaries in `node_modules` report `heif` input suffixes `[".avif"]` only.
   - `sharp.versions` lists `heif 1.23.5` and `aom` but no `de265` (the HEVC decoder).
   - `heif({ compression: "hevc" })` fails with "heifsave: Unsupported compression".
   - Decoding a real HEVC `.heic` with sharp 0.35.5 fails with "Support for this compression format has not been built in: HEVC (a suitable decoder plugin is libde265)". `metadata()` does read the container (`format: "heif"`, `compression: "hevc"`, `exif` present), which tests may use on trusted fixtures only.
   - The install page lists the prebuilt formats as "JPEG, PNG, Ultra HDR, WebP, AVIF, TIFF, GIF and SVG (input)" (https://sharp.pixelplumbing.com/install). The output page says "Support for patent-encumbered HEIC images using hevc compression requires the use of a globally-installed libvips compiled with support for libheif, libde265 and x265" (https://sharp.pixelplumbing.com/api-output).
6. **sharp metadata:** re-encoding a JPEG that carried EXIF with GPS (made with `withExif`) through the pipeline above produced WebP whose `metadata()` has no `exif`, `icc` or `xmp`. Checked locally with sharp 0.35.5.
7. **sharp on Next.js 16 / Vercel:**
   - `sharp` is on Next's automatic `serverExternalPackages` list (https://nextjs.org/docs/app/api-reference/config/next-config-js/serverExternalPackages, updated 2025-12-05).
   - lovell/sharp#4567 (sharp 0.35.3 with Turbopack on Vercel: `ERR_DLOPEN_FAILED libvips-cpp.so`) was closed on 2026-08-26 as "fixed downstream in the latest versions of Next.js 15 and 16". The same thread says two libvips versions in one tree cause the same error, which is why sharp is pinned to Next's own 0.35.5.
   - **Not verified:** a Vercel deployment running sharp 0.35.5 with Next 16.4.6. The deploy task runs one confirm on a preview deployment before the flag can be turned on.
8. **HEIC options (checked 2026-11-18).** Sources: the npm registry (`npm view`), the projects' GitHub repositories and their GitHub security advisories, OSV (`api.osv.dev`), https://vercel.com/docs/functions/limitations.
   - **Components and licences:**
     - `libheif-js` 1.23.5 (published 2026-10-04; one maintainer, kirilv; repository catdad-experiments/libheif-js, last push 2026-10-04). npm `license` field `LGPL-3.0`. It is an Emscripten build of libheif made "without modification to source or build scripts" (catdad-experiments/libheif-emscripten README), from libheif commit `413e2a87` (version 1.23.5). The bundled `LICENSE` is libheif's.
     - libheif 1.23.5: "distributed under the terms of the GNU Lesser General Public License" (README), version 3 or later per the source headers: **LGPL-3.0-or-later**.
     - libde265, compiled into the same WebAssembly file: **version 1.0.15** (`build-emscripten.sh` default `LIBDE265_VERSION=1.0.15` at that commit, and `de265_get_version()` returns "1.0.15" at run time). **LGPL-3.0-or-later** (COPYING and source headers). AOM, OpenJPEG, uncompressed and WebCodecs are off in that build, so only HEVC decoding is compiled in.
     - `heic-decode` 2.1.0 (ISC, 2025-07-04) and `heic-convert` 2.1.0 (ISC, 2023-11-30) are thin wrappers over `libheif-js`; not used (see the `libheif-js` dependency line in Global Constraints).
     - `heic-to` 1.6.7 (2026-10-27, LGPL-3.0): browser-only (Web Worker and canvas); its header says "Build from libheif 1.23.7 with LIBDE265_VERSION=1.0.16". It is pure JavaScript (no WebAssembly), so it would need `worker-src blob:` (it starts a Worker from a blob URL), not `'wasm-unsafe-eval'`; its default build also uses `eval`, its `heic-to/csp` build does not.
     - `heic2any` 0.0.4 (2023-03-29, labelled MIT but it bundles an old libheif, which is LGPL; repository last pushed 2024-04-11): not maintained.
   - **Comparison:**

     | | (a) Server: `libheif-js` decode, then sharp → WebP | (b) Browser: `heic-to` converts before upload | (c) sharp with a custom libvips (libheif + libde265) |
     |---|---|---|---|
     | Licences | libheif-js `LGPL-3.0`; libheif and libde265 LGPL-3.0-or-later; sharp Apache-2.0; libvips LGPL-3.0 (already judged) | heic-to LGPL-3.0 (libheif, libde265 inside) | libvips, libheif, libde265 LGPL-3.0-or-later |
     | Code conveyed to users | No: runs in the function only | **Yes**: about 3.2 MB of LGPL code sent to every browser, which triggers LGPL-3.0's conveying obligations (licence text, notices, source and a way to replace the library) | No |
     | HEVC patents | Official sources: sharp calls HEIC with HEVC "patent-encumbered" (api-output). libheif, libde265 and libheif-js say nothing on patents. No legal advice is given here | Same, and the decoder is distributed to users | Same |
     | Vercel | Fits: 2.0 MB `wasm-bundle.js` (package 8.7 MB) against the 250 MB uncompressed limit; default 2 GB / 1 vCPU, Hobby and Pro; 300 s default maximum duration | No server change; the server would only see JPEG | **Not available**: prebuilt sharp has no HEVC, and a custom libvips means building and shipping native libraries for the Vercel image |
     | Server still verifies | Yes, the same pipeline | Yes: the server must still sniff and re-encode, and must refuse raw HEIC | Yes |
     | Maintenance | libheif-js tracks libheif major.minor, last release 2026-10-04; one maintainer | Active (2026-10-27); one maintainer | Ours to rebuild for every libheif or libde265 fix |
     | Security (untrusted input) | Stale decoders: libheif 1.23.5 is below 1.23.6/1.23.7, which fix high advisories in the core (for example GHSA-48p4-gj45-w9v6, GHSA-2g6j-vhr6-6wrj, GHSA-7qm8-hj35-269r CPU exhaustion; GHSA-74mj-m37q-h3q9 has no fix yet) as well as in plugins that are not compiled in. libde265 1.0.15 is below every fix in 1.0.17–1.1.3, including GHSA-ccfw-29x7-rrx3 / CVE-2026-54240 and GHSA-j2qq-x2xq-g9wr / CVE-2026-54241 (high, heap out-of-bounds read and write), GHSA-g2rg-wj66-w594 / CVE-2026-49295 (high, out-of-bounds write) and GHSA-vv8h-932h-7r86 / CVE-2026-49346 (high, heap overflow). OSV returns no advisory for the npm packages themselves. **Containment:** the decoder runs as WebAssembly, so memory corruption stays inside its own linear memory; it runs in a worker that is killed after 10 s; and its only output is a pixel buffer that sharp re-encodes | Same stale libde265 (1.0.16), but it runs in the sender's browser, and the server never parses HEIC | Native code with no sandbox; it could use patched versions (libheif 1.23.7, libde265 1.1.3), but only if we build them |
     | Effort | Small: one dependency, about 60 lines (worker and wrapper), tests | Medium: client conversion, worker CSP, LGPL notices page, a 3 MB download on the case page | Large, and fragile on every deploy |

   - **Choice: (a).** It keeps every byte of untrusted HEIC on the server, inside WebAssembly, conveys nothing to users, needs no CSP change and fits the existing function. Its known risk is the stale decoder versions above, which the owner must accept (Open questions 1). When `libheif-js` publishes a release built on libheif ≥ 1.23.7, the dependency record is updated and the version bumped.
   - **Experiment (throwaway, `/tmp/claude-1000/heic-research`, Node 24.22.3, sharp 0.35.5, libheif-js 1.23.5, an 8-core laptop under WSL2; Vercel runs on 1 vCPU, so expect slower):**
     - Samples: `https://raw.githubusercontent.com/strukturag/libheif/v1.23.5/examples/example.heic` (sha256 `7f8b363e…f3f2`, 1280×854, two images); Nokia conformance files `https://raw.githubusercontent.com/nokiatech/heif/gh-pages/content/conformance/C001.heic`–`C012.heic` (C007 is a 2560×1440 primary image with other images before it); four files from libheif's `fuzzing/data/corpus` at v1.23.5; and HEICs generated with pillow-heif 1.8.1 (libheif 1.23.6, x265): 4032×3024 (12.2 MP, 1.9 MB) with EXIF Make "Apple", Model "iPhone 15" and a GPS IFD (4°35′56.57″N 74°4′51.3″W), a 64×48 copy with the same EXIF, an 8064×6048 (48.8 MP) image and a 8000×7000 (56 MP) image.
     - 12 MP with GPS: parse 29 ms, HEVC decode 1.15 s, sharp resize and WebP 0.37 s, **1.55 s in all**; peak RSS **243 MB** (about 87 MB of it is Node and sharp at rest). Five decodes in a row in one process: 1.5–1.9 s each, RSS up to 357 MB. Inside a worker with the 10 s limit: 1.77 s.
     - 48.8 MP (just under the cap): 3.15 s, peak RSS **675 MB**.
     - Output: WebP 1500×2000; `metadata()` has no `exif`, `icc` or `xmp`, and the bytes contain neither "Exif" nor "GPS". Same for every sample.
     - Primary image: C007 decodes as 2560×1440 only when the primary image is chosen; `heic-decode`'s first image is 1280×720.
     - Rejections, none of which crashed the process: 56 MP refused before pixel allocation ("pixels"); a file truncated at 300 kB, a valid header followed by random bytes, plain text, and the fuzz-corpus files all end as "no primary image"; a worker killed after 300 ms stops the decode and the parent carries on.
   - **Not verified:** a real iPhone photo (grid tiles, HDR gain map, depth image) on a Vercel preview; the deploy task runs one, together with #7.

## Review Focus

1. **A file that is not really an image** (HTML or SVG bytes uploaded with `content-type: image/png`, or a real PNG with an HTML payload appended) never reaches the `attachments` bucket as anything but a freshly encoded WebP. The disguised file ends up `rejected` with no object left in either bucket. Pinned by A2 `disguised file is rejected and leaves no object` and `PNG with an appended payload is stored only as fresh WebP`.
2. **A photo with GPS EXIF** comes out with no EXIF, GPS, XMP or ICC data. Pinned by A2 `GPS EXIF is gone after re-encoding`.
3. **Another ticket's attachment id** (or one from another link of the same ticket, or a `pending` id) is refused by confirm, by reply and by the case view, and the other ticket's row and file stay untouched. Pinned by A2 `confirm ignores another ticket's id and leaves it untouched`, A2 `reply refuses another ticket's, another link's or a pending attachment id` and A3 `case view never lists another ticket's attachments`.
4. **Files left behind after a deletion.** After "Eliminar caso", erasure and retention, no object of the ticket remains in either bucket and `storage_deletions` is empty, including when Storage fails once. Pinned by A4 `no file left after <path>` (three cases) and `a Storage failure once leaves the paths queued; the next cron run deletes them`.
5. **The flag off.** Both routes answer 404 without calling Turnstile, the reply refuses `attachmentIds`, the views show nothing, and cleanup still deletes files. Pinned by A2 `flag off: slot and confirm routes answer 404 before Turnstile`, A2 `flag off: reply with attachmentIds is 422`, A3 `flag off: no attachments in the case view or the staff action` and A4 `cleanup runs with the flag off`.
6. **A hostile HEIC** (malformed, truncated, over 50 MP, or one that keeps the decoder busy) ends `rejected` with reason `decode`, leaves no object in either bucket, and neither crashes nor hangs the function. HEIC bytes are never handed to `sharp`. Pinned by A2 `malformed HEIC is rejected without crashing`, `HEIC over 50 MP is rejected before decoding`, `a HEIC decode past the time limit is killed and rejected` and `HEIC bytes never reach sharp`.
7. **An image-only reply** is stored with an empty body only for a requester reply with at least one valid attachment id; an empty reply without images, and an empty staff or intake message, are still refused. Pinned by A2 pgTAP `messages_body_length` assertions and the integration test `reply with images and no text`.

---

### Task 1 (A1, TASK-009): Data and storage

**Files:**
- Create: `supabase/migrations/20261118000014_attachments.sql`
- Create: `supabase/tests/attachments.test.sql`
- Create: `docs/registers/tasks/TASK-009.json`, `docs/registers/requirements/REQ-008.json`, `docs/registers/test-cases/TC-018.json`, `TC-019.json`
- Modify: `docs/security/threat-model.md` (§2 Data map: rows for `attachments` and the two buckets)

**Interfaces:**
- Produces:
  - **Buckets.** Rows in `storage.buckets` `('attachments-incoming', 'attachments-incoming', false, 8388608, '{image/jpeg,image/png,image/webp,image/heic,image/heif}')` and `('attachments', 'attachments', false, 8388608, '{image/webp}')`, inserted with `on conflict (id) do nothing`.
  - **Type** `public.attachment_status` as enum `('pending','ready','rejected')`.
  - **Table** `public.attachments`:
    - `id uuid pk default gen_random_uuid()`
    - `ticket_id uuid not null references public.tickets(id) on delete cascade`
    - `link_id uuid not null references public.case_links(id) on delete cascade`. This column is not in addendum §5.1's table; it implements §5.2 step 4 and §5.6, "the same active link".
    - `message_id uuid references public.messages(id) on delete cascade`
    - `storage_path text not null unique`
    - `width int`, `height int`, `bytes int`
    - `status public.attachment_status not null default 'pending'`
    - `created_at timestamptz not null default now()`
    - check `(status <> 'ready' or (width is not null and height is not null and bytes is not null))`
  - **Indexes** on `(ticket_id)`, `(message_id)` and `(status, created_at)`.
  - **RLS and grants.** RLS is on, with the policy `attachments_staff_select` (`for select to authenticated using (public.is_staff())`). `revoke all … from public, anon, authenticated`, then `grant select to authenticated`, then `grant select, insert, update, delete to service_role`.

- [ ] **Step 1: Write the failing pgTAP test** `supabase/tests/attachments.test.sql` (set up a staff user, a non-staff user and one ticket with a link, as `rls.test.sql` does):

```sql
select is((select public from storage.buckets where id = 'attachments-incoming'), false, 'quarantine bucket is private');
select is((select public from storage.buckets where id = 'attachments'), false, 'clean bucket is private');
select is((select file_size_limit from storage.buckets where id = 'attachments-incoming'), 8388608::bigint, 'quarantine limit 8 MiB');
select is((select allowed_mime_types from storage.buckets where id = 'attachments-incoming'), '{image/jpeg,image/png,image/webp,image/heic,image/heif}'::text[], 'quarantine types');
select is((select allowed_mime_types from storage.buckets where id = 'attachments'), '{image/webp}'::text[], 'clean bucket WebP only');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
           and (qual ilike '%attachments%' or with_check ilike '%attachments%')), 0, 'no storage policy names either bucket');
-- one object row per bucket inserted as postgres (rolled back), then:
set local role anon;            -- count(*) from storage.objects where bucket_id in (both) = 0
set local role authenticated;   -- as the STAFF user's JWT claims: count = 0 too (staff never read Storage directly)
-- attachments table: anon select throws 42501; non-staff authenticated sees 0 rows; staff sees 1;
-- authenticated insert/update/delete throw 42501.
select is(has_table_privilege('anon', 'public.attachments', 'select'), false, 'anon has no privilege on attachments');
select is(has_table_privilege('authenticated', 'public.attachments', 'insert'), false, 'authenticated cannot insert');
select is(has_table_privilege('service_role', 'public.attachments', 'insert'), true, 'service_role writes');
```

- [ ] **Step 2: Run it and confirm it fails.** Run `npx supabase@3.1.0 db reset && npx supabase@3.1.0 test db`. Expected: FAIL. `attachments.test.sql` reports that the relation `public.attachments` does not exist or the bucket rows are null.
- [ ] **Step 3: Write migration `20261118000014_attachments.sql`** with the objects in Interfaces. Header comment: both buckets are private with no policies because only the server reads them (SEC-SUPA-010, reason recorded); the storage schema is read-only except for the bucket insert.
- [ ] **Step 4: Run all database tests.** Run `npx supabase@3.1.0 db reset && npx supabase@3.1.0 test db`. Expected: `Result: PASS`, including the existing `rls.test.sql` assertion "RLS enabled on every public table" and `default_privileges.test.sql`.
- [ ] **Step 5: Write the records.**
  - `REQ-008` ("Photo attachments", `source_ref` set to the addendum, P2, `test_case_ids` `["TC-018" … "TC-028"]`).
  - `TASK-009` in the TASK-005 format: `approval_id` "APR-002", `requirement_ids` ["REQ-008"], `depends_on` ["TASK-005"], `tests` [the pgTAP file].
  - `TC-018` ("buckets are private with 8 MiB and image-only limits (quarantine: JPEG, PNG, WebP, HEIC/HEIF; clean: WebP); anon and authenticated, staff included, read no object of either bucket").
  - `TC-019` ("attachments: RLS on, staff select only, no writes for API roles").
  - The Data map rows in the threat model.
- [ ] **Step 6: Commit.** `git add supabase/ docs/ && git commit -m "feat(db): attachment buckets and table (A1)"`

---

### Task 2 (A2, TASK-010): Upload, check and attach

**Files:**
- Modify: `package.json`, `package-lock.json` (`"sharp": "0.35.5"`, `"libheif-js": "1.23.5"`)
- Modify: `next.config.ts` (`serverExternalPackages: ["libheif-js"]` only; the CSP is not touched)
- Create: `src/lib/attachment-rules.ts`, `src/server/image-check.ts`, `src/server/heic-decode.ts`, `src/server/heic-worker.ts`, `src/server/attachment-storage.ts`, `src/server/attachments.ts`
- Create: `tests/fixtures/heic/gps-64x48.heic` (64×48, about 1 kB, EXIF Make/Model and a GPS IFD), `tests/fixtures/heic/primary-second.heic` (two images: 32×24 first, 64×48 primary second, about 0.7 kB) and `tests/fixtures/heic/README.md` (how they were made: pillow-heif 1.8.1, `quality=60`, `primary_index=1`, run once with `uv run --with pillow-heif`, and each file's sha256). These are the only committed binary fixtures, because nothing in the tree can encode HEVC; every malformed HEIC is derived from `gps-64x48.heic` at test time. pillow-heif is not added to the project.
- Create: `tests/unit/heic-decode.test.ts`
- Create: `src/app/api/case/attachments/route.ts`, `src/app/api/case/attachments/confirm/route.ts`
- Modify: `src/server/env.ts`, `src/server/case-access.ts`, `src/app/api/case/reply/route.ts`, `src/server/log-codes.ts`
- Create: `supabase/migrations/20261118000015_attachment_rpcs.sql`, `supabase/tests/attachment_rpc.test.sql`
- Create: `tests/fixtures/images.ts`, `tests/unit/image-check.test.ts`, `tests/integration/attachments.test.ts`
- Modify: `tests/unit/env.test.ts`, `tests/unit/route-error-logs.test.ts`, `vitest.integration.config.ts` (`ATTACHMENTS_ENABLED: "true"`, `TURNSTILE_SECRET` is already set per test)
- Create: `docs/registers/dependencies/DEP-sharp.json`, `docs/registers/dependencies/DEP-libheif-js.json`, `docs/registers/tasks/TASK-010.json`, `TC-020.json`…`TC-024.json`
- Modify: `docs/design/api-contract.md` (new §3.3, §3.4; §3.2 request and 422), `docs/security/threat-model.md` (§4 rows: disguised file, metadata, attachment tampering, upload cost; entry points)

**Interfaces:**
- Consumes: the `public.attachments` table and the buckets from Task 1; `hitRateLimit`, `verifyTurnstile`, `readJsonObject`, `json`, `notFound`, `rateLimited` and `internalError` (existing).
- Produces:
  - `src/lib/attachment-rules.ts` (shared with the client):

    ```ts
    export const ATTACHMENT_RULES = {
      perMessage: 3, perTicket: 20, maxBytes: 8_388_608, maxSide: 2000, maxPixels: 50_000_000,
      types: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"],
      // Some browsers give iPhone files an empty type; the picker also accepts these extensions.
      extensions: [".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"],
    } as const;
    ```

  - `env.ts`: `attachmentsEnabled(): boolean` (true only for `process.env.ATTACHMENTS_ENABLED === "true"`).
  - `image-check.ts`:
    - `sniffImageType(bytes: Uint8Array): "jpeg" | "png" | "webp" | "heic" | null` (HEIC brands as in Global Constraints)
    - `class ImageRejectedError extends Error { reason: "type" | "size" | "decode" }`
    - `reencodeImage(bytes: Uint8Array): Promise<{ webp: Buffer; width: number; height: number; bytes: number }>`, which throws `ImageRejectedError`. For `"heic"` it calls `decodeHeic` and gives the raw pixels to sharp; HEIC bytes are never passed to `sharp()`.
  - `heic-decode.ts` (`import "server-only"`):
    - `HEIC_DECODE_TIMEOUT_MS = 10_000`
    - `decodeHeic(bytes: Uint8Array, opts?: { timeoutMs?: number; maxPixels?: number }): Promise<{ width: number; height: number; rgba: Uint8Array }>`. It starts one Worker running `heic-worker.ts`, terminates it on timeout, and throws `ImageRejectedError("decode")` for every failure (no primary image, too many pixels, display failure, worker error or exit, timeout).
  - `heic-worker.ts`: the worker body of Global Constraints "HEIC decode". It is the only module that imports `libheif-js`.
  - `attachment-storage.ts`:
    - `INCOMING = "attachments-incoming"`, `CLEAN = "attachments"`
    - `incomingPath(ticketId: string, id: string): string`
    - `createUploadUrl(path: string): Promise<string>`
    - `downloadIncoming(path: string): Promise<Uint8Array | null>` (null when the object is missing)
    - `putClean(path: string, webp: Buffer): Promise<void>` (`contentType: "image/webp"`, `upsert: false`, `cacheControl: "60"`)
    - `removeObjects(bucket: string, paths: string[]): Promise<void>`, which throws `attachment storage failed: <status>`
    - `signedViewUrls(paths: string[]): Promise<Map<string, string>>` (`createSignedUrls(paths, 60)`)
  - `attachments.ts`:
    - `CASE_LIMITS.attach = { limit: 10, windowSeconds: 3600 }` and `CASE_LIMITS.confirm = { limit: 10, windowSeconds: 3600 }`, added to the existing object in `case-access.ts`
    - `type SlotResult = { result: "ok"; slots: { id: string; uploadUrl: string }[] } | { result: "not_found" | "rate_limited" | "closed" | "limit" }`
    - `requestUploadSlots(number: unknown, token: unknown, count: number): Promise<SlotResult>`
    - `type ConfirmResult = { result: "ok"; ready: string[]; rejected: string[] } | { result: "not_found" | "rate_limited" }`
    - `confirmUploads(number: unknown, token: unknown, ids: string[]): Promise<ConfirmResult>`
  - `case-access.ts`: `findActiveLink` is exported for `attachments.ts`. `requesterReply(number, token, body, attachmentIds: string[] = [])` returns `ReplyResult | "invalid_attachments"`.
  - SQL (`20261118000015`; each revoked from public, anon and authenticated, and granted to `service_role`):
    - `public.attachments_create_slots(p_link_id uuid, p_count int) returns jsonb`. It locks the ticket through the active link. It returns null for an inactive link and `{"result":"closed"}` for a closed ticket. When `p_count not between 1 and 3`, or when pending+ready rows plus `p_count` would exceed 20, it returns `{"result":"limit"}`. Otherwise it inserts the `pending` rows and returns `{"result":"ok","ticket_id":…,"ids":[…]}`.
    - `public.attachment_set_result(p_link_id uuid, p_id uuid, p_ready boolean, p_width int, p_height int, p_bytes int, p_reason text) returns boolean`. It updates only a `pending` row with that `link_id`, and writes `attachment_rejected` `{id, reason}` when `p_ready` is false.
    - `public.requester_reply(p_link_id uuid, p_body text, p_status public.ticket_status, p_attachment_ids uuid[] default '{}')`. It drops the 3-argument version. It returns `{"result":"invalid_attachments"}` and stores nothing unless every id is `ready`, `message_id is null`, and has the same `ticket_id` and `link_id`, with `cardinality <= 3` and no duplicates; those rows are locked `for update`. It returns `{"result":"invalid_body"}` and stores nothing when `btrim(p_body) = ''` and `cardinality(p_attachment_ids) = 0`; with images and a blank body it stores `''`. Otherwise it behaves as before, plus `update attachments set message_id` and the event `attachment_added` `{count, ids}`.
    - The constraint `messages_body_length` (from `20261118000002`) is replaced by `check (char_length(body) between 1 and 5000 or (author = 'requester' and body = ''))`, so only a requester message may be empty, and `requester_reply` is the only writer that allows it.
  - Routes (both check the flag first and return 404 when off):
    - `POST /api/case/attachments` takes `{ number, token, count, turnstileToken }`. Order: Turnstile (422 `turnstile`) → `count` an integer 1–3 (422 `{error:"invalid",fields:["count"]}`) → link (404) → limit (429) → `closed` (409 `{error:"closed"}`) → `limit` (409 `{error:"limit"}`). Success is 200 `{ slots: [{ id, uploadUrl }] }`.
    - `POST /api/case/attachments/confirm` takes `{ number, token, ids }`. Order: `ids` must be 1–3 distinct UUIDs (422 `fields:["ids"]`) → link (404) → limit (429). Success is 200 `{ ready, rejected }`.
    - `POST /api/case/attachments/confirm` exports `maxDuration = 60` and `runtime = "nodejs"`.
    - Reply: `attachmentIds` is optional, an array of up to 3 distinct UUIDs. A bad shape, a non-empty array with the flag off, or `invalid_attachments` gives 422 `{error:"invalid",fields:["attachmentIds"]}`. It is checked after the body and before the link. The body rule becomes: a string of at most 5000 characters; blank is allowed only when `attachmentIds` is non-empty (otherwise 422 `fields:["body"]`, as today, and `invalid_body` from the RPC maps to the same answer).

- [ ] **Step 1: Pin sharp and libheif-js.** Run `npm install --save-exact sharp@0.35.5 libheif-js@1.23.5`, then `npm ls sharp libheif-js` and `npm audit --omit=dev`. Expected: `sharp@0.35.5` appears directly and `deduped` under `next`, one copy only; `libheif-js@1.23.5` appears once with no dependencies; the lockfile integrity for libheif-js equals the one in Global Constraints. Add `serverExternalPackages: ["libheif-js"]` to `next.config.ts`.
- [ ] **Step 2: Write the failing unit tests** in `tests/unit/image-check.test.ts`. Fixtures come from `tests/fixtures/images.ts`, built with sharp at test time; no binary files are committed. `jpegWithGps()` uses `withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "4/1 35/1 0/1" } })`.

```ts
it("sniffs JPEG, PNG and WebP by magic number and nothing else", () => {
  expect(sniffImageType(jpegBytes)).toBe("jpeg"); expect(sniffImageType(pngBytes)).toBe("png");
  expect(sniffImageType(webpBytes)).toBe("webp");
  expect(sniffImageType(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
  expect(sniffImageType(svgBytes)).toBeNull(); expect(sniffImageType(avifBytes)).toBeNull();
});
it("GPS EXIF is gone after re-encoding", async () => {
  expect((await sharp(await jpegWithGps()).metadata()).exif).toBeDefined();
  const out = await reencodeImage(await jpegWithGps());
  const m = await sharp(out.webp).metadata();
  expect(m.format).toBe("webp"); expect(m.exif).toBeUndefined(); expect(m.icc).toBeUndefined(); expect(m.xmp).toBeUndefined();
});
it("scales the long side to 2000 px and never enlarges", async () => {
  expect(await reencodeImage(await png(4000, 1000))).toMatchObject({ width: 2000, height: 500 });
  expect(await reencodeImage(await png(300, 200))).toMatchObject({ width: 300, height: 200 });
});
it("rejects 8388609 bytes as size and accepts the bound by size", async () => {
  await expect(reencodeImage(new Uint8Array(8_388_609))).rejects.toMatchObject({ reason: "size" });
});
it("rejects a truncated JPEG as decode and an image over 50 MP as decode", async () => { /* jpeg.subarray(0, 200); png(8000, 7000) */ });
it("PNG with an appended payload is stored only as fresh WebP", async () => {
  const out = await reencodeImage(Buffer.concat([await png(50, 50), Buffer.from("<script>x</script>")]));
  expect(out.webp.subarray(8, 12).toString()).toBe("WEBP"); expect(out.webp.includes(Buffer.from("<script"))).toBe(false);
});
it("sniffs HEIC by its ftyp brands and refuses AVIF", async () => {
  expect(sniffImageType(heicGps)).toBe("heic");                 // tests/fixtures/heic/gps-64x48.heic, read at test time
  expect(sniffImageType(withMajorBrand(heicGps, "mif1", ["heic"]))).toBe("heic");
  expect(sniffImageType(withMajorBrand(heicGps, "avif", ["mif1"]))).toBeNull();
});
```

  In `tests/unit/heic-decode.test.ts` (the fixture's EXIF is checked with `sharp(heicGps).metadata()`, which reads the container without decoding; this is the only place a HEIC goes to sharp, and it is a trusted fixture):

```ts
it("a HEIC with GPS EXIF decodes and comes out clean", async () => {
  const m0 = await sharp(heicGps).metadata();
  expect(m0).toMatchObject({ format: "heif", compression: "hevc" }); expect(m0.exif).toBeDefined(); // GPS IFD present
  const out = await reencodeImage(heicGps);
  expect(out).toMatchObject({ width: 64, height: 48 });
  const m = await sharp(out.webp).metadata();
  expect(m.format).toBe("webp"); expect(m.exif).toBeUndefined(); expect(m.icc).toBeUndefined(); expect(m.xmp).toBeUndefined();
  expect(out.webp.includes(Buffer.from("Exif"))).toBe(false); expect(out.webp.includes(Buffer.from("GPS"))).toBe(false);
});
it("malformed HEIC is rejected without crashing", async () => {
  // each must reject with { reason: "decode" } and the test process stays up:
  // heicGps.subarray(0, 400); heicGps.subarray(0, 32) + 4000 random bytes; ftyp "heic" header + "not an image"; heicGps with its mdat bytes zeroed
  for (const bad of malformedHeics()) await expect(reencodeImage(bad)).rejects.toMatchObject({ reason: "decode" });
  expect((await reencodeImage(heicGps)).width).toBe(64); // the next good file still decodes
});
it("HEIC over 50 MP is rejected before decoding", async () => {
  await expect(decodeHeic(heicGps, { maxPixels: 64 * 48 - 1 })).rejects.toMatchObject({ reason: "decode" });
});
it("a HEIC decode past the time limit is killed and rejected", async () => {
  const t = Date.now();
  await expect(decodeHeic(heicGps, { timeoutMs: 1 })).rejects.toMatchObject({ reason: "decode" });
  expect(Date.now() - t).toBeLessThan(2000);
});
it("HEIC bytes never reach sharp", async () => {
  // vi.mock("sharp") spy: across reencodeImage(heicGps), no call has a first argument that starts with the HEIC ftyp box;
  // the only call has { raw: { width: 64, height: 48, channels: 4 } }
});
it("decodes the primary image, not the first one", async () => {
  expect(await reencodeImage(primarySecond)).toMatchObject({ width: 64, height: 48 }); // heic-decode would give 32×24
});
```

  In `env.test.ts`: `attachmentsEnabled` is false when unset, `""`, `"1"` or `"TRUE"`, and true only for `"true"`.

- [ ] **Step 3: Run the unit tests and confirm they fail.** Run `npm test -- tests/unit/image-check.test.ts tests/unit/heic-decode.test.ts tests/unit/env.test.ts`. Expected: FAIL, with "Cannot find module '@/server/image-check'", "Cannot find module '@/server/heic-decode'" and `attachmentsEnabled is not a function`.
- [ ] **Step 4: Implement `attachment-rules.ts`, `attachmentsEnabled()`, `sniffImageType`, `reencodeImage`, `heic-decode.ts` and `heic-worker.ts`** with the Global Constraints values. Size is checked before decoding. `ImageRejectedError("type")` is thrown when the sniffed type and sharp's `format` disagree (JPEG, PNG, WebP). The worker is started with `new Worker(new URL("./heic-worker.ts", import.meta.url), …)` or the form Next 16.4.6 documents for server workers; **Step 11 proves it under `next build && next start`.** If the worker cannot be bundled, stop and ask the owner; do not fall back to decoding on the main thread without that answer.
- [ ] **Step 5: Run the unit tests and confirm they pass.** Same command. Expected: PASS.
- [ ] **Step 6: Write the failing pgTAP test** `supabase/tests/attachment_rpc.test.sql`. It covers these assertions:
  - `attachments_create_slots` gives `limit` for 0 and for 4, `closed` for a closed ticket, and `limit` when 19 rows exist and `p_count` is 2;
  - `requester_reply` gives `invalid_attachments` for another ticket's ready id, another link's ready id, a pending id, an already-attached id and 4 ids, with no message inserted in each case;
  - a valid reply links the ids and writes `attachment_added` with `count` 2;
  - `has_function_privilege('anon'|'authenticated', …, 'execute')` is false for the three functions;
  - `requester_reply(uuid, text, public.ticket_status)` no longer exists;
  - image-only replies: `requester_reply` with `p_body ''` (and with `'   '`) and one ready id stores a message whose body is `''` and links the id; with `''` and no ids it returns `invalid_body` and inserts nothing;
  - `messages_body_length`: inserting a `staff` message with body `''` as postgres throws `23514`, and so does a `requester` message with body `'   '`; `create_ticket_from_intake` and `staff_reply` with an empty body still fail as before.
- [ ] **Step 7: Write migration `20261118000015`.** Run `npx supabase@3.1.0 db reset && npx supabase@3.1.0 test db`. Expected: `Result: PASS`, and the existing `requester_reply.test.sql` still passes when it calls the function with 3 named arguments.
- [ ] **Step 8: Write the failing integration tests** in `tests/integration/attachments.test.ts`:
  - It reuses the `aTicket` and Turnstile-stub pattern of `case-access.test.ts`.
  - Uploads are real `fetch` PUTs to the returned `uploadUrl` against local Storage, sent without an `apikey` header (Verified facts #2).
  - Helpers: `objectExists(bucket, path)` and `rowsFor(ticketId)`.

```ts
it("slot, upload, confirm: a JPEG ends ready as WebP in attachments, quarantine emptied", async () => {
  // POST /api/case/attachments {count:1} → 200 slots[0]; PUT jpeg → 200; confirm → { ready:[id], rejected:[] }
  expect(row.status).toBe("ready"); expect(row.storage_path).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/);
  expect(await objectExists("attachments", row.storage_path)).toBe(true);
  expect(await objectExists("attachments-incoming", `${t.id}/${id}`)).toBe(false);
});
it("disguised file is rejected and leaves no object", async () => {
  // PUT "<html>…" with content-type image/png → upload accepted by the bucket; confirm → rejected:[id]
  expect(row.status).toBe("rejected"); expect(await objectExists("attachments", row.storage_path)).toBe(false);
  expect(await objectExists("attachments-incoming", `${t.id}/${id}`)).toBe(false);
  expect(events).toContainEqual(expect.objectContaining({ kind: "attachment_rejected", detail: { id, reason: "type" } }));
});
it("the bucket refuses text/html and image/svg+xml content types and 8388609 bytes", async () => { /* each PUT: res.ok false; no object */ });
it("GPS EXIF is gone after re-encoding (stored object)", async () => { /* download clean object; sharp metadata exif undefined */ });
it("an iPhone-style HEIC with GPS ends ready as clean WebP", async () => {
  // PUT gps-64x48.heic with content-type image/heic → confirm → ready:[id]; the clean object is image/webp 64×48 with no exif/icc/xmp
});
it("a malformed HEIC is rejected, leaves no object, and the next confirm still works", async () => {
  // PUT heicGps.subarray(0, 400) with content-type image/heic → confirm → rejected:[id]; event reason "decode"; no object in either bucket;
  // then a valid JPEG on the same link → ready (the function did not crash)
});
it("confirm ignores another ticket's id and leaves it untouched", async () => {
  // ticket B has a pending id with an uploaded object; confirm on ticket A's link with B's id
  expect(res).toEqual({ ready: [], rejected: [bId] }); expect(bRow.status).toBe("pending");
  expect(await objectExists("attachments-incoming", `${b.id}/${bId}`)).toBe(true);
});
it("reply refuses another ticket's, another link's or a pending attachment id", async () => {
  // each: POST /api/case/reply → 422 { error: "invalid", fields: ["attachmentIds"] }; no new message
});
it("reply with two ready ids links them to the new message", async () => { /* message_id set on both; 200 { ok: true } */ });
it("reply with images and no text", async () => {
  // body "" + one ready id → 200, message body "" with the attachment linked; body "" + no ids → 422 fields ["body"]; body "   " + no ids → 422
});
it("limits: count 4 is 422, the 21st image of a ticket is 409 limit, the 11th slot request in an hour is 429", async () => {});
it("closed case: slot request answers 409 closed and creates no row", async () => {});
it("a pending row older than 1 hour is rejected as expired at confirm", async () => {});
it("a cross-origin request without the token answers 404 and creates nothing", async () => {});
it("flag off: slot and confirm routes answer 404 before Turnstile", async () => {
  vi.stubEnv("ATTACHMENTS_ENABLED", "false");
  expect((await postSlots(validBody)).status).toBe(404); expect((await postConfirm(validBody)).status).toBe(404);
  expect(siteverifyCalls).toHaveLength(0);
});
it("flag off: reply with attachmentIds is 422; without them it still answers 200", async () => {});
```

  In `route-error-logs.test.ts`, a forced failure of each new route logs `attachments_create_slots:<code>` or `attachment_storage:unknown` and never an id or token. To support this, add `attachments_create_slots`, `attachment_set_result`, `attachment storage` and `attachment lookup` to `OPERATIONS`, and `count`, `ids` and `attachmentIds` to `FIELDS`.

- [ ] **Step 9: Run the integration tests and confirm they fail.** Run `npx supabase@3.1.0 start && npm run test:integration -- tests/integration/attachments.test.ts`. Expected: FAIL, because `@/app/api/case/attachments/route` is not found.
- [ ] **Step 10: Implement `attachment-storage.ts`, `attachments.ts`, the two routes and the reply changes** with the Interfaces signatures. `confirmUploads` handles each id in turn:
  - It skips any id whose row is not `pending` on this link; that id goes to `rejected` and is not touched.
  - It rejects a row older than 1 hour as `expired`.
  - Otherwise: download, then `reencodeImage`, then `putClean`, then `attachment_set_result(ready)`, then `removeObjects(INCOMING, …)`. A failure of that last call is only logged; the sweep in Task 4 removes the object.
  - On `ImageRejectedError` or a missing object, it calls `attachment_set_result(false, reason)` and removes the quarantine object.
  - Images are handled one after another, never in parallel, so at most one HEIC worker runs per request (peak about 250 MB for a 12 MP photo and about 675 MB at the 50 MP cap, measured in Verified facts #8, against the 2 GB function).
- [ ] **Step 11: Run every suite.** Run `npm run check && npm run test:integration && npx supabase@3.1.0 test db`. Expected: exit 0 for all three, with the new tests passing. Then run `next build && next start` with `ATTACHMENTS_ENABLED=true` and the local stack, and confirm `gps-64x48.heic` through the real routes. Expected: `ready`, the worker file is in `.next` output (or `libheif-js` is loaded from `node_modules` as an external), and no "Could not parse HEIF file" line in the server output for the malformed case. Record it in `docs/test-runs/`.
- [ ] **Step 12: Write the records and docs.**
  - `DEP-sharp.json` in the DEP-zod format: `need` re-encoding (addendum §5.7); `alternatives` none in the tree (Jimp has no WebP encoder; the Supabase image transformation API is on paid plans and keeps nothing out of the browser); `licence` Apache-2.0, with libvips LGPL-3.0 under the 2026-11-18 judgement; `npm audit --omit=dev` result.
  - `DEP-libheif-js.json` in the format of `DEP-img-sharp-libvips-linux-x64.json` (it has a `licence_review`):
    - `version` "1.23.5", `dependency_type` "runtime";
    - `need`: decode HEIC (HEVC) photos to pixels on the server, because sharp's prebuilt libvips has no HEVC decoder (Verified facts #5);
    - `alternatives`: (b) `heic-to` in the browser (conveys LGPL code to every user, needs `worker-src blob:`, still stale libde265 1.0.16); (c) a custom libvips with libheif and libde265 (not available prebuilt on Vercel; native code we would rebuild for every fix); `heic-decode`/`heic-convert` (ISC wrappers over the same library; `heic-decode` picks the first image rather than the primary one); dropping HEIC (refused by the owner, 2026-11-18);
    - `licence`: "LGPL-3.0" as the npm field states (treated as LGPL-3.0-only; the bundled libheif 1.23.5 and libde265 1.0.15 are LGPL-3.0-or-later). Both are on the Review list of SEC-SUPPLY-010;
    - `licence_review.list` "review"; `licence_review.condition`: "Server-only. Loaded only inside a worker thread of the confirm route's Vercel function, never imported by client code (`server-only`), so it is not conveyed to users, which is what triggers LGPL-3.0's obligations. Used unmodified as a separate, replaceable package in `node_modules` (`serverExternalPackages`), not bundled or minified into the app. The emscripten runtime in the bundle is MIT. Accepted on condition that this stays true: revisit if any client bundle includes it, the app ships a distributed artifact (for example a Docker image or `output: standalone` given to others), or the library is modified or vendored.";
    - `licence_review.reviewer`: "Claude (agent), A2; **owner to confirm**". The executor writes the owner's confirmation only from the owner's own words; until then the record says `"owner_confirmation": "pending"` and the flag stays off;
    - `maintenance`: last release 2026-10-04, 1 maintainer (kirilv), repository catdad-experiments/libheif-js; tracks libheif's major.minor;
    - `vulnerabilities`: `npm audit --omit=dev` result, OSV none for the npm package, **and the known advisories of the bundled C libraries** (libheif 1.23.5 below 1.23.6/1.23.7; libde265 1.0.15 below 1.0.17–1.1.3, with the GHSA/CVE ids of Verified facts #8), with the containment (WebAssembly, worker, 10 s, 50 MP, pixels-only output re-encoded by sharp) and the owner's risk acceptance once given;
    - `task_ids` ["TASK-010"].
  - `TASK-010`, with `depends_on` ["TASK-009"].
  - `TC-020` (wrong type, oversize and disguised files rejected, none stored; malformed, over-cap and timed-out HEIC rejected as `decode` without crashing).
  - `TC-021` (GPS and metadata stripped, including from HEIC; WebP at most 2000 px).
  - `TC-022` (another ticket's or link's id refused at confirm and reply).
  - `TC-023` (3/20/10 limits; closed case 409).
  - `TC-024` (flag off: 404 and 422).
  - API contract §3.3 and §3.4, §3.2 additions (image-only reply), and §6 (Supabase Storage integration row).
  - The threat-model rows, plus one for the HEIC decoder: "crafted HEIC exploits a decoder bug (libheif 1.23.5, libde265 1.0.15 have known advisories)": WebAssembly sandbox, worker killed after 10 s, 50 MP cap before allocation, pixels-only output, 8 MiB input cap; residual risk accepted by the owner (Open questions 1).
- [ ] **Step 13: Commit.** `git commit -m "feat(case): photo upload, check and attach behind ATTACHMENTS_ENABLED (A2)"`

---

### Task 3 (A3, TASK-011): Viewing

**Files:**
- Modify: `src/server/case-access.ts` (`getCase`), `src/app/api/case/route.ts` (no change in logic; the response grows)
- Modify: `src/server/staff-queries.ts` (`getTicket`), `src/server/staff.ts`, `src/server/staff-actions.ts`
- Create: `src/app/(staff)/tickets/[number]/attachment-grid.tsx` (client), `src/components/attachment-dialog.tsx` (client, shadcn `Dialog`)
- Modify: `src/app/(staff)/tickets/[number]/page.tsx`, `src/app/c/[number]/CaseView.tsx`
- Create: `src/lib/attachment-picker.ts`, `tests/unit/attachment-picker.test.ts`, `tests/integration/attachments-view.test.ts`
- Modify: `next.config.ts`, `tests/unit/security-headers.test.ts`
- Create: `docs/registers/tasks/TASK-011.json`, `TC-025.json`, `TC-026.json`
- Modify: `docs/design/interface-spec.md` (screens 3 and 4: the states and copy of addendum §5.5; §4 components: Dialog for images), `docs/design/api-contract.md` (§3.1 response, §5 `attachmentUrls`)

**Interfaces:**
- Consumes: `signedViewUrls` and `CLEAN` from `attachment-storage.ts`; `attachmentsEnabled()`; `ATTACHMENT_RULES`; `staffUserId(session)`.
- Produces:
  - `type CaseAttachment = { id: string; url: string; width: number; height: number }`.
  - `CaseMessage` gains `attachments: CaseAttachment[]`.
  - `CaseView` gains `attachmentsEnabled: boolean`. Only `ready` rows with a `message_id` on this ticket are listed, and an empty list is returned when the flag is off.
  - `TicketDetail.messages[n].attachments: { id: string; width: number; height: number }[]`, through RLS (staff select policy), `ready` only.
  - `staff.attachmentUrls(session: SupabaseClient, number: string): Promise<ActionResult<{ urls: Record<string, string> }>>`. It returns `forbidden` without staff and `not_found` when the flag is off or the ticket is unknown. It is exported as a server action in `staff-actions.ts` as `attachmentUrls(number: string)`, with no `refresh()`.
  - `src/lib/attachment-picker.ts`:
    - `checkChosenFiles(files: { type: string; size: number; name?: string }[], alreadyChosen: number): { accepted: number[]; refused: number[]; overLimit: boolean }` (a file with an empty `type` is accepted only when its name ends in `.heic` or `.heif`; the name is never sent or stored)
    - `altText(index: number, total: number): string`, which returns `Imagen adjunta ${index + 1} de ${total}`
    - `PICKER_COPY`, holding the exact strings of Global Constraints.
  - CSP: `img-src 'self' data: blob: <supabase origin>`. Nothing else changes; HEIC needs no CSP change because it is decoded on the server.

- [ ] **Step 1: Write the failing tests.**

```ts
// tests/unit/attachment-picker.test.ts
it("accepts up to 3 JPEG/PNG/WebP/HEIC files of at most 8388608 bytes", () => {
  expect(checkChosenFiles([{ type: "image/heic", size: 10 }, { type: "image/png", size: 8_388_609 }, { type: "image/gif", size: 10 }], 0))
    .toEqual({ accepted: [0], refused: [1, 2], overLimit: false });
  // an empty type is accepted only with a .heic/.heif name: checkChosenFiles([{ type: "", size: 10, name: "IMG_0001.HEIC" }], 0).accepted → [0]
  expect(checkChosenFiles(Array(2).fill({ type: "image/jpeg", size: 1 }), 2).overLimit).toBe(true);
});
it("alt text reads 'Imagen adjunta 1 de 3'", () => expect(altText(0, 3)).toBe("Imagen adjunta 1 de 3"));
it("hint names JPG, PNG, WebP and HEIC", () =>
  expect(PICKER_COPY.hint).toBe("Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una"));
// tests/unit/security-headers.test.ts
it("img-src allows the Supabase origin and nothing else new", async () => {
  // headersFor({ NODE_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co/" }), as the existing test
  expect(csp["img-src"]).toEqual(["'self'", "data:", "blob:", "https://abc.supabase.co"]);
});
// tests/integration/attachments-view.test.ts
it("case view lists the ticket's ready, attached images with 60-second signed URLs", async () => {
  // url contains "/object/sign/attachments/" and a token whose JWT exp - iat === 60
});
it("case view never lists another ticket's attachments, pending or unattached ones", async () => {});
it("attachmentUrls: staff get a URL per ready attachment; no session and non-staff get forbidden", async () => {});
it("signed URLs are made per request: two calls give different tokens", async () => {}); // SEC-NEXT-006
it("flag off: no attachments in the case view or the staff action", async () => {
  // getCase → attachmentsEnabled false, every messages[n].attachments is []; attachmentUrls → { ok: false, error: "not_found" }
});
it("the stored file is served as image/webp", async () => { /* fetch signed URL → content-type image/webp */ });
```

- [ ] **Step 2: Run the tests and confirm they fail.** Run `npm test -- tests/unit/attachment-picker.test.ts tests/unit/security-headers.test.ts && npm run test:integration -- tests/integration/attachments-view.test.ts`. Expected: FAIL (missing module, wrong `img-src`, no `attachments` field).
- [ ] **Step 3: Implement `getCase`, `getTicket`, `attachmentUrls`, `attachment-picker.ts` and the CSP change.** `getCase` signs every listed path in one `createSignedUrls` call, after the existing rate-limit hit.
- [ ] **Step 4: Build the UI.**
  - **Case page.** The "Adjuntar imágenes" button is a labelled `<label>` + `<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" multiple class="sr-only">`, usable by keyboard, and shown only when `attachmentsEnabled` is true. It is enabled once Turnstile has passed.
  - Choosing files makes one slot request (with that Turnstile token, then `resetCaptcha()`), then PUTs the files with a progress state, then calls confirm.
  - Each chosen image shows a preview (`URL.createObjectURL`) with "Quitar". Browsers other than Safari cannot show a HEIC preview, so a HEIC (or any image whose preview fails to load) shows a neutral placeholder with the same alt text until confirm returns; no HEIC decoder is sent to the browser. "Quitar" only drops the id from `attachmentIds`.
  - States are announced through the existing `aria-live` region.
  - The reply sends `attachmentIds` with a fresh Turnstile token. The send button is enabled when the text is non-blank **or** at least one image is `ready` (owner, 2026-11-18).
  - **Both views** show an image-only message as its thumbnails with no empty text bubble.
  - **Both views.** A thumbnail grid sits under each message. Images use `<img>` with `altText` and never `dangerouslySetInnerHTML`. A click opens `AttachmentDialog`, which uses the existing Dialog's keyboard rules. The staff grid calls `attachmentUrls` on mount and again when the dialog opens, because the URLs expire after 60 s.
- [ ] **Step 5: Run every suite.** Run `npm run check && npm run test:integration`. Expected: exit 0.
- [ ] **Step 6: Check the journey by hand.** Run `next build && next start` with `ATTACHMENTS_ENABLED=true` and the local stack. Attach 2 images (one of them a HEIC), send, and see them in the ticket view and the dialog, using the keyboard only. Send one reply with an image and no text. With the flag unset, neither the button nor the grid appears. Record this in `docs/test-runs/RUN-<date>-NN.txt`. There is no Playwright in the project; this is the existing gap under QA-NEXT-001, carried over.
- [ ] **Step 7: Write the records and docs.**
  - `TASK-011`, with `depends_on` ["TASK-010"].
  - `TC-025` (staff and sender views: signed 60 s, staff check, own ticket only, flag off).
  - `TC-026` (CSP `img-src`).
  - Interface spec screens 3 and 4; API contract §3.1 and §5.
- [ ] **Step 8: Commit.** `git commit -m "feat(view): attachment thumbnails and dialog with 60 s signed URLs (A3)"`

---

### Task 4 (A4, TASK-012): Deletion and cleanup

**Files:**
- Create: `supabase/migrations/20261118000016_attachment_cleanup.sql`, `supabase/tests/storage_deletions.test.sql`
- Create: `src/server/attachment-cleanup.ts`
- Modify: `src/server/staff.ts` (`deleteTicket`), `src/app/api/intake/v1/erase/route.ts` (drain in `after()`), `src/server/housekeeping.ts`, `src/app/api/cron/daily/route.ts` (comment only)
- Create: `tests/integration/attachment-deletion.test.ts`
- Modify: `tests/integration/housekeeping.test.ts` (the summary detail now has 5 keys)
- Create: `docs/registers/tasks/TASK-012.json`, `TC-027.json`, `TC-028.json`
- Modify: `docs/design/api-contract.md` (§4 response, §5 `deleteTicket`, §2.3 erase), `docs/security/threat-model.md` (§4 "Image outlives its ticket"; repudiation events; SEC-SUPA-013 backup line, decided by the owner on 2026-11-18: no backup)

**Interfaces:**
- Consumes: `removeObjects`, `INCOMING`, `CLEAN` and `incomingPath`; the existing `staff_delete_ticket`, `erase_sender_from_intake` and `housekeeping_delete` RPCs, all unchanged.
- Produces (SQL `20261118000016`, revoked from the API roles and granted to `service_role`):
  - **Table** `public.storage_deletions`: `bucket text not null check (bucket in ('attachments','attachments-incoming'))`, `storage_path text not null`, `requested_at timestamptz not null default now()`, `attempts int not null default 0`, `primary key (bucket, storage_path)`. RLS is on with no policy.
  - **Trigger** `attachments_queue_files`, `after delete on public.attachments for each row`. It runs `public.attachments_queue_files()`, which inserts `(CLEAN, old.storage_path)` and `('attachments-incoming', old.ticket_id || '/' || old.id)` `on conflict do nothing`. Row triggers also fire for `on delete cascade` from `tickets`, so all three deletion paths are covered without changing them.
  - `public.storage_deletions_failed(p_bucket text, p_paths text[]) returns void`, which runs `attempts = attempts + 1`.
  - `public.attachments_expire(p_now timestamptz) returns int`. It deletes `pending` and `rejected` rows created before `p_now - 1 hour`, and `ready` rows with `message_id is null` created before `p_now - 24 hours`.
  - `public.attachments_queue_stale_incoming(p_now timestamptz) returns int`. It inserts every `storage.objects` row with `bucket_id = 'attachments-incoming'` and `created_at < p_now - 1 hour` into `storage_deletions`. It only reads `storage.objects`.
- Produces (TS):
  - `drainStorageDeletions(limit = 500): Promise<{ deleted: number; pending: number }>`. It takes the oldest rows, calls one `removeObjects` per bucket, deletes the rows that succeeded, calls `storage_deletions_failed` for the rest, and returns the queue's remaining count.
  - `sweepAttachments(now: Date): Promise<void>`, which runs `attachments_expire`, then `attachments_queue_stale_incoming`.
  - `HousekeepingResult` becomes `{ closed; deleted; pruned; files_deleted; files_pending }`. The order in `runHousekeeping` is retention, auto-close, prune, `sweepAttachments`, `drainStorageDeletions`, then the summary.
  - `deleteTicket` awaits `drainStorageDeletions()` after a successful RPC. A drain failure is logged as `staff: storage cleanup deferred for ${number}` and the result stays `{ ok: true }`.

- [ ] **Step 1: Write the failing pgTAP test** `storage_deletions.test.sql`. Each deletion path must queue both paths of a ticket's attachment:
  - `staff_delete_ticket`, `erase_sender_from_intake` and `housekeeping_delete` each leave 2 `storage_deletions` rows per attachment (the cascade fires the trigger);
  - `attachments_expire` removes a 61-minute-old pending row, a rejected row and a 25-hour-old unattached ready row, and keeps a 59-minute-old pending row and an attached ready row;
  - `attachments_queue_stale_incoming` queues an object created 2 hours ago and not one created 10 minutes ago (insert `storage.objects` rows as postgres in the rolled-back test);
  - anon and authenticated have no privilege on `storage_deletions` or on the three functions.
- [ ] **Step 2: Write migration `20261118000016`.** Run `npx supabase@3.1.0 db reset && npx supabase@3.1.0 test db`. Expected: FAIL before the migration and `Result: PASS` after it.
- [ ] **Step 3: Write the failing integration tests** in `tests/integration/attachment-deletion.test.ts`:
  - Each ticket gets one ready attachment and one pending attachment, with real objects in both buckets.
  - Storage failure is injected through the global `fetch` stub, the same way `case-access.test.ts` stubs Turnstile (supabase-js resolves `fetch` at call time). The first `DELETE` whose URL ends in `/storage/v1/object/attachments` answers 503.

```ts
for (const [label, remove] of [
  ["Eliminar caso", (t) => deleteTicket(staffDb, t.number)],
  ["erasure", (t) => postErase(signedEraseFor(t)) /* then await the after() callback */],
  ["retention", (t) => runHousekeeping(new Date(Date.now() + 400 * 86_400_000))],
] as const) {
  it(`no file left after ${label}`, async () => {
    const t = await ticketWithAttachments();
    await remove(t);
    expect(await objectExists("attachments", t.readyPath)).toBe(false);
    expect(await objectExists("attachments-incoming", t.pendingIncoming)).toBe(false);
    expect(await queued(t)).toBe(0);
  });
}
it("a Storage failure once leaves the paths queued; the next cron run deletes them", async () => {
  failNextStorageDelete();
  expect(await deleteTicket(staffDb, t.number)).toEqual({ ok: true });
  expect(await objectExists("attachments", t.readyPath)).toBe(true);
  expect(await queuedRow(t.readyPath)).toMatchObject({ attempts: 1 });
  const summary = await runHousekeeping(new Date());
  expect(summary.files_deleted).toBeGreaterThanOrEqual(2); expect(summary.files_pending).toBe(0);
  expect(await objectExists("attachments", t.readyPath)).toBe(false);
});
it("removing a path that no longer exists counts as deleted", async () => {}); // pins Verified facts #3
it("cron removes quarantine objects older than 1 hour, including one uploaded after its row was deleted", async () => {});
it("cleanup runs with the flag off", async () => { vi.stubEnv("ATTACHMENTS_ENABLED", ""); /* same assertions as retention */ });
it("the summary event holds counts only", async () => {
  expect(Object.keys(event.detail).sort()).toEqual(["closed", "deleted", "files_deleted", "files_pending", "pruned"]);
});
```

- [ ] **Step 4: Run the integration tests and confirm they fail.** Run `npm run test:integration -- tests/integration/attachment-deletion.test.ts`. Expected: FAIL, because `@/server/attachment-cleanup` is not found or files are still present.
- [ ] **Step 5: Implement `attachment-cleanup.ts` and the calls** in `deleteTicket`, the erase route (`after(() => drainStorageDeletions().catch(...))`) and `runHousekeeping`. Treat a `remove` 404 or "not found" as deleted only if the `removing a path that no longer exists` test shows `remove` reports it as an error.
- [ ] **Step 6: Run every suite.** Run `npm run check && npm run test:integration && npx supabase@3.1.0 test db`. Expected: exit 0 and `Result: PASS`. Record the runs in `docs/test-runs/`.
- [ ] **Step 7: Write the records and docs.**
  - `TASK-012`, with `depends_on` ["TASK-010"].
  - `TC-027` (no file left after each deletion path, including one Storage failure).
  - `TC-028` (quarantine and unattached cleanup; summary counts only).
  - API contract §4 `{ closed, deleted, pruned, files_deleted, files_pending }`.
  - Threat-model rows, and the SEC-SUPA-013 line as the owner decided it on 2026-11-18: "`attachments` and `attachments-incoming`: no backup. Reason: short-lived support evidence deleted with its ticket; a backup would keep copies after erasure. The restore test (SEC-BASE-004) covers the database only and records that the buckets are excluded by this decision." Add the same line to the backup plan if one exists by then.
- [ ] **Step 8: Commit.** `git commit -m "feat(cleanup): delete attachment files with their ticket, retry in cron (A4)"`

---

## Self-review

1. **Spec coverage:**
   - §5.1 is covered by A1, and `storage_deletions` by A4.
   - §5.2 steps 1–4, the limits and the expiry are covered by A2, with the cron part in A4.
   - §5.3 is covered by A3.
   - §5.4 is covered by A4.
   - §5.5 copy and accessibility: A3 Step 4, with the addendum's hint "JPG, PNG, WebP o HEIC" unchanged.
   - §5.6 rows: A2 and A4 docs steps.
   - §5.7: A2 Steps 1 and 12, and Verified facts #5 and #8 (sharp cannot decode HEIC; it is decoded by `libheif-js` on the server instead of being dropped).
   - §6 doc updates: one step in each task.
   - §9 flag: Global Constraints and Review Focus 5.
   - §3 (the adviser's approval naming image attachments) is the owner's gate for turning the flag on, not a build task.
2. **Additions and decisions this plan makes:**
   - the `link_id` column (§5.2.4);
   - the confirm rate limit of 10 per hour;
   - the 24-hour cleanup of unattached `ready` rows;
   - `limitInputPixels` 50 MP and WebP quality 80;
   - an 8 MiB / `image/webp` limit on the clean bucket (SEC-SUPA-010 asks every bucket to set both);
   - an object-based quarantine sweep, because upload URLs live 2 hours;
   - HEIC through `libheif-js` 1.23.5 in a worker (10 s, 50 MP, primary image only), the `serverExternalPackages` entry, `maxDuration = 60` on confirm, and two committed HEIC fixtures;
   - the `messages_body_length` change that lets only a requester message be empty.
3. **Type consistency:** `attachmentsEnabled`, `ATTACHMENT_RULES`, `incomingPath`, `removeObjects`, `signedViewUrls`, `drainStorageDeletions`, `requesterReply(…, attachmentIds)` and `attachmentUrls` have the same names and types in every task that uses them.
4. **Proportion:** the plan gives signatures, SQL contracts and test assertions only; no bodies.

## Owner's answers (2026-11-18)

1. **Image-only replies are allowed:** a reply needs text or at least one image (Global Constraints "Replies"; A2 and A3).
2. **SEC-SUPA-013:** the attachment buckets are **not backed up**. Reason: short-lived evidence deleted with the ticket; a backup would keep copies after erasure (Global Constraints "Backup"; A4 Step 7).
3. **Plan-chosen values accepted:** 10 confirm calls per link per hour, 24-hour cleanup of unattached images, 50-megapixel input cap, WebP quality 80, 8 MB (8 MiB) clean files.
4. **HEIC is kept.** The hint reads "Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una"; decoding follows Verified facts #8, option (a).

## Open questions for the owner

1. **HEIC decoder licence and risk (needed before A2 Step 12 is complete and before the flag is turned on):**
   - confirm the licence judgement in `DEP-libheif-js.json` (LGPL-3.0, server only, unmodified separate package, not conveyed; same reasoning as the libvips judgement of 2026-11-18);
   - accept the residual risk that the bundled decoders are behind their security fixes (libheif 1.23.5 vs 1.23.7; libde265 1.0.15 vs 1.1.3, including high-severity heap overflow advisories), contained by WebAssembly, the 10 s worker, the 50 MP cap and re-encoding; and that HEVC is described by sharp's documentation as "patent-encumbered" (no legal advice is given here). If not accepted, the alternative is to drop HEIC again.
   - **enable prerequisite (task review of A2, 2026-11-18):** the worker's `resourceLimits` cap only the V8 heap, not the decoder's WebAssembly memory (bundle maximum 2 GB) or the pixel buffers, and the 50 MP check reads the HEIF `ispe` size while libde265 allocates from the HEVC stream's own size. Before `HEIC_ENABLED` is turned on, either measure the peak memory of a HEIC whose HEVC stream is larger than its `ispe`, or cap the decoder's memory (`resourceLimits` cannot; for example run the decode in a separate process with a memory limit, or use a libheif-js build with a lower WebAssembly maximum).

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-11-18-help-desk-attachments.md`. After APR-002 is granted, I recommend **subagent-driven** execution. The four tasks hand exact interfaces (RPC signatures, storage helpers) from one to the next, and a shipped mistake here would leak personal images. That cost justifies a fresh reviewer per task.

## Owner decisions (2026-11-18, after the HEIC research)

Karina Vargas Rios decided:
- **HEIC behind its own flag:** HEIC support is built behind `HEIC_ENABLED`, off by default, independent of `ATTACHMENTS_ENABLED`. With it off, HEIC uploads are refused like any unsupported type and the hint reads "JPG, PNG o WebP"; with it on, the hint reads "JPG, PNG, WebP o HEIC". It is switched on only once a `libheif-js` release bundles libde265 ≥ 1.1.3 and libheif ≥ 1.23.7 (the dependency monitors flag it). The threat model records the known decoder advisories and the flag as the control.
- **Licence:** the LGPL-3.0 judgement for `libheif-js` (with libheif and libde265 inside) is confirmed: server-only, never conveyed to users, same as sharp/libvips. Record it in `DEP-libheif-js` with her name and the date.
- **Approval:** APR-002 granted for Tasks A1–A4 (TASK-009…012), local branch only, nothing pushed, everything behind `ATTACHMENTS_ENABLED` (off by default).
