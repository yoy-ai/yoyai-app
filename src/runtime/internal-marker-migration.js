/**
 * Internal-marker startup migration (2026-09-26)
 *
 * The runtime already sanitizes NEW writes at both save chokepoints
 * (topic-manager._sanitizeInternalMarkers + relay saveHistory). But data
 * written BEFORE those defenses existed still lives on disk:
 *   - topics/<id>/history.json  (per-topic chat history)
 *   - profile/yoy-link-history.json (Chat Link transcript shown in UI)
 *   - profile/knowledge/files/*.json (KB records whose rawText captured an
 *     injected block)
 *   - system/*.json, memories/*.json (checkpoints / long-term notes)
 *
 * Effect: the UI keeps showing [[INTERNAL-MEMORY-CONTEXT]] blocks on restore
 * paths, and every later prompt re-sends them -> context bloat.
 *
 * This module does a ONE-TIME backfill at startup, then writes a version
 * marker so it never re-scans. It uses the SAME regex as the runtime
 * sanitizers (paired block -> orphan open -> stray close) so behaviour is
 * identical across the codebase. Bare *mentions* of the marker string
 * (e.g. lesson docs that discuss this very bug) are left untouched -- only
 * real `[[INTERNAL-MEMORY-CONTEXT]] ... [[/INTERNAL-MEMORY-CONTEXT]]` blocks
 * are removed.
 *
 * Idempotent + fail-safe: any per-file error is logged and skipped; a
 * corrupt JSON is never overwritten. Writes are atomic (.tmp -> rename).
 */

const fs = require("fs");
const path = require("path");
const logger = require("./logger");
const { writeFileAtomicSync } = require("./util/atomic-write");
const { getPath } = require("./paths");

const MARK = "INTERNAL-MEMORY-CONTEXT";
const MARKER_VERSION = 1;

const MEMCTX_RE = /\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g;
const STRAY_CLOSE_RE = /\[\[\/INTERNAL-MEMORY-CONTEXT\]\]/g;
// single owner: open-marker count for cleanFile before/after parity
const OPEN_MARK_RE = /\[\[INTERNAL-MEMORY-CONTEXT\]\]/g;
// Orphan-open is only treated as injected memory (and stripped) when what
// follows carries a known injection signature. This prevents nuking legit
// documents that merely quote the marker. The runtime save-path sanitizer
// strips orphan-open unconditionally (it runs on message text only), but a
// blanket startup migration over arbitrary KB/docs must be conservative.
const ORPHAN_OPEN_SIG_RE =
  /\[\[INTERNAL-MEMORY-CONTEXT\]\](?=[\s\S]*?(?:RELEVANT FACTS:|KNOWLEDGE BASE PREVIEWS:|RELATED SESSIONS \(same topic|\[SYSTEM-INJECTED INTERNAL CONTEXT))[\s\S]*/;

function stripStr(s) {
  if (typeof s !== "string" || !s.includes(MARK)) return s;
  let out = s.replace(MEMCTX_RE, "");
  // conservative orphan-open: only if an injection signature follows
  if (ORPHAN_OPEN_SIG_RE.test(out)) {
    out = out.replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/, "");
  }
  out = out.replace(STRAY_CLOSE_RE, "");
  return out;
}

function walk(o) {
  if (typeof o === "string") return stripStr(o);
  if (Array.isArray(o)) return o.map(walk);
  if (o && typeof o === "object") {
    const out = {};
    for (const k of Object.keys(o)) out[k] = walk(o[k]);
    return out;
  }
  return o;
}

/** Collect candidate files under a directory, bounded depth, skipping heavy dirs. */
function collect(dir, depth, acc, exts) {
  if (depth < 0 || acc.length > 2000) return acc;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (scanErr) {
    logger.warn(`[MarkerMigration] scan skipped ${dir}: ${String(scanErr.message).slice(0, 120)}`);
    return acc;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (["node_modules", ".git", "venv", ".venv"].includes(e.name)) continue;
      collect(full, depth - 1, acc, exts);
    } else if (e.isFile()) {
      if (e.name.endsWith(".prectx.bak") || e.name.endsWith(".tmp-mig")) continue;
      if (exts.some((x) => e.name.endsWith(x))) acc.push(full);
    }
  }
  return acc;
}

function cleanFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (readErr) {
    // [W1110-A71] read failure (EACCES/EPERM or rare delete-race) previously
    // vanished with zero trail while the version marker was still written at
    // the end — freezing this file un-migrated forever. Bounded warn; the
    // skip semantics (return 0) are unchanged.
    logger.warn(`[MarkerMigration] read failed ${path.basename(file)}: ${String(readErr.message).slice(0, 120)}`);
    return 0;
  }
  if (!raw.includes(MARK)) return 0;
  const before = (raw.match(OPEN_MARK_RE) || []).length;
  if (before === 0) return 0; // only bare mentions -> leave untouched
  let out;
  try {
    const data = JSON.parse(raw);
    out = JSON.stringify(walk(data), null, 2);
  } catch (parseErr) {
    // [W1110-A71] For .json files a parse failure means corruption — leave a
    // bounded trail (regex fallback on raw text still runs, fail-safe
    // unchanged). For .md files this catch is the NORMAL path (markdown is
    // never JSON) and must stay silent to avoid warn-spam on lesson docs.
    if (file.endsWith(".json")) {
      logger.warn(
        `[MarkerMigration] JSON parse failed ${path.basename(file)}: ${String(parseErr.message).slice(0, 120)}`,
      );
    }
    out = stripStr(raw);
  }
  if (out === raw) return 0;
  const after = (out.match(OPEN_MARK_RE) || []).length;
  if (after >= before) return 0; // nothing gained -> don't touch
  try {
    fs.copyFileSync(file, file + ".prectx.bak");
    writeFileAtomicSync(file, out, "utf8");
    logger.info(`[MarkerMigration] cleaned ${path.basename(file)} (${before - after} block(s))`);
    return before - after;
  } catch (e) {
    logger.warn(`[MarkerMigration] failed ${file}: ${e.message}`);
    return 0;
  }
}

/**
 * Run once per dataDir. Returns {scanned, cleaned, stripped, skipped}.
 */
function runInternalMarkerMigration(dataDir) {
  const result = { scanned: 0, cleaned: 0, stripped: 0, skipped: false };
  if (!dataDir) return result;
  const systemDir = getPath("systemDir", dataDir);
  const markerFile = path.join(systemDir, ".internal-marker-migration.json");

  // idempotent: skip if already migrated at current version
  try {
    if (fs.existsSync(markerFile)) {
      const m = JSON.parse(fs.readFileSync(markerFile, "utf8"));
      if (m && m.version >= MARKER_VERSION) {
        result.skipped = true;
        return result;
      }
    }
  } catch (markerErr) {
    // [W1110-A71] corrupt/unreadable marker -> re-run migration (fail-safe,
    // unchanged), but leave a bounded trail instead of vanishing silently.
    logger.warn(`[MarkerMigration] marker unreadable, re-running: ${String(markerErr.message).slice(0, 120)}`);
  }

  const roots = [getPath("topics", dataDir), getPath("profileDir", dataDir), systemDir, getPath("workspace", dataDir)];
  const files = [];
  for (const r of roots) collect(r, 6, files, [".json", ".md"]);
  result.scanned = files.length;

  for (const f of files) {
    const n = cleanFile(f);
    if (n > 0) {
      result.cleaned++;
      result.stripped += n;
    }
  }

  try {
    writeFileAtomicSync(
      markerFile,
      JSON.stringify(
        { version: MARKER_VERSION, at: new Date().toISOString(), cleaned: result.cleaned, stripped: result.stripped },
        null,
        2,
      ),
      "utf8",
    );
  } catch (e) {
    logger.warn(`[MarkerMigration] marker write failed: ${e.message}`);
  }

  if (result.cleaned > 0) {
    logger.info(
      `[MarkerMigration] done — scanned ${result.scanned}, cleaned ${result.cleaned} file(s), stripped ${result.stripped} block(s)`,
    );
  }
  return result;
}

module.exports = { runInternalMarkerMigration, stripStr, walk };
