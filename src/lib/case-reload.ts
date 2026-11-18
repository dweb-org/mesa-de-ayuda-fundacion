// The sender's case page reloads the case quietly after a reply is sent. Only
// a loaded case replaces what the page shows; a reload that fails (network,
// 429, 500 or a link revoked meanwhile) keeps the page as it is, so the reply
// form and its "Respuesta enviada" stay on screen. The next action reports the
// problem.
export function afterQuietReload<T extends { kind: string }>(current: T, next: T): T {
  return next.kind === "ready" ? next : current;
}
