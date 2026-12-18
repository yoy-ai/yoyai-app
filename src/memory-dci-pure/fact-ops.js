/**
 * fact-ops.js — ADD/UPDATE/DELETE/NOOP semantics for DCI facts (Step 3)
 * ─────────────────────────────────────────────────────────────────────────────
 * Step 3 of the next-actions ledger (2026-11-08). Companion to T-VALID
 * (memory/temporal-validity.js): classification only — the caller decides
 * how to persist, and uses returned supersededKeys with
 * stampValidity({ invalidAt, supersededBy }).
 *
 * Baseline evidence (2026-11-08, real corpus 255 files / 3707 facts):
 *   27 duplicate candidates — identical restatements across sessions
 *   147 raw contradiction candidates — most are MULTI-VALUED attributes
 *   (e.g. example-user :: work_project has 3 co-existing projects), NOT conflicts.
 *   ⇒ naive same-subject overwrite would corrupt memory. Hence:
 *
 * Semantics (opt-in, additive, fail-open):
 *   NOOP    — normalized subject+object already exists ⇒ restatement.
 *             Returns existingKey; caller may refresh lastSeen only.
 *   UPDATE  — two lanes, strictest evidence wins:
 *             [SV-LIST 2026-11-08] Lane 1 — incoming.predicate is in the
 *             curated SINGLE_VALUED_PREDICATES allow-list. Attribute identity
 *             is the EXACT normalized predicate (never a token-prefix guess):
 *             same subject + same predicate + different object ⇒ supersede.
 *             This is automatic — no caller opt-in — because membership is
 *             semantic (state attributes: "lives in", "runs on port", ...),
 *             curated by hand from the real corpus (3707 facts / 957 distinct
 *             predicates; zero multi-valued conflicts in-list; activity
 *             predicates like "fixed"/"found" are deliberately excluded).
 *             Lane 2 — caller declares singleValued:true. Attribute identity
 *             = common token prefix of length ≥2 ("lives in Sydney" vs
 *             "lives in Melbourne" ⇒ same attr; "works on X" vs "works on Y"
 *             is ALSO prefix-matched — so singleValued is caller's contract).
 *             Lane 2 stays legacy escape-hatch for predicate-less shapes.
 *   ADD     — everything else (new fact, or multi-valued attribute).
 *             Never silently overwrite.
 *   DELETE  — explicit retraction only (`delete: key|fact`). Never inferred;
 *             works independently of `incoming` (incoming may be null).
 *
 * Design invariants (mirror temporal-validity.js):
 *   1. PURE — no fs, no globals; inputs in, decision out. Unit-testable.
 *   2. KILL SWITCH — YOY_FACT_OPS=off ⇒ legacy passthrough (always ADD).
 *   3. FAIL-OPEN — garbage/null inputs ⇒ { op: "ADD" }, never throw.
 *   4. ADDITIVE — classification never mutates inputs.
 *
 * @module memory-dci-pure/fact-ops
 */

const KILL_SWITCH_ENV = "YOY_FACT_OPS";

/**
 * [SV-LIST 2026-11-08] Predicates that are single-valued BY MEANING for a
 * given subject: re-stating one supersedes the older value (Lane-1 UPDATE).
 * Curated by hand — corpus frequency alone is NOT evidence ("includes" was
 * 10/10 single in corpus but is semantically multi-valued). Each entry:
 *   - names a SUBJECT STATE, not an event/activity ("fixed", "found",
 *     "identified", "completed" are event-log predicates — excluded);
 *   - verified on the real corpus (255 files / 3707 facts) to have zero
 *     genuine multi-valued groups (the one "lives in" multi group is a
 *     benign suffix restatement: "Sydney, Australia" vs
 *     "Sydney, Australia (AEST timezone)" — superseding it loses nothing);
 *   - normalized form: lowercase, no trailing punctuation.
 * Adding an entry is a deliberate semantic act, not a data-driven batch job.
 */
const SINGLE_VALUED_PREDICATES = Object.freeze([
  "lives in",
  "is located in",
  "is located at",
  "runs on port",
  "was last updated on",
  "status",
  "is using",
  "is experiencing",
  "is saving",
]);

/** @returns {boolean} true when the normalized predicate is allow-listed. */
function _isSingleValuedPredicate(pred) {
  return typeof pred === "string" && SINGLE_VALUED_PREDICATES.includes(pred);
}

/** Kill switch: true ⇒ semantics enabled (default). */
function factOpsEnabled() {
  return process.env[KILL_SWITCH_ENV] !== "off";
}

/**
 * Shared normalization. ORDER MATTERS: collapse whitespace → trim →
 * strip trailing punctuation → trim again (a trailing space must not
 * shield the trailing period from stripping).
 */
function _normalize(s) {
  return String(s == null ? "" : s)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;:!?]+$/, "")
    .trim();
}

/**
 * Stable handle for a fact. Production facts coming out of the summarizer carry
 * NO key/id field — so identity falls back to the normalized subject|object
 * pair. Without this, every NOOP/UPDATE/DELETE decision would return a null
 * handle and the caller (FactIndex.addFacts) could never act on it.
 * @returns {string|null}
 */
function factKey(f) {
  if (!f || typeof f !== "object") return null;
  if (f.key) return String(f.key);
  if (f.id) return String(f.id);
  const subj = _normalize(f.subject);
  const obj = _normalize(f.object);
  const pred = _normalize(f.predicate);
  if (!subj && !obj) return null;
  // [PRED-GUARD-2 2026-11-08] Handles MUST carry the predicate whenever one
  // exists. Without it two facts sharing subject+object but differing in
  // predicate (which PRED-GUARD now allows to coexist) produce the SAME
  // handle, so _resolveFactByHandle() returns whichever was indexed first and
  // NOOP bookkeeping (provenance upgrade / lastSeen / session linkage) lands
  // on the WRONG record — an order-dependent bug proven on the real corpus
  // shape. Emitting subj|pred|obj keeps resolution exact. Handles are computed
  // per ingest and never persisted, so the format change is backward-safe;
  // the legacy 2-segment form is still resolved for older call sites.
  if (pred) return "anon:" + subj + "|" + pred + "|" + obj;
  return "anon:" + subj + "|" + obj;
}

/**
 * Length of the common leading token prefix between two clause strings.
 * Used as attribute identity: "lives in Sydney"/"lives in Melbourne" → 2.
 * @returns {number}
 */
function _commonPrefixLen(a, b) {
  const ta = _normalize(a).split(" ").filter(Boolean);
  const tb = _normalize(b).split(" ").filter(Boolean);
  const n = Math.min(ta.length, tb.length);
  let i = 0;
  while (i < n && ta[i] === tb[i]) i++;
  return i;
}

/**
 * Classify an incoming fact against existing facts.
 *
 * @param {object|null} incoming — { subject, object, category?, date?, ... }
 *                                 (may be null when opts.delete is used)
 * @param {Array<object>} existing — current corpus facts
 * @param {{ singleValued?: boolean, delete?: string|object, minPrefix?: number }} [opts]
 *   minPrefix — minimum shared leading tokens for UPDATE attribute match
 *               (default 2; raise for stricter matching).
 * @returns {{ op: "ADD"|"UPDATE"|"DELETE"|"NOOP", reason: string,
 *             existingKey?: string, supersededKeys?: string[], removedKey?: string }}
 */
function classifyIncoming(incoming, existing, opts = {}) {
  try {
    if (!factOpsEnabled()) {
      return { op: "ADD", reason: "kill-switch-off (legacy passthrough)" };
    }

    // DELETE — explicit retraction only, never inferred. Must run BEFORE the
    // incoming-validity guard: retractions carry no incoming fact.
    if (opts && opts.delete !== undefined) {
      const want = typeof opts.delete === "string" ? { key: opts.delete } : opts.delete;
      if (!Array.isArray(existing)) existing = [];
      const hit = existing.find((f) =>
        typeof opts.delete === "string"
          ? (f.key || f.id) === want.key
          : _normalize(f.subject) === _normalize(want.subject) && _normalize(f.object) === _normalize(want.object),
      );
      if (hit) {
        return { op: "DELETE", reason: "explicit retraction matched", removedKey: factKey(hit) };
      }
      return { op: "NOOP", reason: "retraction target not found (fail-open)" };
    }

    if (!incoming || typeof incoming !== "object") {
      return { op: "ADD", reason: "fail-open: invalid incoming" };
    }
    if (!Array.isArray(existing)) existing = [];

    const subj = _normalize(incoming.subject);
    const obj = _normalize(incoming.object);
    if (!subj || !obj) return { op: "ADD", reason: "fail-open: empty subject/object" };

    const sameSubject = existing.filter((f) => _normalize(f.subject) === subj);

    // NOOP — identical restatement (normalized subject+object match).
    // [PRED-GUARD 2026-11-08] subject+object alone is NOT identity when both
    // sides carry predicates: the real corpus (79 files / 1113 facts) has 44
    // same-subject+object pairs with DIFFERENT predicates (e.g. melanie
    // "had an injury in september" vs "still hurts from an injury in
    // september") — deduping them silently drops distinct facts on the ingest
    // path. When either side has no predicate (summarizer shape variance:
    // predicate sometimes embedded in the object) fall back to legacy
    // subject+object equality so cross-shape restatements still dedupe.
    const pred = _normalize(incoming.predicate);
    let matchTier = null; // 1 = s+p+o, 2 = legacy s+o, 3 = cross-shape composed
    const identical = sameSubject.find((f) => {
      const fobj = _normalize(f.object);
      if (pred && f.predicate) {
        // Tier 1 — both sides carry predicates: identity = subject+predicate+object.
        if (_normalize(f.predicate) === pred && fobj === obj) {
          matchTier = 1;
          return true;
        }
        return false;
      }
      // Tier 2 — legacy subject+object (predicate-less shapes dedup as before).
      if (fobj === obj) {
        matchTier = 2;
        return true;
      }
      // Tier 3 — shape-flip restatement: one side embeds the predicate in its
      // object string (corpus evidence 2026-11-08: 15 groups, e.g. predicate
      // "enjoys" + object "drawing flowers…" restated as a bare object
      // "enjoys drawing flowers…"). Exact normalized equality only — no
      // fuzzy match, so the false-NOOP surface stays minimal.
      if (pred && !f.predicate && pred + " " + obj === fobj) {
        matchTier = 3;
        return true;
      }
      if (!pred && f.predicate && _normalize(f.predicate) + " " + obj === fobj) {
        matchTier = 3;
        return true;
      }
      return false;
    });
    if (identical) {
      return {
        op: "NOOP",
        reason:
          matchTier === 1
            ? "identical restatement (normalized subject+predicate+object match)"
            : matchTier === 3
              ? "identical restatement (cross-shape composed match)"
              : "identical restatement (normalized subject+object match)",
        existingKey: factKey(identical),
      };
    }

    // UPDATE — Lane 1 [SV-LIST 2026-11-08]: the incoming fact carries an
    // explicit predicate that is single-valued BY MEANING (curated list).
    // Attribute identity is the exact normalized predicate — both sides must
    // carry it as a real predicate field (facts whose predicate is embedded in
    // the object string fall through to Lane 2 / ADD: strict shape requirement
    // keeps the automatic lane collision-free). Runs BEFORE Lane 2 so curated
    // semantics always win over the prefix heuristic.
    if (pred && _isSingleValuedPredicate(pred)) {
      const matches = sameSubject.filter((f) => _normalize(f.predicate) === pred);
      if (matches.length > 0) {
        return {
          op: "UPDATE",
          reason: `single-valued predicate re-stated ("${pred}" is in the curated allow-list)`,
          supersededKeys: matches.map((f) => factKey(f)).filter(Boolean),
        };
      }
    }

    // UPDATE — Lane 2 (legacy): caller-declared single-valued. Same subject +
    // same attribute clause (shared leading phrase). The shared prefix must
    // be ≥2 tokens (minPrefix) so "lives in X" vs "born in Y" (prefix 1:
    // "lives"/"born" differ ⇒ 0... actually "lives in X" vs "born in Y"
    // share nothing) and unrelated clauses never collide.
    if (opts.singleValued === true) {
      const minPrefix = typeof opts.minPrefix === "number" && opts.minPrefix >= 1 ? Math.floor(opts.minPrefix) : 2;
      const matches = sameSubject.filter((f) => {
        const shared = _commonPrefixLen(incoming.object, f.object);
        return (
          shared >= minPrefix &&
          shared < Math.max(_normalize(incoming.object).split(" ").length, _normalize(f.object).split(" ").length)
        );
      });
      if (matches.length > 0) {
        return {
          op: "UPDATE",
          reason: `single-valued attribute re-stated (shared prefix ≥${minPrefix})`,
          supersededKeys: matches.map((f) => factKey(f)).filter(Boolean),
        };
      }
    }

    // ADD — new fact or multi-valued attribute. Never silently overwrite.
    return {
      op: "ADD",
      reason: opts.singleValued === true ? "no shared-attribute clause matched" : "multi-valued or unknown attribute",
    };
  } catch (_) {
    return { op: "ADD", reason: "fail-open: classification error" };
  }
}

module.exports = {
  KILL_SWITCH_ENV,
  SINGLE_VALUED_PREDICATES,
  factOpsEnabled,
  classifyIncoming,
  factKey,
  _normalize,
  _commonPrefixLen,
  _isSingleValuedPredicate,
};
