#!/usr/bin/env node
"use strict";
/**
 * archive-vacuum.js — verified, opt-in hygiene pass over a topic archive.
 *
 * WHAT IT REMOVES (both classes are waste, not memory):
 *  1. residual render-only annotations (⟦ref: arc …⟧ markers, ⟨MM-DD HH:MM⟩
 *     stamps) that predate the 2026-11-22 scrub and are baked into old lines
 *     (measured: 5.4% of Jason's home archive);
 *  2. long CONSECUTIVE runs of the exact same (role, text) — probe/test
 *     traffic shape (measured: 4.8–6.1% of bytes are duplicate-text lines;
 *     runs of ≥3 collapse to first + last, runs of 2 are kept as legitimate
 *     repeats; interleaved repeats are NEVER collapsed).
 *
 * SAFETY CONTRACT (the archive is the truth — 記憶本身唔消失):
 *  - runs in a maintenance window with the owning agent STOPPED (the tool
 *    refuses --apply unless it can re-stat a quiet file; single writer rule);
 *  - dry-run by default: reports exactly what would change, writes nothing;
 *  --write is the flag that does anything;
 *  - the vacuumed file is written to archive.vacuumed.jsonl first, VERIFIED
 *    against the original (coverage: every original line is either present
 *    verbatim, present scrubbed, or a documented dropped-middle of a run whose
 *    first+last survive), and only then atomically swapped in;
 *  - the original is kept FOREVER as archive.jsonl.pre-vacuum-<date>;
 *  - unparseable lines (torn tails) are copied verbatim — never dropped;
 *  - the dedup-index sidecar is deliberately NOT maintained here: after the
 *    swap its offset is stale, so the next append self-heals via the legacy
 *    full scan (by design in archive-dedup-index.js).
 *
 * Usage:
 *   node scripts/archive-vacuum.js <topicsRoot> <topicId>            # dry-run report
 *   node scripts/archive-vacuum.js <topicsRoot> <topicId> --write    # verified vacuum
 */

const fs = require("fs");
const path = require("path");

const ARCHIVE_FILE = "archive.jsonl";
const VACUUMED_FILE = "archive.vacuumed.jsonl";
const MIN_RUN = 3; // collapse only runs of >= 3; a pair is a legitimate repeat

const _REF_MARK_RE = /\s*\u27e6ref: arc [^\u27e7]*\u27e7/g;
const _STAMP_LEAD_RE = /^\u27e8\d{2}-\d{2} \d{2}:\d{2}\u27e9\s*/;

function scrub(s) {
  const str = typeof s === "string" ? s : "";
  if (!str) return "";
  const hadLead = /^\s*(?:\u27e6ref: arc |\u27e8\d{2}-\d{2} \d{2}:\d{2}\u27e9)/.test(str);
  const out = str
    .replace(_REF_MARK_RE, "")
    .replace(_STAMP_LEAD_RE, "")
    .replace(/[ \t]+$/gm, "");
  return hadLead ? out.replace(/^\s+/, "") : out;
}

function textChanged(s) {
  return scrub(s) !== s;
}

/** Parse one line; null when unparseable (torn/corrupt). */
function parseLine(line) {
  if (!line.trim()) return null;
  try {
    const o = JSON.parse(line);
    if (o && typeof o === "object") return o;
    return null;
  } catch (_e) {
    return null;
  }
}

/**
 * Build the vacuum plan for one archive file's raw text.
 * @returns {{
 *   outLines: string[],            the vacuumed file content lines
 *   parsed: number, unparseable: number,
 *   scrubbedRecords: number, collapsedRuns: number, droppedMiddles: number,
 *   bytesIn: number, bytesOut: number,
 *   coverage: { ok: boolean, problems: string[] }
 * }}
 */
function planVacuum(raw) {
  const rawLines = raw.endsWith("\n") ? raw.slice(0, -1).split("\n") : raw.split("\n");
  const outLines = [];
  let parsed = 0;
  let unparseable = 0;
  let scrubbedRecords = 0;
  let collapsedRuns = 0;
  let droppedMiddles = 0;

  // Pass 1: parse into items (verbatim line + record), tracking text after scrub.
  const items = [];
  for (const line of rawLines) {
    if (!line.trim()) continue; // blank separators are not records
    const rec = parseLine(line);
    if (!rec) {
      unparseable += 1;
      items.push({ line, rec: null, key: null, kept: false });
      continue;
    }
    parsed += 1;
    items.push({ line, rec, key: String(rec.role || "?") + "\u0000" + scrub(String(rec.text || "")), kept: false });
  }

  // Pass 2: find CONSECUTIVE runs (same key) of length >= MIN_RUN and mark middles.
  for (let i = 0; i < items.length; i++) {
    if (!items[i].key) continue;
    let j = i;
    while (j + 1 < items.length && items[j + 1].key === items[i].key) j++;
    const runLen = j - i + 1;
    if (runLen >= MIN_RUN) {
      collapsedRuns += 1;
      for (let k = i + 1; k < j; k++) items[k].droppedMiddle = true;
      droppedMiddles += runLen - 2;
      i = j; // skip the run
    }
  }

  // Pass 3: emit. Unchanged records keep their ORIGINAL line bytes (zero
  // formatting churn); scrubbed records get a rebuilt line with the same field
  // order (ts, role, type, text, hash) — hash is recomputed for the scrubbed
  // text so future dedup matches re-archived scrubbed twins.
  for (const it of items) {
    if (it.droppedMiddle) continue;
    if (!it.rec) {
      outLines.push(it.line); // torn/corrupt: verbatim passthrough, never dropped
      it.kept = true;
      continue;
    }
    const text = String(it.rec.text || "");
    if (textChanged(text)) {
      const clean = scrub(text);
      const rebuilt = {
        ts: it.rec.ts,
        role: it.rec.role,
        type: it.rec.type === undefined ? null : it.rec.type,
        text: clean,
      };
      rebuilt.hash = require("crypto")
        .createHash("sha1")
        .update(String(rebuilt.role) + "\u0000" + String(rebuilt.ts) + "\u0000" + String(rebuilt.text))
        .digest("hex");
      outLines.push(JSON.stringify(rebuilt));
      scrubbedRecords += 1;
      it.kept = true;
      it.scrubbed = true;
      it.newLine = JSON.stringify(rebuilt);
    } else {
      outLines.push(it.line);
      it.kept = true;
    }
  }

  // Pass 4: coverage verify — every original item is present verbatim,
  // present scrubbed, or is a documented dropped middle whose run survives.
  const problems = [];
  const outSet = new Set(outLines);
  for (const it of items) {
    if (it.droppedMiddle) {
      // its run's first/last were emitted (same key) — spot-verify by key presence
      const siblingLine = outLines.find((l) => {
        const r = parseLine(l);
        return r && String(r.role || "?") + "\u0000" + scrub(String(r.text || "")) === it.key;
      });
      if (!siblingLine) problems.push("dropped middle without surviving sibling: " + it.line.slice(0, 80));
      continue;
    }
    if (it.scrubbed) {
      if (!outSet.has(it.newLine)) problems.push("scrubbed record missing from output: " + it.line.slice(0, 80));
      continue;
    }
    if (!outSet.has(it.line)) problems.push("record missing from output: " + it.line.slice(0, 80));
  }
  if (parsed + unparseable !== items.length) problems.push("item accounting mismatch");

  const bytesIn = Buffer.byteLength(raw, "utf8");
  const bytesOut = Buffer.byteLength(outLines.join("\n") + "\n", "utf8");
  return {
    outLines,
    parsed,
    unparseable,
    scrubbedRecords,
    collapsedRuns,
    droppedMiddles,
    bytesIn,
    bytesOut,
    coverage: { ok: problems.length === 0, problems },
  };
}

/**
 * Vacuum one topic. DRY-RUN unless opts.write.
 * @param {string} topicsRoot  the topics root (same arg appendToArchive takes as dataDir)
 * @param {string} topicId
 * @param {{write?: boolean, quietMs?: number}} [opts]
 */
function vacuumTopic(topicsRoot, topicId, opts = {}) {
  const file = path.join(topicsRoot, String(topicId), ARCHIVE_FILE);
  if (!fs.existsSync(file)) return { ok: false, reason: "no-archive", file };
  const raw = fs.readFileSync(file, "utf8");
  const stat0 = fs.statSync(file);

  const plan = planVacuum(raw);

  if (!opts.write) {
    return {
      ok: true,
      dryRun: true,
      file,
      records: plan.parsed,
      unparseable: plan.unparseable,
      scrubbedRecords: plan.scrubbedRecords,
      collapsedRuns: plan.collapsedRuns,
      droppedMiddles: plan.droppedMiddles,
      bytesIn: plan.bytesIn,
      bytesOut: plan.bytesOut,
      saving: plan.bytesIn - plan.bytesOut,
      coverage: plan.coverage,
    };
  }

  if (!plan.coverage.ok) {
    return { ok: false, reason: "coverage-failed", problems: plan.coverage.problems.slice(0, 10), file };
  }

  // Quiet-file guard: the owning agent must be stopped (single writer rule).
  const quietMs = opts.quietMs == null ? 3000 : opts.quietMs;
  if (quietMs > 0) {
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    sleep(quietMs);
    const stat1 = fs.statSync(file);
    if (stat1.size !== stat0.size || stat1.mtimeMs !== stat0.mtimeMs) {
      return { ok: false, reason: "file-changed-mid-vacuum", file };
    }
  }

  // Write vacuumed file, re-verify, then atomic swap with a permanent backup.
  const dir = path.dirname(file);
  const vacFile = path.join(dir, VACUUMED_FILE);
  const tmp = vacFile + ".tmp";
  fs.writeFileSync(tmp, plan.outLines.join("\n") + "\n", "utf8");
  const recheck = planVacuum(fs.readFileSync(tmp, "utf8"));
  if (!recheck.coverage.ok || recheck.outLines.length !== plan.outLines.length) {
    fs.rmSync(tmp, { force: true });
    return { ok: false, reason: "reverify-failed", problems: recheck.coverage.problems.slice(0, 10), file };
  }
  fs.renameSync(tmp, vacFile);

  const backup = path.join(dir, ARCHIVE_FILE + ".pre-vacuum-" + new Date().toISOString().slice(0, 10));
  fs.copyFileSync(file, backup);
  fs.renameSync(vacFile, file);

  return {
    ok: true,
    dryRun: false,
    file,
    backup,
    records: plan.parsed,
    scrubbedRecords: plan.scrubbedRecords,
    collapsedRuns: plan.collapsedRuns,
    droppedMiddles: plan.droppedMiddles,
    bytesIn: plan.bytesIn,
    bytesOut: plan.bytesOut,
    saving: plan.bytesIn - plan.bytesOut,
    coverage: plan.coverage,
  };
}

function main(argv) {
  const [topicsRoot, topicId] = argv;
  const write = argv.includes("--write");
  if (!topicsRoot || !topicId) {
    console.error("usage: node scripts/archive-vacuum.js <topicsRoot> <topicId> [--write]");
    process.exit(2);
  }
  const r = vacuumTopic(topicsRoot, topicId, { write });
  if (!r.ok) {
    console.error("VACUUM REFUSED: " + r.reason + (r.problems ? " " + JSON.stringify(r.problems) : ""));
    process.exit(1);
  }
  const pct = r.bytesIn > 0 ? ((r.saving / r.bytesIn) * 100).toFixed(1) : "0.0";
  console.log(
    (r.dryRun ? "[dry-run] " : "[applied] ") +
      topicId + ": " + r.records + " records, scrub " + r.scrubbedRecords +
      ", collapsed runs " + r.collapsedRuns + " (dropped middles " + r.droppedMiddles + ")" +
      ", " + (r.bytesIn / 1048576).toFixed(2) + "MB -> " + (r.bytesOut / 1048576).toFixed(2) + "MB (" + pct + "% lighter)" +
      (r.backup ? ", backup: " + r.backup : ""),
  );
  if (!r.coverage.ok) {
    console.error("COVERAGE PROBLEMS: " + JSON.stringify(r.coverage.problems.slice(0, 10)));
    process.exit(1);
  }
  return 0;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { planVacuum, vacuumTopic, scrub, MIN_RUN, ARCHIVE_FILE, VACUUMED_FILE };
