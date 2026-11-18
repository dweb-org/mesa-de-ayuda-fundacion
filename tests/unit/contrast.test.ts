import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = join(process.cwd(), "scripts", "check-contrast.mjs");
const CSS = join(process.cwd(), "src", "app", "globals.css");

function run(path: string) {
  return spawnSync(process.execPath, [SCRIPT, path], { encoding: "utf8" });
}

describe("design token contrast (interface spec §6)", () => {
  it("every text pair meets 4.5:1 and every field border and focus ring 3:1, in light and dark", () => {
    const result = run(CSS);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("FAIL");
    expect(result.status).toBe(0);
  });

  it("keeps the spec's field border and decorative border", () => {
    const css = readFileSync(CSS, "utf8");
    const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
    expect(root).toContain("--input: #929196;");
    expect(root).toContain("--border: #E5E3EB;");
    expect(root).toContain("--primary: #5146A5;");
  });

  it("fails when a pair drops below the minimum", () => {
    const dir = mkdtempSync(join(tmpdir(), "contrast-"));
    try {
      const bad = readFileSync(CSS, "utf8").replace("--muted-foreground: #706D7D;", "--muted-foreground: #B0AEB8;");
      const path = join(dir, "globals.css");
      writeFileSync(path, bad);
      const result = run(path);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("FAIL light");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
