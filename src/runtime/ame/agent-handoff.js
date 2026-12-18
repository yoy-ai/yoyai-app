/**
 * [AME v2 Wave 3.4] Agent Handoff Channel — 跨 agent 結構化協作.
 *
 * Born from the Fay→Grace incident: Boss had to act as a human mail relay
 * between two agents because no structured inter-agent channel existed.
 * Handoffs live in the shared-knowledge repo (every HQ agent already reads
 * it via paths.js) under handoffs/ — TO-agent polls scanHandoffs(mine).
 *
 * File format (front matter + markdown body):
 *   handoffs/2026-11-01T0159-fay-to-grace.md
 *   ---
 *   to: grace
 *   from: fay
 *   subject: Aurora Stone l10n handoff
 *   status: pending        # pending | accepted | done
 *   verify:                # optional Wave 3.7 facts
 *     repoDir: ~/YOY/source
 *     targetFile: src/…
 *     expectedBytes: 12345
 *   ---
 *   (body: what, why, where the evidence lives)
 */

const fs = require("fs");
const path = require("path");

const CHANNEL_DIR = "handoffs";

// ── Bounded degraded-path exit (Lane B) ────────────────────────────────────
// Single owner for every best-effort failure in this channel. Before this,
// a real readdir/write fault (EACCES/EIO/EMFILE/ENOSPC) was indistinguishable
// from "no handoff yet": createHandoff returned {ok:false} with no cause and
// scanHandoffs returned [] — so a broken channel looked like a quiet one and
// an agent could wait forever on a handoff that was never written.
// Bounded: one line per code per process, hard cap so a wedged channel dir
// cannot flood stdout. Never re-throws — the channel must not break callers.
const _HANDOFF_WARN_CAP = 8;
const _handoffWarned = new Set();
let _handoffFaultCount = 0; // exported for tests/telemetry: total degraded exits

function _warnOnce(code, err) {
  _handoffFaultCount += 1;
  if (_handoffWarned.has(code) || _handoffWarned.size >= _HANDOFF_WARN_CAP) return;
  _handoffWarned.add(code);
  const tag = err && err.code ? err.code : err && err.name ? err.name : "unknown";
  console.warn(`[agent-handoff] ${code} degraded (${tag}) — continuing best-effort`);
}

function _channelRoot(sharedKnowledgeDir) {
  return path.join(sharedKnowledgeDir, CHANNEL_DIR);
}

function _slugDate(nowMs) {
  // [C-Eric H3 fix 2026-11-01] Second-resolution stamps collided when two
  // handoffs were created within the same second (silent overwrite — the
  // second handoff replaced the first). Pid + ms suffix keeps uniqueness.
  //
  // [W1110-A28] The ms half of that promise was never delivered. `slice(0, 19)`
  // cuts the ISO string exactly at the seconds field, so the millisecond
  // component was thrown away and two handoffs for the SAME recipient inside
  // the same second still produced an identical filename — writeFileSync then
  // silently replaced the first one (reproduced: 3 createHandoff calls in one
  // burst → 1 file on disk; A's body vanished, only B survived). slice(0, 23)
  // keeps the milliseconds ("…T15-46-55-794Z" → "…T15-46-55-794") while the
  // YYYY-MM-DDTHH-mm-ss prefix is untouched, so filename sort order is stable.
  // Same-ms collisions remain possible (Date.now granularity), so createHandoff
  // also writes with the exclusive "wx" flag — overwrite is now structurally
  // impossible, not merely improbable.
  const d = typeof nowMs === "number" ? nowMs : Date.now();
  const iso = new Date(d).toISOString().replace(/[:.]/g, "-");
  return `${iso.slice(0, 23)}-${String(process.pid)}`;
}

/** Create a handoff file. Returns {ok, file}. */
function createHandoff(sharedKnowledgeDir, h = {}) {
  if (!sharedKnowledgeDir || !h.to || !h.from || !h.subject) return { ok: false, file: null };
  const dir = _channelRoot(sharedKnowledgeDir);
  const base = `${_slugDate()}-${String(h.from).toLowerCase()}-to-${String(h.to).toLowerCase()}`;
  const fm = [
    "---",
    `to: ${h.to}`,
    `from: ${h.from}`,
    `subject: ${String(h.subject).replace(/\n/g, " ").slice(0, 120)}`,
    "status: pending",
    h.verify ? `verify: ${JSON.stringify(h.verify)}` : null,
    "---",
    "",
    String(h.body || ""),
    "",
  ]
    .filter((l) => l !== null)
    .join("\n");
  try {
    fs.mkdirSync(dir, { recursive: true });
    // [W1110-A28] "wx" = exclusive create: an existing filename throws EEXIST
    // instead of being silently replaced. The counter covers the same-millisecond
    // burst that the timestamp alone cannot disambiguate. Bounded so a wedged
    // channel dir can never spin the caller.
    const MAX_ATTEMPTS = 50;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const file = path.join(dir, attempt === 0 ? `${base}.md` : `${base}-${attempt + 1}.md`);
      try {
        fs.writeFileSync(file, fm, { encoding: "utf-8", flag: "wx" });
        return { ok: true, file };
      } catch (e) {
        if (e && e.code === "EEXIST") continue;
        // A real write fault (ENOSPC/EACCES/EIO) dropped the handoff on the
        // floor and reported only {ok:false} — the sender had no cause at all.
        _warnOnce("write", e);
        return { ok: false, file: null };
      }
    }
    _warnOnce("collision_exhausted", null); // 50 same-name attempts: channel is wedged
    return { ok: false, file: null };
  } catch (e) {
    // mkdirSync failed (or the loop itself threw): the channel dir is unusable.
    _warnOnce("channel", e);
    return { ok: false, file: null };
  }
}

/** Parse one handoff file. */
function _parse(file) {
  const raw = _readOrNull(file);
  if (!raw) return null; // unreadable ≙ no handoff
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv && kv[1] !== "verify") meta[kv[1]] = kv[2].trim();
    if (kv && kv[1] === "verify") {
      meta.verify = _tryJson(kv[2]);
    }
  }
  return { file: path.basename(file), ...meta, body: m[2].trim() };
}

function _readOrNull(file) {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch {
    return null;
  }
}

function _tryJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** Pending handoffs addressed to an agent. */
function scanHandoffs(sharedKnowledgeDir, agentName) {
  const dir = _channelRoot(sharedKnowledgeDir);
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch (e) {
    // Absent channel dir on first boot is normal; an unreadable one is not —
    // it silently turns "3 pending handoffs" into "nothing for you".
    if (!(e && e.code === "ENOENT")) _warnOnce("scan", e);
    return [];
  }
  const want = String(agentName || "").toLowerCase();
  return files
    .map((f) => _parse(path.join(dir, f)))
    .filter((h) => h && h.to && h.to.toLowerCase() === want && (h.status || "pending") === "pending")
    .sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** Mark a handoff accepted/done (by exact filename). */
function setHandoffStatus(sharedKnowledgeDir, filename, status) {
  if (!["pending", "accepted", "done"].includes(status)) return false;
  const file = path.join(_channelRoot(sharedKnowledgeDir), filename);
  try {
    let raw = fs.readFileSync(file, "utf-8");
    raw = raw.replace(/^status:\s*\w+$/m, `status: ${status}`);
    fs.writeFileSync(file, raw, "utf-8");
    return true;
  } catch (e) {
    // Covers "no such handoff" (ENOENT, caller's own bug) as well as a real
    // write fault that leaves the handoff stuck in pending — the latter used
    // to be indistinguishable from the former (D26-F001: cause-free false).
    if (!(e && e.code === "ENOENT")) _warnOnce("status", e);
    return false;
  }
}

module.exports = { createHandoff, scanHandoffs, setHandoffStatus, CHANNEL_DIR };
