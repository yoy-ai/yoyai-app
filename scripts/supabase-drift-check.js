#!/usr/bin/env node
/**
 * Supabase schema-contract DRIFT MONITOR (u009)
 * ----------------------------------------------------------------------------
 * Self-maintenance guard: scans the codebase for Supabase table references and
 * compares them against a committed schema snapshot. Flags any table the code
 * expects that does NOT exist in the live schema — catching silent breakage
 * before it ships. Zero network: reads the committed snapshot only.
 *
 * Usage:  node scripts/supabase-drift-check.js        (exit 0 = clean, 2 = drift)
 * Snapshot: supabase/schema-snapshot.json  { "tables": { "<name>": ["col", ...] } }
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SNAP = path.join(ROOT, "supabase", "schema-snapshot.json");
const SRC = path.join(ROOT, "src");

if (!fs.existsSync(SNAP)) {
  console.error("✗ drift-check: missing snapshot " + SNAP);
  process.exit(2);
}
const snapshot = JSON.parse(fs.readFileSync(SNAP, "utf8"));
const known = new Set(Object.keys(snapshot.tables || {}));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|ts|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

// Table refs the SupabaseClient understands: .query("t") .insert("t") .update("t") .upsert("t") .from("t")
const TABLE_RE = /\.(?:query|insert|update|upsert|from)\(\s*["'`]([a-z_][a-z0-9_]*)["'`]/g;
// Ignore non-table identifiers commonly passed to .from() in other APIs
const IGNORE = new Set(["events", "path", "url", "buffer", "stream", "child_process"]);

const files = fs.existsSync(SRC) ? walk(SRC) : [];
const drift = [];

for (const f of files) {
  const code = fs.readFileSync(f, "utf8");
  let m;
  TABLE_RE.lastIndex = 0;
  while ((m = TABLE_RE.exec(code))) {
    const t = m[1];
    if (IGNORE.has(t)) continue;
    // Heuristic: only treat as a Supabase table if the snapshot has it OR file mentions supabase/account
    if (known.has(t)) continue;
    const rel = path.relative(ROOT, f);
    if (/supabase|account|telemetry|billing/i.test(rel) || /SupabaseClient|client\.(query|insert|update|upsert)/.test(code)) {
      drift.push(`  ✗ ${rel}: references table "${t}" — NOT in schema snapshot`);
    }
  }
}

console.log(`drift-check: scanned ${files.length} files · snapshot has ${known.size} tables`);
if (drift.length) {
  console.error("✗ SCHEMA DRIFT DETECTED:\n" + drift.join("\n"));
  process.exit(2);
}
console.log("✅ no schema drift — every code-referenced table exists");
