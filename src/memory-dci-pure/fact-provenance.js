/**
 * fact-provenance — the SINGLE OWNER of the question "which session did this
 * fact come from?".
 *
 * WHY (measured 2026-11-15 by direct census, both figures reproduced):
 *
 *   ALL corpora (DavidParker + Brian + DCI-Test, 412 .facts.json files):
 *   per-fact  sessionId persisted on disk :    0 / 5938   (  0.0%)
 *   root-level sessionId persisted        :  412 / 412    (100.0%)
 *
 *   DavidParker alone (268 files / 3897 facts):
 *   FactIndex.load()            coverage 3897 / 3897  (100%)  -- derives it
 *                                                              from the FILENAME
 *   SessionSummarizer.getFacts() coverage    0 / 3897  (  0%)  -- returned the
 *                                                              payload untouched
 *
 * So the same fact was traceable through one door and anonymous through the
 * other: formatFacts() dropped its 〔src: …〕 traceback and recall_original had
 * no session to point at. Two readers, two answers, no owner.
 *
 * The authority is the PERSISTED root-level sessionId, never the filename: a
 * renamed or copied file (or a channel-day merge) must not silently
 * re-attribute every fact inside it. The filename stays as a last-resort
 * fallback for legacy payloads that predate the root field.
 *
 * Backfill verdict (asked by debt 4.5): unnecessary. The root sessionId is
 * present in 411/411 files, so stamping at READ time reaches 100% of legacy
 * facts without rewriting a single byte of disk. New writes additionally
 * persist it per fact, so provenance survives even a payload that is split or
 * re-serialised downstream.
 */

/**
 * Resolve the session identity of a parsed .facts.json payload.
 * Precedence: persisted root sessionId  >  filename-derived id.
 *
 * @param {object|null} payload   parsed .facts.json contents
 * @param {string} [fileNameOrId] file name ("desktop-2026-09-25.facts.json") or bare id
 * @returns {string|null}
 */
function resolveSessionId(payload, fileNameOrId) {
  const persisted = payload && typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
  if (persisted) return persisted;
  const raw = typeof fileNameOrId === "string" ? fileNameOrId : "";
  if (!raw) return null;
  const stripped = raw.endsWith(".facts.json") ? raw.slice(0, -".facts.json".length) : raw;
  return stripped || null;
}

/**
 * Stamp sessionId onto every fact that does not already carry one.
 *
 * Additive and idempotent: an existing per-fact sessionId is never clobbered,
 * so a fact that already knows its origin keeps it. Returns the same array
 * (mutated in place) for convenient chaining.
 *
 * @param {Array<object>} facts
 * @param {string|null} sessionId
 * @returns {Array<object>}
 */
function stampSessionId(facts, sessionId) {
  const list = Array.isArray(facts) ? facts : [];
  if (!sessionId) return list;
  for (const fact of list) {
    if (!fact || typeof fact !== "object") continue;
    if (!fact.sessionId) fact.sessionId = sessionId;
  }
  return list;
}

/**
 * Read-side one-shot: resolve identity from a payload, then stamp its facts.
 * This is what every .facts.json reader should call instead of hand-rolling
 * the filename parse.
 *
 * @param {object|null} payload
 * @param {string} [fileNameOrId]
 * @returns {{sessionId: string|null, facts: Array<object>}}
 */
function withProvenance(payload, fileNameOrId) {
  const sessionId = resolveSessionId(payload, fileNameOrId);
  const facts = stampSessionId(payload && payload.facts, sessionId);
  return { sessionId, facts };
}

/* ─────────────────────────── TURN identity (T2-O) ───────────────────────────
 * T2-D answered "which session did this fact come from?" (0% -> 100%). It did
 * NOT answer "which turn inside that session?", so turn ids were extracted by
 * SEVEN hand-rolled copies in scripts/ (7x `dia_id: turn.dia_id || ""`), each
 * free to drift (one already used `|| null`). Worse, the ingest dedup path
 * dropped the incoming turn entirely: a restatement that was deduped into an
 * older record lost the line it was actually said on.
 *
 * Measured 2026-11-15 on the production-shaped payload (fact with no turn id
 * supplied by the extractor):
 *   facts carrying a turn id through addFacts : 0 / 1   (0.0%)
 *   facts carrying sessionId                  : 1 / 1   (100%, T2-D holds)
 *
 * ABSENT IS UNKNOWN. Nothing here ever invents "turn 0" or "" — a fact with no
 * turn id stays without one, because a wrong citation is worse than none.
 * Facts already on disk remain valid: they simply read back as unknown.
 */

/** Canonical field name for the turn/dialog index on a fact or a raw turn. */
const TURN_FIELD = "dia_id";

/**
 * Read the turn id off a fact, or off a raw corpus turn.
 *
 * Accepts the corpus spelling (`dia_id`, what locomo uses and what the probes
 * already emit) and the object spelling (`turnId`) so a caller does not have to
 * translate. Returns null — never 0, never "" — when the turn is unknown.
 *
 * @param {object|null} source  fact or raw turn
 * @returns {string|null}
 */
function resolveTurnId(source) {
  if (!source || typeof source !== "object") return null;
  const raw = source[TURN_FIELD] != null ? source[TURN_FIELD] : source.turnId;
  if (raw == null) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? String(raw) : null;
  const text = String(raw).trim();
  return text || null;
}

/**
 * Stamp ONE known turn id onto every fact that does not already carry one.
 *
 * Additive and idempotent, exactly like stampSessionId: a fact that already
 * knows its turn keeps it. A null/empty turn id is a no-op, so a caller that
 * genuinely does not know the turn cannot corrupt provenance by passing "".
 *
 * @param {Array<object>} facts
 * @param {string|number|null} turnId
 * @returns {Array<object>} same array, mutated in place
 */
function stampTurnId(facts, turnId) {
  const list = Array.isArray(facts) ? facts : [];
  const id = resolveTurnId({ turnId });
  if (!id) return list;
  for (const fact of list) {
    if (!fact || typeof fact !== "object") continue;
    if (!resolveTurnId(fact)) fact[TURN_FIELD] = id;
  }
  return list;
}

/**
 * Record the turns a fact has ALSO been said on, without overwriting the
 * primary one. Mirrors `alsoSessionIds` (T2-D) for the same reason: a deduped
 * restatement belongs to the turn that spoke it too, and dropping it makes the
 * citation trail silently one-line short.
 *
 * @param {object} target   surviving fact
 * @param {object} incoming deduped restatement carrying a turn id
 * @returns {boolean} true when a new turn id was recorded
 */
function recordAlsoTurn(target, incoming) {
  if (!target || typeof target !== "object") return false;
  const turnId = resolveTurnId(incoming);
  if (!turnId) return false;
  const primary = resolveTurnId(target);
  if (primary === turnId) return false;
  if (!primary) {
    target[TURN_FIELD] = turnId; // first real turn for this fact
    return true;
  }
  if (!Array.isArray(target.alsoTurnIds)) target.alsoTurnIds = [];
  if (target.alsoTurnIds.indexOf(turnId) !== -1) return false;
  target.alsoTurnIds.push(turnId);
  return true;
}

module.exports = {
  resolveSessionId,
  stampSessionId,
  withProvenance,
  TURN_FIELD,
  resolveTurnId,
  stampTurnId,
  recordAlsoTurn,
};
