// Checks the design tokens in src/app/globals.css against WCAG 2.2 AA in both
// themes: 4.5:1 for text on its background, 3:1 for field borders and the
// focus ring (interface spec §6). Prints every pair; exits 1 on a failure.
// Usage: node scripts/check-contrast.mjs [path/to/globals.css]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TEXT = 4.5;
const UI = 3;

// [foreground, background, minimum, optional { alpha }: background is the
// first colour at that alpha over the card, as Tailwind's `bg-x/10` renders it].
const PAIRS = [
  ["foreground", "background", TEXT],
  ["foreground", "card", TEXT],
  ["foreground", "muted", TEXT],
  ["card-foreground", "card", TEXT],
  ["popover-foreground", "popover", TEXT],
  ["muted-foreground", "background", TEXT],
  ["muted-foreground", "card", TEXT],
  ["muted-foreground", "muted", TEXT],
  ["primary-foreground", "primary", TEXT],
  ["primary-foreground", "primary-hover", TEXT],
  ["primary", "card", TEXT],
  ["primary", "background", TEXT],
  ["secondary-foreground", "secondary", TEXT],
  ["accent-foreground", "accent", TEXT],
  ["destructive", "card", TEXT],
  ["destructive", "background", TEXT],
  ["destructive", "destructive", TEXT, { alpha: { light: 0.1, dark: 0.2 } }],
  ["success", "card", TEXT],
  ["success", "background", TEXT],
  ["warning", "card", TEXT],
  ["warning", "background", TEXT],
  ["status-new", "status-new-bg", TEXT],
  ["status-waiting-staff", "status-waiting-staff-bg", TEXT],
  ["status-waiting-requester", "status-waiting-requester-bg", TEXT],
  ["status-resolved", "status-resolved-bg", TEXT],
  ["status-closed", "status-closed-bg", TEXT],
  ["status-mail-failed", "status-mail-failed-bg", TEXT],
  ["sidebar-foreground", "sidebar", TEXT],
  ["sidebar-accent-foreground", "sidebar-accent", TEXT],
  ["sidebar-primary-foreground", "sidebar-primary", TEXT],
  ["foreground", "input", TEXT, { alpha: { dark: 0.3 } }],
  ["muted-foreground", "input", TEXT, { alpha: { dark: 0.3 } }],
  // Fields sit on card surfaces only (spec §6: #929196 is 3.13 on white, 2.93 on the page).
  ["input", "card", UI],
  ["ring", "card", UI],
  ["ring", "background", UI],
];

function block(css, selector) {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`${selector} block not found`);
  const body = css.slice(start, css.indexOf("}", start));
  const vars = new Map();
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) vars.set(m[1], m[2]);
  return vars;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function luminance([r, g, b]) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const blend = (top, alpha, under) => top.map((c, i) => Math.round(c * alpha + under[i] * (1 - alpha)));

export function checkContrast(css) {
  const rows = [];
  for (const [theme, selector] of [["light", ":root"], ["dark", ".dark"]]) {
    const vars = block(css, selector);
    const get = (name) => {
      const v = vars.get(name);
      if (!v) throw new Error(`--${name} missing in ${selector}`);
      return rgb(v);
    };
    for (const [fg, bg, min, opts] of PAIRS) {
      const alpha = opts?.alpha?.[theme];
      if (opts && alpha === undefined) continue;
      const back = alpha === undefined ? get(bg) : blend(get(bg), alpha, get("card"));
      const value = ratio(get(fg), back);
      const label = alpha === undefined ? `${fg} on ${bg}` : `${fg} on ${bg}/${alpha * 100}% over card`;
      rows.push({ theme, pair: label, ratio: Math.round(value * 100) / 100, min, pass: value >= min });
    }
  }
  return rows;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2] ?? "src/app/globals.css";
  const rows = checkContrast(readFileSync(path, "utf8"));
  for (const r of rows) {
    console.log(`${r.pass ? "ok  " : "FAIL"} ${r.theme.padEnd(5)} ${r.ratio.toFixed(2).padStart(5)} (min ${r.min})  ${r.pair}`);
  }
  const failed = rows.filter((r) => !r.pass).length;
  if (failed > 0) {
    console.error(`check-contrast: ${failed} pair(s) below the minimum.`);
    process.exit(1);
  }
  console.log(`check-contrast: ${rows.length} pairs pass.`);
}
