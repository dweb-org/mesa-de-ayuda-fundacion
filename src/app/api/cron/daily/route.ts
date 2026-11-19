// GET /api/cron/daily: auto-close, retention, pruning and attachment file
// cleanup (expiry, quarantine sweep, queued deletions), once a day.
// Vercel Cron calls this path with GET and sends `Authorization: Bearer
// ${CRON_SECRET}` automatically when the CRON_SECRET env var is set:
// https://vercel.com/docs/cron-jobs/manage-cron-jobs#securing-cron-jobs
// Fails closed: with no CRON_SECRET every call gets 401. Answers counts only.
// Contract: docs/design/api-contract.md.
import { timingSafeEqual } from "node:crypto";
import { runHousekeeping } from "@/server/housekeeping";
import { safeErrorCode } from "@/server/log-codes";

// Explicit, not the platform default: runHousekeeping stops starting file
// batches after FILES_BUDGET_MS (40 s), leaving a margin under this limit.
export const maxDuration = 60;

const HEADERS = { "Cache-Control": "no-store" };
const reply = (status: number, body: unknown): Response => Response.json(body, { status, headers: HEADERS });

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export async function GET(request: Request): Promise<Response> {
  if (!authorized(request)) return reply(401, { error: "unauthorized" });
  try {
    return reply(200, await runHousekeeping(new Date()));
  } catch (error) {
    console.error(`cron: housekeeping failed [${safeErrorCode(error)}]`);
    return reply(500, { error: "internal" });
  }
}
