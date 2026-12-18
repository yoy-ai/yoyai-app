/**
 * DCI Fact Extractor v8 — Production Categories + Temporal Events + Normalization
 *
 * CHANGES FROM v7:
 * - 30 production-ready categories (12 personal + 12 professional + 6 cross-context)
 * - Mandatory date extraction (every fact MUST have a date — inherit from session if missing)
 * - Temporal event extraction (structured timeline per session)
 * - Category normalization map (emotion/emotions/emotional support → emotion)
 * - Specificity enforcement (no "various topics", no generic summaries)
 *
 * ARCHITECTURE:
 * - Runs DURING the same GPT-4o-mini call as SessionSummarizer (zero extra API cost)
 * - Extracts structured atomic facts from conversation text
 * - Facts stored as .facts.json alongside .jsonl corpus files
 * - Facts indexed in-memory for instant retrieval
 */

const { tokenize: tokenizeWords } = require("../runtime/sdk/multilingual-tokenizer.js");
const { rankFacts, buildIdf, queryTerms, factHaystack, stemTerm } = require("./relevance-ranker.js");
const fs = require("fs");
const fsp = require("fs").promises;
const path = require("path");
const { getPath } = require("../runtime/paths");
const { Logger } = require("./logger");
// [DEBT 4.5 2026-11-15] Single owner for "which session did this fact come
// from?" — both .facts.json readers call it (this file + summarizer.getFacts).
// [T2-O 2026-11-15] Same owner now also answers "which TURN inside that
// session?". Turn ids used to be extracted by 7 hand-rolled copies across
// scripts/ (and dropped entirely by the dedup path below); this import is the
// only place ingest is allowed to learn a turn id.
const { withProvenance, resolveTurnId, recordAlsoTurn } = require("./fact-provenance");

// [FACT-OPS 2026-11-08] Step 3 production wire-up. Lazy + fail-open: if the
// classifier module is missing or throws at load, ingest behaves exactly as
// before (legacy ADD-everything). Never let opt-in semantics block a write.
let _factOps = null;
function _loadFactOps() {
  if (_factOps !== null) return _factOps;
  try {
    _factOps = require("./fact-ops.js");
  } catch (err) {
    // W50-compliant: log, never swallow. Legacy ADD-everything still runs.
    console.warn("[DCI:Facts] fact-ops unavailable, legacy passthrough:", (err && err.message) || err);
    _factOps = false;
  }
  return _factOps || null;
}

// Categories whose same-subject+same-object restatements are a TIMELINE, not a
// duplicate. Mirrors the R07 EXEMPT set in _applySupersession — collapsing a
// repeated event into one fact would DELETE real history from recall.
const REPEATABLE_CATEGORIES = new Set(["event", "travel", "history", "schedule", "milestone"]);

// Category normalization map — merges duplicate/variant categories
// Keys MUST be unique: a duplicate key in an object literal silently wins with
// the LAST value. review / policy / contract were each declared twice, leaving
// dead entries (effective mapping: review->opinion, policy->legal, contract->legal).
const CATEGORY_NORMALIZATION = {
  // Personal
  family: "family",
  relative: "family",
  siblings: "family",
  parents: "family",
  friends: "friends",
  friendship: "friends",
  social: "friends",
  pets: "pets",
  pet: "pets",
  animals: "pets",
  dog: "pets",
  cat: "pets",
  health: "health",
  medical: "health",
  allergy: "health",
  allergies: "health",
  condition: "health",
  food: "food",
  cooking: "food",
  diet: "food",
  recipe: "food",
  vegan: "food",
  restaurant: "food",
  meal: "food",
  travel: "travel",
  trip: "travel",
  vacation: "travel",
  "road trip": "travel",
  flight: "travel",
  home: "home",
  house: "home",
  apartment: "home",
  living: "home",
  decor: "home",
  hobby: "hobby",
  hobbies: "hobby",
  gaming: "hobby",
  games: "hobby",
  "video games": "hobby",
  crafts: "hobby",
  entertainment: "entertainment",
  movies: "entertainment",
  movie: "entertainment",
  tv: "entertainment",
  show: "entertainment",
  book: "entertainment",
  books: "entertainment",
  music: "entertainment",
  concert: "entertainment",
  finance_personal: "finance_personal",
  budget: "finance_personal",
  investment: "finance_personal",
  money: "finance_personal",
  education: "education",
  school: "education",
  university: "education",
  college: "education",
  course: "education",
  exam: "education",
  study: "education",
  lifestyle: "lifestyle",
  routine: "lifestyle",
  habit: "lifestyle",
  daily: "lifestyle",
  // Professional
  work_project: "work_project",
  project: "work_project",
  initiative: "work_project",
  deliverable: "work_project",
  work_task: "work_task",
  task: "work_task",
  assignment: "work_task",
  deadline: "work_task",
  todo: "work_task",
  work_meeting: "work_meeting",
  meeting: "work_meeting",
  standup: "work_meeting",
  presentation: "work_meeting",
  work_decision: "work_decision",
  decision: "work_decision",
  approval: "work_decision",
  work_client: "work_client",
  client: "work_client",
  customer: "work_client",
  account: "work_client",
  stakeholder: "work_client",
  work_team: "work_team",
  team: "work_team",
  colleague: "work_team",
  coworker: "work_team",
  manager: "work_team",
  employee: "work_team",
  hire: "work_team",
  staff: "work_team",
  business: "business",
  company: "business",
  startup: "business",
  revenue: "business",
  partnership: "business",
  deal: "business",
  finance_business: "finance_business",
  invoice: "finance_business",
  pricing: "finance_business",
  salary: "finance_business",
  payroll: "finance_business",
  tax: "finance_business",
  legal: "legal",
  contract: "legal",
  agreement: "legal",
  compliance: "legal",
  policy: "legal",
  nda: "legal",
  license: "legal",
  technology: "technology",
  software: "technology",
  hardware: "technology",
  system: "technology",
  infrastructure: "technology",
  cloud: "technology",
  server: "technology",
  api: "technology",
  database: "technology",
  code: "code",
  programming: "code",
  bug: "code",
  feature: "code",
  "pull request": "code",
  deployment: "code",
  codebase: "code",
  debug: "code",
  refactor: "code",
  professional_dev: "professional_dev",
  career: "professional_dev",
  certification: "professional_dev",
  training: "professional_dev",
  skill: "professional_dev",
  promotion: "professional_dev",
  interview: "professional_dev",
  resume: "professional_dev",
  // Cross-context
  opinion: "opinion",
  opinions: "opinion",
  view: "opinion",
  perspective: "opinion",
  thought: "opinion",
  belief: "opinion",
  review: "opinion",
  goal: "goal",
  goals: "goal",
  plan: "goal",
  aspiration: "goal",
  resolution: "goal",
  objective: "goal",
  event: "event",
  party: "event",
  gathering: "event",
  celebration: "event",
  conference: "event",
  wedding: "event",
  birthday: "event",
  location: "location",
  place: "location",
  city: "location",
  country: "location",
  address: "location",
  venue: "location",
  preference: "preference",
  favorite: "preference",
  favourite: "preference",
  like: "preference",
  dislike: "preference",
  taste: "preference",
  other: "other",
  misc: "other",
  general: "other",
  // Legacy LoCoMo-specific normalizations
  screenplay: "work_project",
  writing: "work_project",
  tournament: "hobby",
  emotion: "other",
  emotions: "other",
  "emotional support": "other",
};

// [BT 2026-11-08] Bi-temporal kill switch. Default ON (additive metadata only).
const BITEMPORAL_ON = !process.env.DCI_DISABLE_BITEMPORAL;

// [T2-R 2026-11-15] Candidate-depth budget has its OWN owner — it was
// previously the signature default 20 while every production lane passed the
// conversation render budget (15) instead, so the real candidate depth was
// 15 (frozen sample cat4 verified reach 11/20). Single number, single owner:
// frozen t2-samples-v1.json (seed 20261115, 70q cats 1/3/4) depth curve —
// cat4 reach 13/20@20 -> 15/20@50 (p95 24ms -> 135ms), flat beyond 50;
// cat1/cat3 accuracy 5.0%/0.0% UNCHANGED at every depth (no regression).
const FACT_CANDIDATE_DEPTH = 50;

class FactIndex {
  constructor(dataDir) {
    this._dataDir = dataDir;
    this._corpusDir = getPath("dciCorpus", dataDir);
    this._log = new Logger("DCI:Facts");
    this._facts = [];
    this._byEntity = new Map();
    this._byCategory = new Map();
    this._bySession = new Map();
    this._loaded = false;
    this._idf = null; // relevance-ranker IDF cache (invalidated on any mutation)
    // [T2-I 2026-11-15] Inverted n-gram index over fact haystacks. search()
    // used to run scoreFact() over EVERY fact (substring scans over 4 fields,
    // ~0.3ms/fact) — 1.2s for a 3.7k-fact corpus, on the hot path of every
    // memory_search turn (tools.js calls search() up to 10x per query).
    // The index maps 4-char grams -> fact objects; a query term can only
    // substring-match a haystack if one of its grams appears in it, so the
    // union of gram buckets is a GUARANTEED SUPERSET of the old full scan
    // (parity pinned by evals/t2i-fact-search-bench.js --check-keys).
    // Terms shorter than 4 chars fall back to the full scan — correctness
    // first, the tail is short.
    this._ngramIdx = null;
  }

  _normalizeCategory(category) {
    if (!category) return "other";
    const key = category.toLowerCase().trim();
    // Direct match in normalization map
    if (CATEGORY_NORMALIZATION[key]) return CATEGORY_NORMALIZATION[key];
    // Try singular/plural variants
    const singular = key.endsWith("s") ? key.slice(0, -1) : key + "s";
    if (CATEGORY_NORMALIZATION[singular]) return CATEGORY_NORMALIZATION[singular];
    // Default to original (lowercased) if no match
    return key;
  }

  // [DEBT cc 2026-11-19] Extracted from load(): per-fact ingestion pipeline
  // (normalize -> date backfill -> relative-date re-anchor -> provenance
  // backfill -> index). Same order, same guards; load() just counts files.
  // Throws propagate to the per-file catch in load() exactly as before.
  _ingestFacts(facts, data, sessionId) {
    for (const fact of facts) {
      if (!fact || typeof fact !== "object") continue;
      // Normalize category
      if (fact.category) fact.category = this._normalizeCategory(fact.category);
      // Ensure date
      if (!fact.date && data.sessionDate) fact.date = data.sessionDate;
      // [PROVEN 2026-11-06 port] Resolve relative date phrases at
      // load-time, anchored to the SESSION date (never wall-clock).
      // sessionId can be null now: withProvenance returns null when a
      // payload has neither a root sessionId nor a parseable name (it
      // used to be unconditionally truthy, so .match() was safe).
      const _sd = ((sessionId || "").match(/(\d{4}-\d{2}-\d{2})$/) || [null, data.sessionDate])[1];
      this._resolveRelativeDate(fact, _sd);
      // P2 provenance backfill: legacy facts (pre-2026-09) carry no
      // provenance field. Stamp "unknown" in-memory only — disk files
      // are never rewritten, so no migration risk.
      if (!fact.provenance) fact.provenance = "unknown";
      this._indexFact(fact);
    }
  }

  async load() {
    if (this._loaded) return;
    try {
      const files = await fsp.readdir(this._corpusDir).catch(() => []);
      // [2026-11-09] silent-catch answer (Bible §5): this per-file catch used
      // to be EMPTY — one corrupt .facts.json silently vanished ALL its facts
      // (user memory thinned with zero signal; convention: summarizer
      // bb33af9a9, store-sessions e339a6310). Counter + ONE warn after the
      // loop; load stays fail-open.
      let corruptFactFiles = 0;
      let lastCorruptFile = null;
      for (const f of files) {
        if (!f.endsWith(".facts.json")) continue;
        try {
          const data = JSON.parse(await fsp.readFile(path.join(this._corpusDir, f), "utf8"));
          // [DEBT 4.5 2026-11-15] Provenance now has ONE owner (fact-provenance):
          // the persisted root-level sessionId is the authority, the filename is
          // only the legacy fallback. This reader used to hand-roll the filename
          // parse while summarizer.getFacts() did no stamping at all — same fact,
          // two answers (0% traceable through that door; measured 2026-11-15).
          const { sessionId, facts } = withProvenance(data, f);
          this._ingestFacts(facts, data, sessionId);
        } catch (_) {
          corruptFactFiles += 1;
          lastCorruptFile = f;
        }
      }
      if (corruptFactFiles > 0) {
        this._log.warn(
          `FactIndex.load: ${corruptFactFiles} corrupt/unreadable .facts.json file(s) skipped` +
            (lastCorruptFile ? ` (last: ${lastCorruptFile})` : "") +
            " — their facts are NOT in memory",
        );
      }
      this._log.info(
        `Loaded ${this._facts.length} facts from ${files.filter((f) => f.endsWith(".facts.json")).length} sessions`,
      );
      this._loaded = true;
    } catch (err) {
      this._log.warn("Failed to load fact index: " + err.message);
      this._loaded = true;
    }
  }

  _resolveRelativeDate(fact, sessionDate) {
    if (!fact || !fact.date) return;
    if (/\(=\s*\d{4}-\d{2}-\d{2}\)/.test(fact.object || "")) return; // already anchored — never re-resolve
    // Double-shift guard: only resolve when fact.date is still the session's
    // own statement date. If the extractor already wrote a custom (event) date,
    // re-anchoring would shift it a second time.
    if (sessionDate && fact.date !== sessionDate) return;
    const anchor = new Date(fact.date + "T00:00:00Z");
    if (isNaN(anchor.getTime())) return;
    const text = fact.object || "";
    const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const addDays = (d, n) => {
      const x = new Date(d);
      x.setUTCDate(x.getUTCDate() + n);
      return x;
    };
    const fmt = (d) => d.toISOString().slice(0, 10);
    // next weekend = upcoming Saturday; last weekend = previous Saturday
    const nextSat = (d) => addDays(d, (6 - d.getUTCDay() + 7) % 7 || 7);
    const prevSat = (d) => addDays(d, -((d.getUTCDay() - 6 + 7) % 7 || 7));
    const resolve = (m) => {
      const q = m[0].toLowerCase();
      const num = (w) => WORDNUM[w] || (w === "a" || w === "an" ? 1 : NaN);
      let ev = null;
      if (/^(next|this) weekend/.test(q)) {
        ev = nextSat(anchor);
      } else if (/^last weekend/.test(q)) {
        ev = prevSat(anchor);
      } else if (/^(next|last) month/.test(q)) {
        // Clamp to end-of-month to avoid JS day-overflow (Aug 31 +1mo => Oct 1)
        ev = new Date(anchor);
        const d = ev.getUTCDate();
        ev.setUTCDate(1);
        ev.setUTCMonth(ev.getUTCMonth() + (q.startsWith("next") ? 1 : -1));
        const last = new Date(Date.UTC(ev.getUTCFullYear(), ev.getUTCMonth() + 1, 0)).getUTCDate();
        ev.setUTCDate(Math.min(d, last));
      } else if (/^(next|last) year/.test(q)) {
        ev = new Date(anchor);
        ev.setUTCFullYear(ev.getUTCFullYear() + (q.startsWith("next") ? 1 : -1));
      } else if (/^(next|last) week/.test(q)) {
        ev = addDays(anchor, q.startsWith("next") ? 7 : -7);
      } else if (/^tomorrow/.test(q)) {
        ev = addDays(anchor, 1);
      } else if (/^yesterday/.test(q)) {
        ev = addDays(anchor, -1);
      } else if (/^last night/.test(q)) {
        ev = addDays(anchor, -1);
      } else if (/^(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an) days? ago/.test(q)) {
        // m[1] is the FULL alternative (e.g. "two days ago") — re-extract the number word
        const dm = q.match(/^(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an) days? ago/);
        const n = dm ? (/^\d+$/.test(dm[1]) ? parseInt(dm[1], 10) : num(dm[1])) : NaN;
        if (!isNaN(n)) ev = addDays(anchor, -n);
      } else if (/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/.test(q)) {
        const target = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(q);
        let diff = (target - anchor.getUTCDay() - 1 + 7) % 7;
        if (diff === 0) diff = 6;
        ev = addDays(anchor, diff); // most recent past weekday
      }
      return ev;
    };
    const RX =
      /\b(next weekend|this weekend|last weekend|next month|last month|next year|last year|next week|last week|tomorrow|yesterday|last night|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an)\s+days?\s+ago)\b/gi;
    const m = RX.exec(text);
    if (!m) return;
    const ev = resolve(m);
    if (!ev || isNaN(ev.getTime())) return;
    const resolved = fmt(ev);
    if (resolved === fact.date) return; // already anchored
    fact._resolvedDate = resolved; // event date (QA reads [date] from this? no — see below)
    fact._statedDate = fact.date; // keep statement date for provenance
    fact.date = resolved; // QA block renders [date] — show EVENT date
    if (!/\(=\s*\d{4}-\d{2}-\d{2}\)/.test(fact.object)) {
      fact.object = fact.object.replace(m[0], m[0] + " (= " + resolved + ")");
    }
  }

  _indexFact(fact) {
    this._idf = null; // corpus changed -> rebuild IDF lazily
    this._ngramIdx = null; // [T2-I] haystack set changed -> rebuild gram index lazily
    const idx = this._facts.length;
    this._facts.push(fact);

    if (fact.subject) {
      const key = fact.subject.toLowerCase();
      if (!this._byEntity.has(key)) this._byEntity.set(key, []);
      this._byEntity.get(key).push(idx);
    }

    if (fact.category) {
      const key = this._normalizeCategory(fact.category);
      if (!this._byCategory.has(key)) this._byCategory.set(key, []);
      this._byCategory.get(key).push(idx);
    }

    if (fact.sessionId) {
      if (!this._bySession.has(fact.sessionId)) this._bySession.set(fact.sessionId, []);
      this._bySession.get(fact.sessionId).push(idx);
    }
  }

  addFacts(sessionId, facts, sessionDate, opts = {}) {
    this._removeSession(sessionId);
    const list = Array.isArray(facts) ? facts : [];
    // Caller contract for UPDATE: only a caller that KNOWS an attribute is
    // single-valued may ask for supersession. Default = multi-valued safety
    // (baseline proved 147 "contradictions" are mostly co-existing values).
    const allowSingleValued = !!(opts && opts.singleValued === true);
    const stats = { indexed: 0, deduped: 0, superseded: 0, failedOpen: 0 };
    for (const fact of list) {
      if (!fact || typeof fact !== "object") continue;
      this._ingestIncomingFact(fact, sessionId, sessionDate, allowSingleValued, stats);
    }
    this._log.info(
      `Added ${list.length} facts for ${sessionId} (indexed ${stats.indexed}, deduped ${stats.deduped}, superseded ${stats.superseded}; total: ${this._facts.length})`,
    );
    return stats;
  }

  // [DEBT cc 2026-11-19] Extracted from addFacts(): per-fact pipeline —
  // normalize -> session stamp -> date backfill -> relative-date re-anchor ->
  // provenance default -> classify (NOOP short-circuits to restatement
  // refresh) -> index. Same order, same guards as the inline original.
  _ingestIncomingFact(fact, sessionId, sessionDate, allowSingleValued, stats) {
    fact.sessionId = sessionId;
    if (fact.category) fact.category = this._normalizeCategory(fact.category);
    if (!fact.date && sessionDate) fact.date = sessionDate;
    // [PROVEN 2026-11-06 port] Same resolver on the runtime ingest path.
    this._resolveRelativeDate(fact, sessionDate);
    // P2 provenance: every fact carries its origin. "user" = spoken by the
    // user (highest trust). "assistant" = AI restatement — recall-loop risk,
    // filtered out of long-term promotion by trustedOnly.
    if (!fact.provenance) fact.provenance = "user";
    const stage = this._classifyAndResolveFact(fact, sessionDate, sessionId, allowSingleValued, stats);
    if (stage === "NOOP") return;
    this._indexFact(fact);
    stats.indexed++;
  }

  // [DEBT cc 2026-11-19] Extracted from addFacts(): classification stage —
  // decide NOOP / UPDATE / fresh-ADD for one incoming fact. Same calls, same
  // order, same guards as the inline original; returns "NOOP" when the fact
  // is a restatement (caller skips indexing, exactly as the old continue did).
  _classifyAndResolveFact(fact, sessionDate, sessionId, allowSingleValued, stats) {
    let decision = null;
    const cat = (fact.category || "").toLowerCase();
    if (!REPEATABLE_CATEGORIES.has(cat)) {
      const fo = _loadFactOps();
      if (fo && typeof fo.classifyIncoming === "function") {
        try {
          decision = fo.classifyIncoming(fact, this._facts, allowSingleValued ? { singleValued: true } : {});
        } catch (err) {
          decision = null; // fail-open: legacy ADD
          stats.failedOpen++;
          this._log.debug(`[FACT-OPS] classification failed open: ${(err && err.message) || err}`);
        }
      }
    }
    // NOOP — identical restatement. Do not index a duplicate; keep the older
    // record and let a user-spoken restatement upgrade an assistant-sourced one.
    if (decision && decision.op === "NOOP") {
      this._refreshRestatement(decision.existingKey, fact, sessionDate, sessionId);
      stats.deduped++;
      return "NOOP";
    }
    // UPDATE — caller declared single-valued and the attribute clause matched.
    // New fact wins; displaced facts get R07 flags + bi-temporal invalid_at.
    if (
      decision &&
      decision.op === "UPDATE" &&
      Array.isArray(decision.supersededKeys) &&
      decision.supersededKeys.length
    ) {
      stats.superseded += this._markSuperseded(decision.supersededKeys, fact, sessionDate);
    }
    return null;
  }
  /**
   * [FACT-OPS 2026-11-08] Resolve a classifyIncoming handle back to a live
   * record. Handles are `key`/`id` when present, otherwise the `anon:` fallback
   * built from the normalized subject|object pair (production facts have no ids).
   * @returns {object|null}
   */
  _resolveFactByHandle(handle) {
    if (!handle || typeof handle !== "string") return null;
    const direct = this._facts.find((f) => f && (f.key || f.id) === handle);
    if (direct) return direct;
    if (handle.indexOf("anon:") !== 0) return null;
    const fo = _loadFactOps();
    if (!fo || typeof fo._normalize !== "function") return null;
    const body = handle.slice(5);
    // [PRED-GUARD-2 2026-11-08] Two handle shapes are live: the legacy
    // `anon:subject|object` and the predicate-aware `anon:subject|predicate|object`
    // emitted by fact-ops when the fact carries a predicate. Resolving the
    // 3-segment form by subject+object alone would return the first record with
    // that pair — wrong whenever two facts share subject+object but differ in
    // predicate (now allowed by PRED-GUARD). Match on the full triple instead.
    const parts = body.split("|");
    if (parts.length >= 3) {
      const subj = parts[0];
      const pred = parts[1];
      const obj = parts.slice(2).join("|");
      return (
        this._facts.find(
          (f) =>
            f &&
            fo._normalize(f.subject) === subj &&
            fo._normalize(f.predicate) === pred &&
            fo._normalize(f.object) === obj,
        ) || null
      );
    }
    return this._facts.find((f) => f && fo._normalize(f.subject) + "|" + fo._normalize(f.object) === body) || null;
  }

  /**
   * [FACT-OPS 2026-11-08] NOOP bookkeeping — refresh the surviving record
   * instead of indexing a copy. Provenance only ever moves UP the trust ladder
   * (assistant → user); a lower-trust restatement never downgrades a fact.
   */
  _refreshRestatement(key, incoming, sessionDate, sessionId) {
    const target = this._resolveFactByHandle(key);
    if (!target) return;
    if (incoming && incoming.provenance === "user" && target.provenance !== "user") {
      target.provenance = "user";
    }
    // lastSeen = when the fact was last INGESTED (not its stated event date)
    const seen = sessionDate || (incoming && (incoming.date || incoming._statedDate)) || null;
    if (seen && (!target.lastSeen || seen > target.lastSeen)) target.lastSeen = seen;
    // [T2-O 2026-11-15] The deduped restatement still knows which TURN it was
    // said on — this path used to drop it, so a fact said twice cited only the
    // first line forever. Same shape as alsoSessionIds below (single owner
    // decides what counts as a turn id; absent stays absent, never "turn 0").
    recordAlsoTurn(target, incoming);
    // A deduped restatement still belongs to the session that spoke it, so keep
    // getSessionFacts() honest: record the extra session id AND index it. Without
    // this, a session whose facts are all restatements would look fact-less.
    if (sessionId && target.sessionId !== sessionId) {
      if (!Array.isArray(target.alsoSessionIds)) target.alsoSessionIds = [];
      if (target.alsoSessionIds.indexOf(sessionId) === -1) target.alsoSessionIds.push(sessionId);
      const at = this._facts.indexOf(target);
      if (at >= 0) {
        if (!this._bySession.has(sessionId)) this._bySession.set(sessionId, []);
        const bucket = this._bySession.get(sessionId);
        if (bucket.indexOf(at) === -1) bucket.push(at);
      }
    }
  }

  /**
   * [FACT-OPS 2026-11-08] UPDATE side — flag the displaced facts so recall
   * demotes them (R07 shape) and stamp the bi-temporal interval. Additive,
   * in-memory, kill-switchable via DCI_DISABLE_BITEMPORAL (same as R07).
   * @returns {number} how many records were actually marked
   */
  _markSuperseded(keys, incoming, sessionDate) {
    let n = 0;
    const at = (incoming && (incoming.date || incoming._statedDate)) || sessionDate || null;
    for (const key of keys) {
      const target = this._resolveFactByHandle(key);
      if (!target || target === incoming) continue;
      if (target.superseded === true) continue;
      target.superseded = true;
      target.supersededBy = at || "a newer fact";
      target.supersededWith = (incoming && incoming.object) || "";
      if (BITEMPORAL_ON) {
        try {
          const tv = require("../memory/temporal-validity.js");
          if (tv && typeof tv.stampValidity === "function") {
            tv.stampValidity(target, {
              validAt: target.date || undefined,
              invalidAt: at,
              supersededBy: (function () {
                const fo = _loadFactOps();
                return fo && typeof fo.factKey === "function" ? fo.factKey(incoming) || undefined : undefined;
              })(),
            });
          } else {
            target.valid_at = target.valid_at || target.date || null;
            target.invalid_at = at;
          }
        } catch (err) {
          this._log.debug(`[FACT-OPS] bi-temporal stamp skipped: ${(err && err.message) || err}`);
          target.valid_at = target.valid_at || target.date || null;
          target.invalid_at = at;
        }
      }
      n++;
    }
    return n;
  }

  _removeSession(sessionId) {
    this._facts = this._facts.filter((f) => f.sessionId !== sessionId);
    this._byEntity.clear();
    this._byCategory.clear();
    this._bySession.clear();
    const tempFacts = this._facts;
    this._facts = [];
    for (const fact of tempFacts) {
      this._indexFact(fact);
    }
  }

  /**
   * [T2-I 2026-11-15] Candidate pre-filter — inverted 4-char-gram index.
   *
   * scoreFact() matches by substring (or stem-substring), so a fact can only
   * score if at least one query term (or its stem) appears inside its
   * haystack. Any substring of length L contains all of its own 4-char grams,
   * therefore "the union of the query terms' gram buckets" is a GUARANTEED
   * SUPERSET of every scoring fact. Ranking then runs over that subset with
   * the ORIGINAL scoreFact unchanged, so order and scores are identical to
   * the full scan (pinned: evals/t2i-fact-search-bench.js --check-keys, 150
   * frozen questions, 0 drift allowed).
   *
   * Terms shorter than 4 chars skip the index (they have no grams) and force
   * the full-scan path — correctness over the short tail.
   * Haystack/stem ownership stays in relevance-ranker (single owner).
   */
  _gramCandidates(facts, query) {
    const terms = queryTerms(query); // same normalisation as rankFacts
    if (!terms.length) return null;
    let needFullScan = false;
    const grams = new Set();
    for (const term of terms) {
      const probes = [term];
      const st = stemTerm(term); // stem has the same inclusion guarantee
      if (st) probes.push(st);
      for (const p of probes) {
        if (p.length < 4) {
          needFullScan = true; // short term: grams cannot pin it
          continue;
        }
        for (let i = 0; i <= p.length - 4; i++) grams.add(p.slice(i, i + 4));
      }
    }
    if (needFullScan || !grams.size) return facts;
    if (!this._ngramIdx) {
      const idx = new Map(); // gram -> Set<fact>
      for (const fact of facts) {
        const hs = factHaystack(fact);
        for (let i = 0; i <= hs.length - 4; i++) {
          const g = hs.slice(i, i + 4);
          let s = idx.get(g);
          if (!s) idx.set(g, (s = new Set()));
          s.add(fact);
        }
      }
      this._ngramIdx = idx;
    }
    const out = new Set();
    for (const g of grams) {
      const bucket = this._ngramIdx.get(g);
      if (bucket) for (const f of bucket) out.add(f);
    }
    return [...out];
  }

  search(query, maxResults = FACT_CANDIDATE_DEPTH) {
    if (!query || !this._facts.length) return [];
    // [2026-09-26] Relevance-rankered retrieval (replaces flat "+1 per term" scoring
    // which injected stale facts on common words like "context"/"message").
    // Pipeline: IDF weighting -> coverage gate -> recency decay -> floor + MMR.
    if (!this._idf) this._idf = buildIdf(this._facts);
    // Fresh rareThreshold per query; cache the expensive IDF/ubiquity model only.
    const idfModel = { ...this._idf, _rareThreshold: null };
    // [T2-I] rank only the guaranteed-superset candidates, not every fact.
    const candidates = this._gramCandidates(this._facts, query) || this._facts;
    const ranked = rankFacts(candidates, query, { limit: maxResults, idfModel });
    // [2026-10-08 R07] Correction takes effect: superseded facts demoted + flagged
    // so recall never leads the LLM to answer with retracted information.
    return this._applySupersession(ranked);
  }

  /**
   * [R07 2026-10-08] Supersession — "correction takes effect" guarantee.
   *
   * RULE (deliberately narrow — false supersession is worse than none):
   *   SAME subject + SAME predicate + DIFFERENT object  ⇒  newest WINS,
   *   older fact gets `superseded=true` + demoted to the tail of results.
   *
   * NOT supersession (left untouched):
   *   - SAME subject+predicate+object, different dates ⇒ repeat events
   *     ("visited Japan" twice = timeline, both stay)
   *   - event/travel/history/schedule categories ⇒ historical record, exempt
   *   - facts with no subject or predicate ⇒ nothing to key on
   *
   * In-memory flags only — disk .facts.json files are never rewritten
   * (same pattern as provenance backfill). Volatile stale labels (14d) are
   * independent and still apply.
   */
  _applySupersession(facts) {
    if (!Array.isArray(facts) || facts.length < 2) return facts;
    const EXEMPT = new Set(["event", "travel", "history", "schedule", "milestone"]);
    // R07-F001 (2026-10-11): predicates that can legitimately hold MULTIPLE
    // values at the same time. Two different objects for these are NOT a
    // correction — flagging the older one SUPERSEDED tells the model that a
    // still-true fact was retracted (e.g. "likes tea" killed by "likes coffee").
    // The rule above already says "false supersession is worse than none";
    // this set makes that true for the predicates the extractor actually emits.
    const MULTI_VALUED_PREDICATES = new Set([
      "likes",
      "dislikes",
      "loves",
      "hates",
      "prefers",
      "enjoys",
      "favours",
      "favors",
      "has",
      "owns",
      "uses",
      "knows",
      "speaks",
      "reads",
      "watches",
      "plays",
      "works with",
      "collaborates with",
      "manages",
      "reports to",
      "visited",
      "went to",
      "travelled to",
      "traveled to",
      "discussed",
      "mentioned",
      "decided",
      "decided to use",
      "completed",
      "submitted",
      "is learning",
      "has skill",
      "is interested in",
      "is working on",
    ]);
    const groups = new Map();
    for (const f of facts) {
      if (!f.subject || !f.predicate) continue;
      const cat = (f.category || "").toLowerCase();
      if (EXEMPT.has(cat)) continue;
      if (MULTI_VALUED_PREDICATES.has(f.predicate.toLowerCase().trim())) continue;
      const key = f.subject.toLowerCase().trim() + "|" + f.predicate.toLowerCase().trim();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(f);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const objects = new Set(group.map((f) => (f.object || "").toLowerCase().trim()));
      if (objects.size < 2) continue; // same object = repeat events, NOT a correction
      group.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
      const current = group[0];
      for (let i = 1; i < group.length; i++) {
        const f = group[i];
        f.superseded = true;
        f.supersededBy = current.date || current.sessionId || "a newer fact";
        f.supersededWith = current.object || "";
        // [BT 2026-11-08] Bi-temporal interval (Zep-style): valid_at = when the
        // fact became true (its own event/statement date); invalid_at = when a
        // newer fact for the same subject+predicate displaced it. Additive
        // metadata only — disk .facts.json is never rewritten, and the whole
        // block is kill-switchable via DCI_DISABLE_BITEMPORAL=1.
        if (BITEMPORAL_ON) {
          f.valid_at = f.date || null;
          f.invalid_at = current.date || null;
        }
      }
      if (BITEMPORAL_ON) {
        // Surviving fact is open-ended: true from its date, still valid now.
        current.valid_at = current.date || null;
        current.invalid_at = null;
      }
    }
    return facts.filter((f) => !f.superseded).concat(facts.filter((f) => f.superseded));
  }

  getEntityFacts(entity) {
    const key = entity.toLowerCase();
    const indices = this._byEntity.get(key) || [];
    return indices.map((i) => this._facts[i]);
  }

  getSessionFacts(sessionId) {
    const indices = this._bySession.get(sessionId) || [];
    return indices.map((i) => this._facts[i]);
  }

  getCategoryFacts(category) {
    const key = this._normalizeCategory(category);
    const indices = this._byCategory.get(key) || [];
    return indices.map((i) => this._facts[i]);
  }

  /**
   * Get facts within a date range (inclusive)
   */
  getDateRangeFacts(fromDate, toDate) {
    return this._facts.filter((f) => {
      if (!f.date) return false;
      return f.date >= fromDate && f.date <= toDate;
    });
  }

  /**
   * Get timeline of all dated facts sorted chronologically
   */
  getTimeline() {
    return this._facts.filter((f) => f.date).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  }

  getEntities() {
    return Array.from(this._byEntity.keys());
  }

  /**
   * P2 provenance trust filter — returns only facts the user actually stated.
   * Used by long-term promotion paths so assistant restatements (recall-loop
   * risk) can never graduate into high-trust memory. "unknown" legacy facts
   * pass through so the historical corpus stays searchable.
   */
  trustedFactsOnly() {
    return this._facts.filter((f) => f.provenance === "user" || f.provenance === "unknown");
  }

  getCategories() {
    return Array.from(this._byCategory.keys());
  }

  count() {
    return this._facts.length;
  }

  formatFacts(facts) {
    if (!facts || facts.length === 0) return "";
    const lines = facts.map((f) => {
      let line = `\u2022 ${f.subject || "?"} ${f.predicate || ""} ${f.object || ""}`;
      if (f.date) line += ` [${f.date}]`;
      if (f.category) line += ` (${f.category})`;
      // [R07 2026-10-08] Source traceback: show which session the fact came
      // from so recalled memories can be traced back to their origin.
      if (f.sessionId) line += ` 〔src: ${String(f.sessionId).slice(0, 40)}〕`;
      if (f.stale) line += ` ⚠️ STALE — verify before relying on this`;
      if (f.superseded)
        line += ` ⚠️ SUPERSEDED [${f.supersededBy}] — CORRECTED to: ${f.supersededWith || "(see newer fact)"}`;
      // [BT 2026-11-08] Valid-until window so the model can reason about
      // "true then, not now" instead of discarding the timeline entirely.
      if (f.valid_at && f.invalid_at) line += ` 〔valid ${f.valid_at} → ${f.invalid_at}〕`;
      return line;
    });
    return lines.join("\n");
  }

  formatSummary() {
    if (this._facts.length === 0) return "";
    const categories = this.getCategories();
    const entityCount = this.getEntities().length;
    const datedCount = this._facts.filter((f) => f.date).length;
    return `${this._facts.length} facts across ${categories.length} categories, ${entityCount} entities. ${datedCount}/${this._facts.length} dated. Categories: ${categories.join(", ")}`;
  }

  clear() {
    this._facts = [];
    this._byEntity.clear();
    this._byCategory.clear();
    this._bySession.clear();
    // [T2-I 2026-11-15] clear() rebuilt none of the derived caches — a stale
    // _idf survived a wipe and silently scored the NEW corpus with the OLD
    // document frequencies (found while wiring the gram index; same owner).
    this._idf = null;
    this._ngramIdx = null;
    this._loaded = false;
  }
}

function buildFactExtractionPrompt(turns) {
  // Defensive: legacy callers may pass a raw string or null — normalize to turns array
  if (typeof turns === "string") turns = [{ user: turns, assistant: "" }];
  if (!Array.isArray(turns)) turns = [];
  // [2026-11-12] Hard payload ceiling: a single summarisation request must never
  // exceed ~48K chars (~12K tokens). Turns are taken newest-first, so the tail
  // (most recent context) always survives the cut.
  const MAX_TOTAL_CHARS = 48000;
  const parts = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    const piece = `Turn ${i + 1} [${t.date || "unknown"}]:\n  User: ${(t.user || "").substring(0, 600)}\n  Assistant: ${(t.assistant || "").substring(0, 600)}`;
    if (used + piece.length > MAX_TOTAL_CHARS && parts.length > 0) break;
    parts.push(piece);
    used += piece.length;
  }
  const convText = parts.reverse().join("\n\n");

  return convText;
}

/**
 * The combined prompt that asks for BOTH topic card AND facts in one call.
 * v8: 30 production categories, mandatory dates, temporal events, specificity rules.
 */
function buildCombinedPrompt(turns) {
  const convText = buildFactExtractionPrompt(turns);

  return `Analyze this conversation and extract structured information.

Conversation:
${convText}

Respond in JSON format ONLY:
{
  "topic": "3-5 word topic summary (be specific, NOT 'various topics')",
  "entities": ["list of proper nouns: names, places, organizations"],
  "dates": ["any specific dates mentioned"],
  "summary": "1-2 sentence summary of what was discussed (be specific about topics, people, actions)",
  "relatedTopics": ["other potential topics this connects to"],
  "events": [
    {
      "date": "YYYY-MM-DD or YYYY-MM (use the conversation date if mentioned)",
      "event": "what happened on this date"
    }
  ],
  "facts": [
    {
      "subject": "who/what the fact is about (proper noun — person name, project name, place)",
      "predicate": "relationship/action (has, likes, works at, went to, discussed, decided, completed, etc.)",
      "object": "the specific detail/value — be EXHAUSTIVE and SPECIFIC, never use 'various' or 'multiple'",
      "category": "MUST be ONE of these exact values: family, friends, pets, health, food, travel, home, hobby, entertainment, finance_personal, education, lifestyle, work_project, work_task, work_meeting, work_decision, work_client, work_team, business, finance_business, legal, technology, code, professional_dev, opinion, goal, event, location, preference, other",
      "date": "YYYY-MM-DD or YYYY-MM — MANDATORY. If the conversation mentions a date, use it. If not, use the session date from the turn headers above.",
      "provenance": "\"user\" if the info comes from the User's own words, \"assistant\" if it only appears in Assistant text"
    }
  ]
}

CRITICAL EXTRACTION RULES:
1. Extract EVERY atomic fact — do NOT summarize multiple facts into one. "Nate has a dog named Max" and "Nate has three turtles since 2019" are TWO separate facts.
2. EVERY fact MUST have a date — use the conversation date from the turn headers if no specific date is mentioned.
3. Be SPECIFIC — never use "various", "multiple", "several topics". State exact details.
4. Category MUST be one of the 30 listed above — choose the best fit.
5. Extract EVENTS separately from facts — events are things that happened on specific dates.
6. For work conversations: extract project names, deadlines, decisions, client names, task assignments.
7. For personal conversations: extract preferences, relationships, hobbies, health info, plans.
8. Aim for 5-20 facts per conversation — be thorough, not lazy.
9. RECALL-LOOP GUARD: When the Assistant text is merely RESTATING something the User said earlier (e.g. "you told me that...", "as you mentioned...", "你上次話..."), do NOT extract that as a new fact — it is a memory echo, not new information. Only extract information NEWLY stated in the User turns of THIS conversation.
10. PROVENANCE: For each fact, set "provenance" to "user" if the information originates from the User's own words, or "assistant" if it only appears in the Assistant's text (AI inference, suggestions, or restatement). Default to "user" when unclear.

Examples:
- "Nate mentioned his dog Max" \u2192 { "subject": "Nate", "predicate": "has", "object": "a dog named Max (golden retriever)", "category": "pets", "date": "2022-05-15" }
- "Joanna submitted her screenplay in June" \u2192 { "subject": "Joanna", "predicate": "submitted", "object": "her screenplay to a competition", "category": "work_project", "date": "2022-06" }
- "The team decided to use React for the frontend" \u2192 { "subject": "team", "predicate": "decided to use", "object": "React for the frontend", "category": "work_decision", "date": "2025-03-10" }
- "Sarah's API key is sk-xxx" \u2192 DO NOT extract credentials as facts (security risk)`;
}

module.exports = { FactIndex, buildCombinedPrompt, FACT_CANDIDATE_DEPTH };
