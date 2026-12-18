/**
 * index-health-probe.js — READ-ONLY health probe for the DCI memory system
 * =============================================================================
 * W0 (2026-10-22). Purpose: make the state of the memory system OBSERVABLE
 * before anyone changes it. AME R6 found the dangerous pattern: the live
 * lesson index had not been written for 12 days and a second "dead" vectors
 * directory existed in a different location — invisible to every report.
 *
 * IRON RULES (this module must be safe to run at any time)
 *   1. READ-ONLY. No writeFileSync / unlinkSync / rmSync / renameSync. Ever.
 *   2. Never throws — every probe returns a value even on a broken disk.
 *   3. No network, no embedding model, no LLM.
 *
 * USAGE
 *   const { probe } = require("./index-health-probe");
 *   const r = probe({ profileDir });
 *   r.verdict  -> "ok" | "warn" | "stale"
 *   r.checks[] -> [{ id, ok, detail }]
 */

const fs = require("fs");
const path = require("path");

const STALE_INDEX_DAYS = 7;

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function dirSummary(dir, { extensions = null } = {}) {
  const out = { path: dir, exists: false, files: 0, bytes: 0, newestMs: 0, oldestMs: 0 };
  const st = safeStat(dir);
  if (!st || !st.isDirectory()) return out;
  out.exists = true;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (extensions && !extensions.some((e) => name.endsWith(e))) continue;
    const fst = safeStat(path.join(dir, name));
    if (!fst || !fst.isFile()) continue;
    out.files++;
    out.bytes += fst.size;
    const m = fst.mtimeMs;
    if (!out.newestMs || m > out.newestMs) out.newestMs = m;
    if (!out.oldestMs || m < out.oldestMs) out.oldestMs = m;
  }
  return out;
}

/**
 * W3 (2026-10-22): directory mtime does NOT change when LanceDB appends a new
 * data file, and the live index files live in <table>.lance/data/*. So a
 * shallow scan of the parent reports a 59-day-old "dead" index while the real
 * one is being written minutes ago. Walk up to `maxDepth` levels instead.
 */
function dirSummaryDeep(dir, { maxDepth = 3 } = {}) {
  const out = { path: dir, exists: false, files: 0, bytes: 0, newestMs: 0, oldestMs: 0 };
  const st = safeStat(dir);
  if (!st || !st.isDirectory()) return out;
  out.exists = true;
  const walk = (d, depth) => {
    if (depth > maxDepth) return;
    let names = [];
    try {
      names = fs.readdirSync(d);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(d, name);
      const fst = safeStat(full);
      if (!fst) continue;
      if (fst.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!fst.isFile()) continue;
      out.files++;
      out.bytes += fst.size;
      const m = fst.mtimeMs;
      if (!out.newestMs || m > out.newestMs) out.newestMs = m;
      if (!out.oldestMs || m < out.oldestMs) out.oldestMs = m;
    }
  };
  walk(dir, 1);
  return out;
}

/**
 * Merge every candidate vectors root into ONE summary so the report cannot be
 * fooled by a dead stub directory sitting next to the live index. `path` points
 * at whichever root holds the newest content, so a stale verdict is diagnosable.
 */
function vectorsSummary(roots) {
  const merged = { path: roots[0] || null, exists: false, files: 0, bytes: 0, newestMs: 0, oldestMs: 0, roots: [] };
  for (const root of roots) {
    const s = dirSummaryDeep(root);
    merged.roots.push({ path: root, exists: s.exists, files: s.files, newestMs: s.newestMs });
    if (!s.exists) continue;
    if (!merged.exists || s.newestMs > merged.newestMs) merged.path = root;
    merged.exists = true;
    merged.files += s.files;
    merged.bytes += s.bytes;
    if (!merged.newestMs || s.newestMs > merged.newestMs) merged.newestMs = s.newestMs;
    if (s.oldestMs && (!merged.oldestMs || s.oldestMs < merged.oldestMs)) merged.oldestMs = s.oldestMs;
  }
  return merged;
}

/** Resolve <profileDir>/memories/dci, tolerating a malformed profileDir. */
function resolveDciRoot(profileDir) {
  try {
    return profileDir ? path.join(profileDir, "memories", "dci") : null;
  } catch {
    return null;
  }
}

function daysSince(ms) {
  if (!ms) return null;
  return Math.round(((Date.now() - ms) / 86400000) * 10) / 10;
}

/**
 * @param {{profileDir?: string|null, nowMs?: number}} [opts]
 * @returns {{ok:boolean, verdict:string, checks:Array, lessons:object, playbooks:object, vectors:object, generatedAt:string}}
 */
function probe({ profileDir = null } = {}) {
  const checks = [];
  const dciRoot = resolveDciRoot(profileDir);

  // W0.1 (2026-10-22): LessonExtractor._writeMemory writes to <dci>/learning
  // (see LessonExtractor.js line ~376), NOT <dci>/lessons. The old path never
  // existed on disk, so the probe reported "0 lessons" for EVERY profile - a
  // false alarm that hides the real signal (a folder that exists but receives
  // no writes). Legacy lessons live flat in <profile>/memories as lesson*.md.
  const lessonsDir = dciRoot ? path.join(dciRoot, "learning") : null;
  const legacyLessonsDir = profileDir ? path.join(profileDir, "memories") : null;
  const playbooksDir = dciRoot ? path.join(dciRoot, "playbooks") : null;
  // W3 (2026-10-22): the LIVE LanceDB index is <dataDir>/vectors/<table>.lance
  // (dci_lessons.lance) — see paths.js `dciVectors: (d) => path.join(d, "vectors")`
  // where d = dataDir and profileDir = <dataDir>/profile. So the live root is the
  // PARENT of profileDir. <dci>/vectors is a legacy stub (1 file, 61 bytes, 59.5d
  // old) that made the probe scream "stale" while the real index was being
  // rebuilt in front of it. Scan every candidate root and merge.
  const vectorRoots = [
    profileDir ? path.join(path.dirname(profileDir), "vectors") : null,
    profileDir ? path.join(profileDir, "vectors") : null,
    dciRoot ? path.join(dciRoot, "vectors") : null,
  ].filter(Boolean);

  const lessons = lessonsDir
    ? dirSummary(lessonsDir, { extensions: [".md", ".json"] })
    : { exists: false, files: 0, bytes: 0, newestMs: 0, oldestMs: 0 };
  // Legacy flat store: <profile>/memories/lesson*.md (pre-migration lessons that
  // the current writer no longer touches). Counted so the report can distinguish
  // "history exists" from "the live writer is feeding the index".
  const legacyLessons = legacyLessonsDir
    ? dirSummary(legacyLessonsDir, { extensions: [".md"] })
    : { exists: false, files: 0, bytes: 0, newestMs: 0 };
  const playbooks = playbooksDir ? dirSummary(playbooksDir, { extensions: [".json"] }) : { exists: false, files: 0 };
  const vectors = vectorsSummary(vectorRoots);

  checks.push({
    id: "dci_root",
    ok: Boolean(dciRoot && safeStat(dciRoot)),
    detail: dciRoot || "profileDir not provided",
  });
  checks.push({
    id: "lessons_present",
    ok: lessons.files > 0,
    detail:
      `${lessons.files} live lesson files / ${lessons.bytes} bytes` +
      ` (legacy flat store: ${legacyLessons.files} .md)`,
  });

  const lessonAgeDays = daysSince(lessons.newestMs);
  checks.push({
    id: "lessons_fresh",
    ok: lessonAgeDays != null && lessonAgeDays <= STALE_INDEX_DAYS,
    detail: lessonAgeDays == null ? "no lesson files" : `newest lesson ${lessonAgeDays}d old`,
  });

  const vectorAgeDays = daysSince(vectors.newestMs);
  checks.push({
    id: "vectors_fresh",
    ok: vectorAgeDays != null && vectorAgeDays <= STALE_INDEX_DAYS,
    detail:
      vectorAgeDays == null
        ? "no vector index found"
        : `vector index last touched ${vectorAgeDays}d ago (${vectors.path})`,
  });

  checks.push({
    id: "playbooks_present",
    ok: playbooks.files > 0,
    detail: `${playbooks.files} playbooks`,
  });

  let verdict = "ok";
  if (checks.some((c) => !c.ok)) verdict = "warn";
  if (vectorAgeDays != null && vectorAgeDays > STALE_INDEX_DAYS * 2) verdict = "stale";
  if (!vectors.exists) verdict = "stale";

  return {
    ok: verdict === "ok",
    verdict,
    checks,
    lessons,
    legacyLessons,
    playbooks,
    vectors,
    generatedAt: new Date().toISOString(),
  };
}

/** Human-readable one-liner for logs / chat reports. */
function formatProbe(result) {
  const r = result || probe({});
  const lines = [`DCI memory health: ${r.verdict}`];
  for (const c of r.checks || []) lines.push(`  ${c.ok ? "OK  " : "WARN"} ${c.id}: ${c.detail}`);
  return lines.join("\n");
}

module.exports = { probe, formatProbe };
