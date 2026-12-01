# Interface specification: Mesa de ayuda

**Status:** approved by the owner on 2026-11-18 ("use the corrected tokens and add the mockup") · **Design:** `docs/superpowers/specs/2026-11-18-help-desk-design.md` · **Mockup:** `docs/design/mockups/help-desk-board.png` (a generated board: the layout and states are binding; the text in the image is not, and this document's copy wins) · **Operations:** `docs/design/api-contract.md` (K099 T8) · **Template:** K099 T9

All interface and email text is in Spanish (Colombia). Data in the mockup is fake.

## 1. Journeys by role

| Role | Journey |
|---|---|
| Owner (staff) | Log in → inbox → filter or search → open ticket → reply, add an internal note or change status → back to the inbox |
| Admin (staff, role `admin`) | As the owner above, plus "Reenviar enlace" and "Eliminar caso", and the "Equipo" sidebar link and screen (`/equipo`) |
| Lector (staff, role `lector`) | Log in → inbox → filter or search → open ticket → read the thread and view photos → add an internal note → back to the inbox. No reply, no status change, no ticket actions (spec 2026-11-30-staff-accounts §5.2) |
| Sender (candidate, volunteer, manager) | Fill in the form on their site → see the neutral confirmation → receive the email → open the case page from the link → read and reply |

## 2. Navigation

- **Staff routes:** `/login`, `/cuenta/olvide`, `/cuenta/enlace`, `/cuenta/contrasena`, `/cuenta/segundo-factor`, `/inbox`, `/tickets/SOP-000123`. The sidebar holds the logo, "Casos", "Equipo" (`/equipo`, users icon; **admin only**, and not shown while the page is still checking the caller) and the dark-mode switch. The mockup's "Configuración" item is **dropped** (nothing in version 1 needs it).
- **Sender route:** `/c/SOP-000123#k=<token>`. The token stays after `#` and never goes in the path or query (spec §5.6). The mockup proposal's `caso/[token]` route is **rejected** for this reason.

## 3. Screens

Each screen uses only the operations of plan Tasks 3–5. Every screen has the states listed. Validation messages are text next to the field, never colour alone.

| # | Screen | Purpose and content | States |
|---|---|---|---|
| 1 | Login (desktop, mobile) | Email, password and Turnstile (a new check after each answer); link "¿Olvidaste tu contraseña?" to `/cuenta/olvide`; no sign-up or social login | Default; submitting; "Correo o contraseña incorrectos." (also for a failed check); "La verificación no está disponible en este momento." without a site key; with `?motivo=sesion` (a staff page closed the session: 30 minutes idle, 12 hours since login, or cut off), the notice "Tu sesión se cerró por inactividad o por tiempo. Vuelve a entrar." above the form (any other `motivo` shows nothing) |
| 1a | Two-factor step (`/cuenta/segundo-factor`) | **Set up** (no authenticator yet, setup window open): a short explanation and "Configurar la aplicación", then the QR code (as an image), the secret as text for manual entry and one code field with "Confirmar". **Enter the code** (authenticator set up): one code field with "Verificar". The code field is numeric (`inputMode="numeric"`, `autoComplete="one-time-code"`, 6 digits). Anyone with no step open, or without the proof of a password entered in the last 10 minutes in this browser, is signed out and sent to `/login` | Loading; preparing; verifying; "El código no es válido. Intenta de nuevo." (the one message for every refusal at this step: wrong, already used or over-the-limit code, or a person no longer allowed in); set-up refused ("No puedes configurar la verificación ahora. Vuelve a entrar o pide ayuda a quien administra la mesa."); set-up failed ("No pudimos empezar la configuración. Intenta de nuevo.") |
| 1b | Account link (`/cuenta/enlace`, TASK-021) | The page of the invitation and password-reset emails. It does nothing on the server: the client reads `t` and `tipo` from the URL fragment, removes the fragment from the address bar (`history.replaceState`) and shows one button, "Continuar", that posts them in hidden fields. Then the password (invited person) or the two-factor code (password reset) | Loading; "Este enlace no está completo. Ábrelo de nuevo desde el correo." (no token in the fragment); "Un momento…"; "El enlace ya se usó o venció." |
| 1c | Set password (`/cuenta/contrasena`) | "Elige tu contraseña": "Contraseña nueva" and "Repite la contraseña" (`autoComplete="new-password"`, 12–1024 characters; the repeat is checked in the browser only), "Guardar contraseña". Only for an invited person right after their link or a member right after the code; a member who still has to enter the code is sent to `/cuenta/segundo-factor?siguiente=contrasena`, staff whose code is older to `/inbox`, anyone else is signed out and sent to `/login`. Then the authenticator set-up (invite) or `/inbox` (reset) | Loading; saving; "Las contraseñas no coinciden."; "La contraseña debe tener entre 12 y 1024 caracteres."; "La contraseña nueva debe ser distinta de la anterior."; "No pudimos guardar la contraseña. Intenta de nuevo."; "No puedes cambiar la contraseña ahora. Abre de nuevo el enlace del correo o vuelve a entrar." |
| 1d | Forgot password (`/cuenta/olvide`) | Email and Turnstile (a new check after each answer), "Enviar enlace", link "Volver a entrar". The text says the link needs the authenticator app | Default; sending; always "Si el correo corresponde a una cuenta, te enviamos un enlace."; "La verificación no está disponible en este momento." without a site key |
| 2 | Inbox | Status counts at the top; search by number or subject; filters for status, source and sender kind; table with number, subject, source, sender kind, status badge, age and "Correo no enviado"; newest activity first; pagination | Loading skeleton; populated; empty ("No hay casos con estos filtros."); error ("Ocurrió un error al cargar los casos. Intenta de nuevo." with "Actualizar") |
| 2a | Equipo (`/equipo`, admin only; TASK-022) | "Invitar" card: "Nombre", "Correo", "Rol" (select: "Lectura y notas" = `lector`, preselected; "Administración" = `admin`), "Invitar", then a confirm dialog naming the person, the email and the role. Table: name ("(tú)" on the caller's row), email, role, "Segundo factor" ("Configurado" / "Sin configurar"), "Último ingreso" (date or "Nunca"), state badge ("Invitación pendiente", "Activa", "Sin acceso"). Per-row actions, each behind an alert dialog: invited → "Reenviar invitación" and "Quitar acceso"; active → "Restablecer segundo factor" and "Quitar acceso" (destructive); removed → "Restaurar acceso". The caller's own row has no actions. A lector is sent to `/inbox`; hiding controls is not the control, every action checks the admin role on the server | Loading skeleton; populated; load error ("Ocurrió un error al cargar el equipo. Intenta de nuevo." with "Actualizar"); invite field error ("Escribe el nombre (hasta 80 caracteres) y un correo válido."); sending; toasts: "Enviamos la invitación a …", "Enviamos una invitación nueva.", "Restablecimos el segundo factor y le avisamos por correo.", "Quitamos el acceso.", "Restauramos el acceso."; partial (warning toast): email not sent, or factors not deleted ("Cerramos sus sesiones, pero no se pudo borrar su aplicación de autenticación. Intenta de nuevo."); refusals: "Ese correo ya tiene una cuenta.", "Debe quedar al menos una persona con rol de administración.", "No puedes hacer esto con tu propia cuenta.", "No se pudo completar la invitación y puede haber quedado una cuenta sin usar con ese correo. Quien administra el proyecto puede borrarla en el panel de Supabase (Authentication → Users); después invita de nuevo.", "Esta acción ya no aplica a esta persona. Actualiza la página.", "No se pudo completar la acción. Intenta de nuevo." |
| 3 | Ticket view | Header with number, subject and status select; thread oldest first, with internal notes shaded and labelled "Nota interna", each staff message under its author's name (removed members included; "Equipo" when the message has no author); composer tabs "Respuesta" / "Nota interna" with a 0/5000 counter and "Enviar y dejar en…" (default "Esperando a la persona"); side panel with the sender's name, email, reference, kind and source, plus dates; "Reenviar enlace" (confirm dialog: "Los enlaces anteriores dejarán de funcionar."; it is the only action that revokes links, a reply keeps earlier links working) and "Eliminar caso" (destructive confirm: cannot be undone). **Lector view:** no status select, a composer for internal notes only (no tabs, no "Enviar y dejar en…"), and no "Reenviar enlace" or "Eliminar caso" (the "Correo no enviado" badge still shows); hiding them is not the control, every action checks the role on the server. While `ATTACHMENTS_ENABLED` is on: a message's images as a thumbnail grid under its text (an image-only reply shows only its thumbnails, no empty text), and a full-size view in a Dialog (see below) | Sending (button disabled); sent toast; send failed (text kept); not found; images: placeholder until the 60-second URLs arrive, "No se pudieron cargar las imágenes. Actualiza la página." when they cannot be had |
| 4 | Sender case page (mobile first) | "Hola, <first name>"; "Caso SOP-000123"; subject; status in plain words; thread without internal notes; reply with a 0/5000 counter and Turnstile; large send button. Never shows the email, the full name or internal notes | Loading; active; reply sent ("Respuesta enviada…", kept on screen even if the quiet reload after it fails); "Enlace no válido" ("Este enlace no abre ningún caso. Revisa que lo abriste completo, tal como llegó en el correo. Si te enviamos un enlace nuevo, usa ese: al reenviarlo, los anteriores dejan de funcionar."); closed ("Este caso está cerrado. Para una consulta nueva, abre un caso nuevo desde el sitio donde lo enviaste."); too many replies ("Espera un momento antes de volver a enviar") |
| 5 | Candidate form (recruitment site) | Candidate code, email, category, subject (≤150), message (≤5000), Turnstile | Default; field errors; submitting; confirmation, always the same ("Si los datos coinciden, recibirás un correo con el enlace a tu caso."); service down (text kept) |
| 6 | Manager form (team panel) | Category, subject, message; the session identifies the manager | As 5, with a plain confirmation |
| 7 | Volunteer form (voluntariado) | Email, category, subject, message, Turnstile | As 5 |
| 8 | Email "Recibimos tu caso SOP-000123" | Short text and a "Ver tu caso" button with the link | — |
| 9 | Email "Tienes una respuesta en tu caso SOP-000123" | One line saying there is an answer, and a "Ver tu caso" button. **Never the answer text.** The mockup's filler text is replaced by this | — |
| 10 | Owner notification | "Nuevo caso SOP-000123 (Reclutamiento)" or "Nueva respuesta en SOP-000123 (Reclutamiento|Voluntariado)". No name, email or case text | — |

**Photo attachments on screens 3 and 4 (addendum §5.3, §5.5; v1.1, only while `ATTACHMENTS_ENABLED` is `true`; built in attachments Task A3).** With the flag off, neither screen shows the button, the hint, a preview or a thumbnail. A reply needs text or at least one image: with an image, the text may be left empty, and the send button is enabled when the text is not blank or at least one image is ready (owner, 2026-11-18), and disabled while an image is still uploading or being checked. Copy:

- button "Adjuntar imágenes";
- hint, which depends on `HEIC_ENABLED` (owner decision 2026-11-18): off (the default) "Hasta 3 imágenes (JPG, PNG o WebP), máximo 8 MB cada una"; on "Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una";
- "Quitar" on each preview; an upload progress state;
- "No pudimos usar esta imagen" (confirm listed it in `rejected`), "Ya alcanzaste el máximo de imágenes" (409 `limit`), and "Espera un momento antes de volver a adjuntar imágenes." (429 on the slot request; the reply's own 429 keeps the existing "Espera un momento antes de volver a enviar.");
- alt text "Imagen adjunta N de M".

Picker and states (screen 4, mobile first):

- "Adjuntar imágenes" is a `<label>` styled as an outline button (44 px high) for a visually hidden, focusable `<input type="file" multiple>`: Tab reaches it, Enter or Space opens the system picker, and the label shows the focus ring. It is enabled once Turnstile has passed (the hint then adds " · Completa la verificación para adjuntar." until it has), and disabled while images are uploading, while sending, and with 3 images chosen (the hint then adds " · Ya alcanzaste el máximo de imágenes."). The `accept` list names HEIC only while `HEIC_ENABLED` is on.
- Choosing files: files of the wrong type, empty or over 8 MiB are refused in the browser ("No pudimos usar esta imagen."); past 3, the extra files are dropped ("Ya alcanzaste el máximo de imágenes."). The rest go in one slot request with the current Turnstile token (which is then reset: the reply needs a fresh one), are uploaded straight to Storage with a progress bar each ("Subiendo…"), then checked ("Revisando…"), then "Lista" or "No pudimos usar esta imagen".
- Each chosen image shows a square preview (`URL.createObjectURL`) with its alt text and a "Quitar" button (accessible name "Quitar: Imagen adjunta N de M"). A HEIC outside Safari, or any image whose preview fails to load, shows a neutral placeholder with the same alt text; no HEIC decoder is sent to the browser. "Quitar" only takes the image out of this reply's `attachmentIds`; the server's unattached-image sweep removes it later.
- Every state change is announced in the reply's existing `aria-live="polite"` region: "Subiendo la imagen…" / "Subiendo las imágenes…", "Imagen lista para enviar." / "Imágenes listas para enviar.", "No pudimos usar esta imagen. Quítala y elige otra.", "Ya alcanzaste el máximo de imágenes.", "Espera un momento antes de volver a adjuntar imágenes." (429 on the slot request), the Turnstile message (422), "No pudimos subir las imágenes. Intenta de nuevo." (network or 500). A 404 shows "Enlace no válido"; 409 `closed` shows the closed notice.

Thumbnails and the full-size view (screens 3 and 4):

- Under each message, a grid of 96 px (112 px from `sm`) square thumbnail buttons, each an `<img>` with alt "Imagen adjunta N de M" (never inline HTML, never `next/image`, `referrerPolicy="no-referrer"`), loaded at once rather than lazily, because a URL lasts 60 s and a lazy thumbnail scrolled to later would request an expired one (at most 20 per ticket). Activating one opens the image Dialog: title "Imagen adjunta N de M", the image at full size within the viewport, "Cerrar" button; focus moves into it, is trapped, Esc or "Cerrar" closes it, and focus returns to the thumbnail. While the URL is loading: "Cargando la imagen…"; if it fails: "No pudimos mostrar la imagen. Ciérrala y vuelve a abrirla."
- URLs last 60 seconds. The ticket view asks `attachmentUrls` when a message's thumbnails mount and again when an image is opened. The case page re-reads the case quietly before opening an image when its URLs are older than 45 seconds.

Screens 5–7 are built by the two PHP sites in their own style (the second plan). The help desk builds screens 1–4 and the email templates 8–10.

## 4. Components (shadcn/ui, style radix-nova)

| Element | Component |
|---|---|
| Sidebar and actions | Button |
| Ticket list | Table |
| Status and warnings | Badge |
| Status counts | Card |
| Search, fields | Input, Label |
| Filters, status choice | Select |
| Messages | Card |
| Composer | Tabs, Textarea |
| Reissue link | Dialog |
| Full-size image (`src/components/attachment-dialog.tsx`) | Dialog |
| Delete | AlertDialog |
| Notifications | Toast (Sonner) |
| Loading | Skeleton |

No new shadcn components are needed: the image view reuses Dialog, and the picker's button is a `<label>` with Button's styles (`buttonVariants`).

## 5. Status badges

Each badge has a text label and an icon, so colour is never the only signal.

| Status | Colour | Icon |
|---|---|---|
| Nuevo | Blue | ● |
| Esperando respuesta del equipo | Amber | ◐ |
| Esperando a la persona | Violet | ○ |
| Resuelto | Green | ✓ |
| Cerrado | Grey | ■ |
| Correo no enviado | Red | ⚠ |

## 6. Design tokens (corrected for WCAG 2.2 AA)

Contrast was computed with the WCAG formula. "On bg" means on `#F8F7FA`.

| Token | Value | Contrast | Note |
|---|---|---|---|
| Primary | `#5146A5` | 7.58 on white; white text on it 7.58 | As proposed |
| Primary hover | `#403687` | white text on it 10.02 | As proposed |
| Background | `#F8F7FA` | — | As proposed |
| Surface | `#FFFFFF` | — | As proposed |
| Border (decorative: cards, dividers) | `#E5E3EB` | 1.27 | As proposed; decorative only |
| **Input border** (fields, selects, checkbox) | **`#929196`** | **3.13 on white** | **New**: WCAG 1.4.11 needs 3:1 for field boundaries; use fields on white surfaces |
| Text primary | `#252334` | 15.34 / 14.38 on bg | As proposed |
| Text secondary | `#706D7D` | 5.03 / 4.72 on bg | As proposed |
| **Success** | **`#15804F`** | **4.96 / 4.65 on bg** | **Corrected** from `#168653` (4.31 on bg) |
| **Warning** | **`#A3600A`** | **4.96 / 4.65 on bg** | **Corrected** from `#A9630B` (4.40 on bg) |
| Destructive | `#C23D45` | 5.19 / 4.86 on bg | As proposed |

- **Typography:** Inter (or the foundation's brand font when supplied). H1 32/36, H2 24/32, H3 18/24, body 16/24, small 14/20.
- **Spacing:** 4, 8, 12, 16, 24, 32, 48 px.
- **Dark mode:** the same token names with dark values. Each pair is checked for the same thresholds before use (Task 4).
- **Implementation:** the tokens go into the shadcn CSS variables in `src/app/globals.css` (`--primary`, `--background`, `--border`, `--input`, …). `--input` takes the input border.

## 7. Accessibility checks (K044)

- **Focus and keyboard:** a visible focus ring on every interactive element; dialogs are keyboard-trapped and close with Esc.
- **Errors and live updates:** errors appear in text and are announced (`aria-live` for the toast and the send result; on the case page the same region announces every upload state and error).
- **Images:** every thumbnail, preview and placeholder has the alt text "Imagen adjunta N de M"; the file input is a real, focusable input with a visible label; the image Dialog follows the Dialog rules above and returns focus to its thumbnail.
- **Touch targets:** at least 24×24 px, and 44×44 px on the case page.
- **Labels:** every field has a visible label.
- **Language:** `lang="es"` on `<html>`.
- **Duplicate sends:** buttons are disabled while sending.

## 8. Open decisions for the owner

- **Link expiry:** the mockup proposal suggests links that expire. The approved design keeps a link valid until "Reenviar enlace" revokes it or retention deletes the ticket; the owner confirmed on 2026-11-18 that a staff reply's new link does not revoke the earlier ones. Shortening that is a design change, not part of this spec.
- **Brand:** the foundation's logo and fonts go in when supplied.

## 9. Limitations

- **Staff on mobile:** the board shows no mobile frames for the staff screens. They use the same layout, stacked, on a single column.
- **Generated mockup:** the image comes from a design tool. Spacing and sizes in the code follow the tokens above, not pixel measurements of the image.
