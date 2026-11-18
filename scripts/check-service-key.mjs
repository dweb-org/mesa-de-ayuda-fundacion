// K060 CHK-SERVICE-KEY-CLIENT: fail when a client bundle can reach the service key.
// Run after `next build`. Scans .next/static/** for the variable name and, when
// SUPABASE_SERVICE_ROLE_KEY is set, for its value. Never prints the value.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = join(process.cwd(), ".next", "static");
const NAME = "SUPABASE_SERVICE_ROLE_KEY";
const value = process.env[NAME];

if (!existsSync(root)) {
  console.error("check:keys: .next/static not found. Run `npm run build` first.");
  process.exit(1);
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

const hits = [];
for (const file of walk(root)) {
  const text = readFileSync(file, "latin1");
  if (text.includes(NAME)) hits.push(`${file}: contains ${NAME}`);
  if (value && text.includes(value)) hits.push(`${file}: contains the value of ${NAME}`);
}

if (hits.length > 0) {
  console.error("check:keys FAILED: the service key reaches a client bundle.");
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log("check:keys: no service key in .next/static.");
