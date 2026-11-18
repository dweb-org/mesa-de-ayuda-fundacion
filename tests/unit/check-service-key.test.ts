import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(process.cwd(), "scripts", "check-service-key.mjs");
const FAKE_VALUE = "fake-service-role-value-for-test-0123456789";
const dirs: string[] = [];

function run(bundle: string | null, env: Record<string, string> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "check-keys-"));
  dirs.push(cwd);
  if (bundle !== null) {
    const staticDir = join(cwd, ".next", "static", "chunks");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "app.js"), bundle);
  }
  const base = { ...process.env };
  delete base.SUPABASE_SERVICE_ROLE_KEY;
  return spawnSync(process.execPath, [SCRIPT], {
    cwd,
    env: { ...base, ...env },
    encoding: "utf8",
  });
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("scripts/check-service-key.mjs", () => {
  it("exits 0 for a clean bundle", () => {
    const r = run("console.log('hello');", { SUPABASE_SERVICE_ROLE_KEY: FAKE_VALUE });
    expect(r.status).toBe(0);
  });

  it("exits 1 when the variable name is in a bundle", () => {
    const r = run("const k = process.env.SUPABASE_SERVICE_ROLE_KEY;");
    expect(r.status).toBe(1);
  });

  it("exits 1 when the key value is in a bundle, without printing it", () => {
    const r = run(`const k = "${FAKE_VALUE}";`, { SUPABASE_SERVICE_ROLE_KEY: FAKE_VALUE });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).not.toContain(FAKE_VALUE);
  });

  it("exits 1 when .next/static is missing", () => {
    expect(run(null).status).toBe(1);
  });
});
