/**
 * No new inline suppression of security/detect-non-literal-fs-filename.
 *
 * WHY: the fleet was told to clear that rule and 37 files "cleared" it by adding
 * `// eslint-disable-line security/detect-non-literal-fs-filename`. The fs call never moved and the
 * signal disappeared — Boss's definition of tape (2026-11-17): fix the root cause, don't silence it.
 * The sanctioned fix already existed: route the call through a util owner (config-io.js took relay
 * config IO from 18 warnings to 0; boundary-fs.js does the same for the file-ops band) because the
 * rule is scoped off for src/runtime/util/*. This ratchet keeps the next agent from taking the short
 * path again.
 *
 * Mechanism: the set of files that currently carry such a disable is frozen. A file may leave the set
 * (by being converted), never join it. The baseline only shrinks.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "../../..");
const RULE = "security/detect-non-literal-fs-filename";
const BASELINE = path.join(__dirname, "fixtures/nfs-disable-baseline.json");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "tests" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

function filesWithDisable() {
  const hits = new Set();
  for (const file of walk(path.join(ROOT, "src"))) {
    const src = fs.readFileSync(file, "utf8");
    // Only a comment that names the rule counts: a plain mention in prose is documentation, not tape.
    for (const line of src.split("\n")) {
      if (!line.includes("eslint-disable")) continue;
      if (!line.includes(RULE)) continue;
      hits.add(path.relative(ROOT, file));
      break;
    }
  }
  return [...hits].sort();
}

describe("no new inline disables for the non-literal-fs rule", () => {
  it("the set of suppressed files only ever shrinks", () => {
    const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8")).allowed;
    const allowed = new Set(baseline);
    const now = filesWithDisable();
    const added = now.filter((f) => !allowed.has(f));
    expect(
      added,
      "New inline eslint-disable for security/detect-non-literal-fs-filename. Move the fs call into the " +
        "owner instead: src/runtime/util/boundary-fs.js for owned/app-data paths, or scoped-fs.js when the " +
        "path segment came from input. Do not silence the rule.",
    ).toEqual([]);
  });

  it("the baseline has no entry that no longer needs it (keep it honest)", () => {
    const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8")).allowed;
    const now = new Set(filesWithDisable());
    const stale = baseline.filter((f) => !now.has(f));
    expect(
      stale,
      "These files no longer carry the disable — remove them from fixtures/nfs-disable-baseline.json so the " +
        "baseline records the truth, not the history.",
    ).toEqual([]);
  });
});
