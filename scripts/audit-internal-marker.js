#!/usr/bin/env node
/**
 * Precision audit for legacy [[INTERNAL-MEMORY-CONTEXT]] leaks.
 *
 * WHY: substring grep (`grep -r "INTERNAL-MEMORY-CONTEXT"`) produces FALSE
 * POSITIVES — docs, lessons and the agent's own prose that merely *mention*
 * the marker get flagged, making it look like the leak is unfixed when the
 * filesystem is actually clean. This script classifies REAL leaks only:
 *   - a paired block (open + close), OR
 *   - an orphan-open immediately followed by an injection signature.
 * Bare mentions are reported separately and are NOT leaks.
 *
 * Usage: node scripts/audit-internal-marker.js <dataDir> [<dataDir>...]
 * Exit code 1 if any REAL leak is found.
 */
const fs = require("fs");
const path = require("path");

const OPEN = "[[INTERNAL-MEMORY-CONTEXT]]";
const CLOSE = "[[/INTERNAL-MEMORY-CONTEXT]]";
const MARK = "INTERNAL-MEMORY-CONTEXT";
const SIG = /(RELEVANT FACTS:|KNOWLEDGE BASE PREVIEWS:|RELATED SESSIONS \(same topic|SYSTEM-INJECTED INTERNAL CONTEXT)/;
const SKIP = new Set(["node_modules", ".git", "venv", ".venv"]);

function walk(dir, depth, acc) {
  if (depth < 0 || acc.length > 20000) return acc;
  let es;
  try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of es) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(full, depth - 1, acc); }
    else if (e.isFile() && !e.name.endsWith(".prectx.bak") && /\.(json|md)$/.test(e.name)) acc.push(full);
  }
  return acc;
}

function classify(file) {
  let s;
  try { s = fs.readFileSync(file, "utf8"); } catch { return null; }
  if (!s.includes(MARK)) return null;
  const paired = s.includes(OPEN) && s.includes(CLOSE);
  let orphan = false;
  let i = -1;
  while ((i = s.indexOf(OPEN, i + 1)) !== -1) {
    if (SIG.test(s.slice(i, i + 3000))) { orphan = true; break; }
  }
  return paired || orphan ? "REAL" : "mention";
}

const roots = process.argv.slice(2);
if (!roots.length) { console.error("usage: node scripts/audit-internal-marker.js <dataDir>..."); process.exit(2); }
let real = 0, mentions = 0;
for (const r of roots) {
  for (const f of walk(r, 8, [])) {
    const c = classify(f);
    if (c === "REAL") { real++; console.log("REAL LEAK: " + f); }
    else if (c === "mention") mentions++;
  }
}
console.log(`\nREAL leaks: ${real}  |  bare mentions (NOT leaks): ${mentions}`);
process.exit(real > 0 ? 1 : 0);
