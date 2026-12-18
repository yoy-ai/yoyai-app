/**
 * [AME v2 Wave 2.1/2.2] Learn Recorder — the learning loop wiring.
 *
 * Every AME tick MUST produce a "what did this beat learn" artifact (Eric
 * pillar 2). This recorder turns those artifacts into pattern-hub entries
 * (dedup by signature is the hub's own merge — occurrences++ not new rows)
 * and retrieves relevant patterns for the NEXT tick's prompt injection.
 *
 * The 11,859-lesson flood (Ivan P7) stops here for new records: same
 * signature → count++, never a duplicate row.
 */

const crypto = require("crypto");
const hub = require("../loop-engine/pattern-hub");

/**
 * @param {object} opts
 * @param {string} opts.dataDir          instance data dir (pattern-hub identity)
 * @param {string} opts.text             the learning, one honest sentence
 * @param {string} [opts.errorSignature] stable error fingerprint (preferred).
 *                                       Falls back to sha1(normalised text).
 * @param {string} [opts.dimension]      e.g. "windows-shell", "atomic-write"
 * @param {string} [opts.severity]       low|medium|high (default medium)
 * @returns {{ok: boolean, signature: string, merged: boolean}}
 */
function recordLearning(opts = {}) {
  const { dataDir, text } = opts;
  if (!dataDir || !text || typeof text !== "string") return { ok: false, signature: null, merged: false };
  const signature = opts.errorSignature || signatureOf(text);
  try {
    // [W1110 A31 2026-11-10] Occurrences++ is the HUB's job, not ours.
    //
    // This used to pre-read the instance file HERE (outside the hub lock),
    // add one, and hand the number to a Math.max merge. Under concurrency that
    // is a lost update: N ticks all read the same baseline (say 5) and all
    // publish 6, so a pattern seen 5+N times reported 6 — and recurrence is
    // precisely what getRelevantPatterns ranks on. `increment: true` makes the
    // hub re-read the baseline INSIDE its lock and add one per inbound entry,
    // so concurrent ticks compose. `count` is passed as 1 purely as a label;
    // the hub counts occurrences itself in this mode.
    const pattern = {
      signature,
      dimension: opts.dimension || "ame-tick",
      severity: ["low", "medium", "high"].includes(opts.severity) ? opts.severity : "medium",
      count: 1,
      examples: [text.slice(0, 200)],
      firstSeen: Date.now(),
      lastSeen: Date.now(),
    };
    const merged = hub.publishPatterns(dataDir, [pattern], { increment: true });
    return { ok: !!merged, signature, merged: !!merged };
  } catch {
    return { ok: false, signature, merged: false };
  }
}

/**
 * Retrieve recurring patterns relevant to the NEXT tick's context, ranked by
 * (recurrence, severity, keyword overlap). Injects institutional memory into
 * prompts so the same failure is never re-derived from scratch (Ivan P6).
 *
 * @param {string} dataDir
 * @param {string} contextText  the upcoming work description (plan/unit text)
 * @param {object} [opts] {limit=5}
 * @returns {Array<{signature, dimension, severity, count, note}>}
 */
function getRelevantPatterns(dataDir, contextText, opts = {}) {
  const limit = typeof opts.limit === "number" ? opts.limit : 5;
  const shared = (() => { try { return hub.loadSharedPatterns(dataDir) || []; } catch { return []; } })();
  if (!Array.isArray(shared) || shared.length === 0) return [];
  const ctx = String(contextText || "").toLowerCase();
  const tokens = new Set(ctx.split(/[^a-z0-9_.:/-]+/).filter((t) => t.length > 3));
  const scored = shared
    .filter((p) => p && p.signature)
    .map((p) => {
      const note = String((p.examples || []).join(" ") || "").toLowerCase();
      let overlap = 0;
      for (const t of tokens) if (note.includes(t)) overlap++;
      const score =
        Math.min(Number(p.count) || 0, 10) * 2 +
        (hub.severityWeight ? hub.severityWeight(p.severity) : 1) +
        overlap * 3;
      return { p, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ p }) => ({
      signature: p.signature,
      dimension: p.dimension,
      severity: p.severity,
      count: p.count,
      note: String((p.examples || [])[0] || ""),
    }));
  return scored;
}

function signatureOf(text) {
  const normalised = String(text)
    .toLowerCase()
    .replace(/\b\d{4,}\b/g, "N") // strip long numbers (pids, timestamps)
    .replace(/\s+/g, " ")
    .trim();
  return "ame:" + crypto.createHash("sha1").update(normalised).digest("hex").slice(0, 16);
}

module.exports = { recordLearning, getRelevantPatterns, signatureOf };
