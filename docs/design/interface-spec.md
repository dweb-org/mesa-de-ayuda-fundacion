# Interface specification: Mesa de ayuda

**Status:** approved by the owner on 2026-11-18 ("use the corrected tokens and add the mockup") · **Design:** `docs/superpowers/specs/2026-11-18-help-desk-design.md` · **Mockup:** `docs/design/mockups/help-desk-board.png` (a generated board: the layout and states are binding; the text in the image is not, and this document's copy wins) · **Operations:** `docs/design/api-contract.md` (K099 T8) · **Template:** K099 T9

All interface and email text is in Spanish (Colombia). Data in the mockup is fake.

## 1. Journeys by role

| Role | Journey |
|---|---|
| Owner (staff) | Log in → inbox → filter or search → open ticket → reply, add an internal note or change status → back to the inbox |
| Sender (candidate, volunteer, manager) | Fill in the form on their site → see the neutral confirmation → receive the email → open the case page from the link → read and reply |

## 2. Navigation

- **Staff routes:** `/login`, `/inbox`, `/tickets/SOP-000123`. The sidebar holds the logo, "Casos" and the dark-mode switch. The mockup's "Configuración" item is **dropped** (nothing in version 1 needs it).
- **Sender route:** `/c/SOP-000123#k=<token>`. The token stays after `#` and never goes in the path or query (spec §5.6). The mockup proposal's `caso/[token]` route is **rejected** for this reason.

## 3. Screens

Each screen uses only the operations of plan Tasks 3–5. Every screen has the states listed. Validation messages are text next to the field, never colour alone.

| # | Screen | Purpose and content | States |
|---|---|---|---|
| 1 | Login (desktop, mobile) | Email and password; no sign-up or social login | Default; submitting; "Correo o contraseña incorrectos." |
| 2 | Inbox | Status counts at the top; search by number or subject; filters for status, source and sender kind; table with number, subject, source, sender kind, status badge, age and "Correo no enviado"; newest activity first; pagination | Loading skeleton; populated; empty ("No hay casos con estos filtros."); error ("Ocurrió un error al cargar los casos. Intenta de nuevo." with "Actualizar") |
| 3 | Ticket view | Header with number, subject and status select; thread oldest first, with internal notes shaded and labelled "Nota interna"; composer tabs "Respuesta" / "Nota interna" with a 0/5000 counter and "Enviar y dejar en…" (default "Esperando a la persona"); side panel with the sender's name, email, reference, kind and source, plus dates; "Reenviar enlace" (confirm dialog: "Los enlaces anteriores dejarán de funcionar."; it is the only action that revokes links, a reply keeps earlier links working) and "Eliminar caso" (destructive confirm: cannot be undone) | Sending (button disabled); sent toast; send failed (text kept); not found |
| 4 | Sender case page (mobile first) | "Hola, <first name>"; "Caso SOP-000123"; subject; status in plain words; thread without internal notes; reply with a 0/5000 counter and Turnstile; large send button. Never shows the email, the full name or internal notes | Loading; active; reply sent ("Respuesta enviada…", kept on screen even if the quiet reload after it fails); "Enlace no válido" ("Este enlace no abre ningún caso. Revisa que lo abriste completo, tal como llegó en el correo. Si te enviamos un enlace nuevo, usa ese: al reenviarlo, los anteriores dejan de funcionar."); closed ("Este caso está cerrado. Para una consulta nueva, abre un caso nuevo desde el sitio donde lo enviaste."); too many replies ("Espera un momento antes de volver a enviar") |
| 5 | Candidate form (recruitment site) | Candidate code, email, category, subject (≤150), message (≤5000), Turnstile | Default; field errors; submitting; confirmation, always the same ("Si los datos coinciden, recibirás un correo con el enlace a tu caso."); service down (text kept) |
| 6 | Manager form (team panel) | Category, subject, message; the session identifies the manager | As 5, with a plain confirmation |
| 7 | Volunteer form (voluntariado) | Email, category, subject, message, Turnstile | As 5 |
| 8 | Email "Recibimos tu caso SOP-000123" | Short text and a "Ver tu caso" button with the link | — |
| 9 | Email "Tienes una respuesta en tu caso SOP-000123" | One line saying there is an answer, and a "Ver tu caso" button. **Never the answer text.** The mockup's filler text is replaced by this | — |
| 10 | Owner notification | "Nuevo caso SOP-000123 (Reclutamiento)" or "Nueva respuesta en SOP-000123 (Reclutamiento|Voluntariado)". No name, email or case text | — |

**Photo attachments on screen 4 (addendum §5.5; v1.1, only while `ATTACHMENTS_ENABLED` is `true`).** The server side is built (`docs/design/api-contract.md` §3.2–3.4); the picker, previews and thumbnails are built in attachments Task A3. A reply needs text or at least one image: with an image, the text may be left empty. Copy:

- button "Adjuntar imágenes";
- hint, which depends on `HEIC_ENABLED` (owner decision 2026-11-18): off (the default) "Hasta 3 imágenes (JPG, PNG o WebP), máximo 8 MB cada una"; on "Hasta 3 imágenes (JPG, PNG, WebP o HEIC), máximo 8 MB cada una";
- "Quitar" on each preview; an upload progress state;
- "No pudimos usar esta imagen" (confirm listed it in `rejected`), "Ya alcanzaste el máximo de imágenes" (409 `limit`), and the existing "Espera un momento antes de volver a enviar" (429);
- alt text "Imagen adjunta N de M".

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
| Delete | AlertDialog |
| Notifications | Toast (Sonner) |
| Loading | Skeleton |

No new components are needed.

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
- **Errors and live updates:** errors appear in text and are announced (`aria-live` for the toast and the send result).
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
