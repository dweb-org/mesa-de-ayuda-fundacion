#!/usr/bin/env node
// Smoke test of a deployment (TASK-007, plan Task 7 step 4).
//   SUPPORT_SECRET=<the source's signing secret> [SMOKE_EMAIL=<address>] node scripts/smoke.mjs <APP_URL> <source>
// The secret is read from the environment, never from the command line, so it
// does not show in shell history or the process list.
// 1. Sends one signed synthetic case to POST /api/intake/v1/cases; expects 201 and a SOP- number.
// 2. Reads POST /api/case with a wrong token; expects 404.
// Exits 0 when both pass. It creates one real ticket with synthetic data only
// (sender MDL-SMOKE…, an example.com address unless SMOKE_EMAIL is set); close
// or delete it afterwards. With SMOKE_EMAIL, that real mailbox is stored on the
// ticket and receives the "Recibimos tu caso" email, so use your own mailbox.
import { createHmac, randomBytes, randomUUID } from "node:crypto";

const [appUrl, source] = process.argv.slice(2);
const secret = process.env.SUPPORT_SECRET;
if (!appUrl || !source || !secret) {
  console.error("usage: SUPPORT_SECRET=<secret> node scripts/smoke.mjs <APP_URL> <reclutamiento|voluntariado>");
  process.exit(2);
}
const base = appUrl.replace(/\/+$/, "");
let failed = false;
const check = (ok, label) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failed = true;
};

const body = JSON.stringify({
  request_id: randomUUID(),
  sender_kind: "candidate",
  sender_ref: `MDL-SMOKE${Date.now().toString(36).toUpperCase()}`,
  name: "Prueba Smoke",
  // SMOKE_EMAIL: a mailbox you can read, to check the "Recibimos tu caso" email.
  email: process.env.SMOKE_EMAIL || "smoke-test@example.com",
  category: "otro",
  subject: "Prueba de despliegue (smoke test)",
  message: "Caso sintético creado por scripts/smoke.mjs. Se puede cerrar o eliminar.",
  context: "smoke test",
});
const timestamp = Math.floor(Date.now() / 1000).toString();
const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

const intake = await fetch(`${base}/api/intake/v1/cases`, {
  method: "POST",
  headers: { "content-type": "application/json", "X-Source": source, "X-Timestamp": timestamp, "X-Signature": signature },
  body,
});
const intakeJson = await intake.json().catch(() => ({}));
check(intake.status === 201, `intake answers 201 (got ${intake.status})`);
check(/^SOP-\d{6}$/.test(intakeJson.number ?? ""), `intake returns a SOP- number (${intakeJson.number ?? intakeJson.error ?? "none"})`);

if (intakeJson.number) {
  const wrongToken = randomBytes(32).toString("base64url");
  const read = await fetch(`${base}/api/case`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ number: intakeJson.number, token: wrongToken }),
  });
  check(read.status === 404, `case read with a wrong token answers 404 (got ${read.status})`);
}

process.exit(failed ? 1 : 0);
