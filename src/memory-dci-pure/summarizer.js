/**
 * Session Summarizer v2 — Topic Cards + Atomic Facts in ONE API Call.
 * Owner of the per-session topic-card + facts extraction path: one API call at
 * ingestion, writing .topic.json AND .facts.json. Model/provider come from the
 * internal provider router, not from this header.
 */

const fsp = require("fs").promises;
const path = require("path");
const { getPath } = require("../runtime/paths");
const { WriteQueue } = require("./write-queue"); // [FIX] atomic topic-card write referenced undeclared class
const { Logger } = require("./logger");
const { buildCombinedPrompt } = require("./fact-extractor");
const { rankRecords } = require("./relevance-ranker"); // [FIX] shared relevance gate for related-session push
// [DEBT 4.5 2026-11-15] Single owner for fact session provenance; both
// .facts.json readers AND the write path call it (this file + FactIndex.load).
const { withProvenance, stampSessionId, resolveSessionId } = require("./fact-provenance");

/**
 * Provider-failure classification — the ONLY place provider error wording is
 * interpreted. Callers that need the heal path (summarize, expandQuery) ask
 * this; they no longer carry their own copy.
 *
 * Why it exists: the heal gate used to be hand-copied into both call sites, and
 * each incident was then patched twice (2026-09-15 stale key -> 401 forever;
 * 2026-09-18 stale model id -> 400 forever, 25 days silent; 2026-11-03 Z.AI 429
 * code 1310 "7-day usage limit" -> regex missed it, 5 days silent; 2026-11-08
 * expandQuery still on the pre-09-18 copy). One table, both paths.
 */
const _QUOTA_RE =
  /insufficient balance|no resource package|quota|usage limit|rate limit|rate_limit|too many requests|7-day|"code"\s*:\s*"?1310/i;
const _MODEL_RE = /model.*(not|doesn.{0,3}t|does not) exist|invalid model|unknown model|not found/i;

/** true when (status, text) is a dead key/provider worth ONE re-resolve + retry. */
function _isHealable(status, text) {
  const head = String(text == null ? "" : text);
  if (status === 401 || status === 403) return true;
  if (status === 429) return _QUOTA_RE.test(head.slice(0, 400));
  if (status === 400 || status === 404) return _MODEL_RE.test(head.slice(0, 300));
  return false;
}

/**
 * Strip orphan surrogates — the ONLY owner of broken-encoding cleanup.
 * [FIX 2026-09-24] Orphan surrogates (broken-encoding residue in pasted
 * text) survive JSON.stringify and make DeepSeek's strict parser return
 * 400 "failed to parse JSON value". Strip them BEFORE the request.
 * [DEBT 2026-11-17 queue row 306] Was hand-copied into summarize() and
 * expandQuery(); both call this one owner now (sonarjs/no-identical-functions).
 */
const stripSurrogates = (t) =>
  typeof t === "string"
    ? t.replace(/[\uD800-\uDFFF]/gu, (ch) => {
        const cp = ch.codePointAt(0);
        return cp >= 0x10000 ? ch : "\uFFFD"; // keep valid pairs, drop orphans
      })
    : t;

class SessionSummarizer {
  constructor({ dataDir, apiKey, model, baseUrl }) {
    this._dataDir = dataDir;
    this._corpusDir = getPath("dciCorpus", dataDir);
    this._apiKey = apiKey || null;
    this._model = model || "gpt-4o-mini";
    this._baseUrl = baseUrl || "https://api.openai.com/v1";
    this._log = new Logger("DCI:Summarizer");
    this._cache = new Map(); // session_id → topic card
    // [T2-V 2026-11-15] expandQuery memo, question text → probes. The AE
    // fan-out fires on ~64% of David's searches and every repeat of the same
    // question paid the full LLM completion again (temperature 0 makes probe
    // text deterministic per question; failure results are NOT cached so a
    // healed key retries honestly). Bounded: 50 entries, oldest insertion
    // evicted first (Map iterates insertion order). In-memory only — a fresh
    // process starts cold, matching the topic-card cache's lifetime.
    this._expandCache = new Map();
    this._loaded = false;
    // [2026-11-03] heal budget: account-wide quota (7-day limit) kills sibling
    // keys ONE per heal — 6 zai keys need multiple consecutive heal chances.
    this._authHealBudget = 5;
    this._AUTH_HEAL_BUDGET_MAX = 5;
  }

  setApiKey(key) {
    this._apiKey = key;
    this._authRetriedOnce = false; // new key → allow auth-failure retries again
    this._authHealBudget = this._AUTH_HEAL_BUDGET_MAX; // [2026-11-03] refill on explicit key set
  }

  /**
   * FIX (2026-09-15): a 401/403 means stale or DEAD key, not a transient blip.
   * The owner registers a handler here so it can re-resolve a working provider
   * instead of 401-ing on every single turn (which looked like a hang).
   */
  setAuthErrorHandler(fn) {
    this._onAuthError = typeof fn === "function" ? fn : null;
  }

  setModel(model) {
    this._model = model;
  }

  setBaseUrl(baseUrl) {
    this._baseUrl = baseUrl;
  }

  /**
   * Load all cached topic cards + facts from disk into memory
   */
  async loadCache() {
    // [T2-E 2026-11-15] Single-flight. getTopicCard is now called
    // concurrently (one per search result entry), and the guard below used to
    // be a plain `_loaded` flag: 15 in-flight calls ALL saw false and each ran
    // the full 647-card directory scan — the format step paid it up to 15x.
    // Every caller now awaits the SAME load; later calls resolve at ~0ms.
    if (this._loaded) return;
    if (this._loadInFlight) return this._loadInFlight;
    this._loadInFlight = (async () => {
      try {
        const files = await fsp.readdir(this._corpusDir).catch(() => []);
        let corrupt = 0;
        let lastCorruptErr = "";
        for (const f of files) {
          if (f.endsWith(".topic.json")) {
            try {
              const data = JSON.parse(await fsp.readFile(path.join(this._corpusDir, f), "utf8"));
              const sid = f.replace(".topic.json", "");
              this._cache.set(sid, data);
            } catch (e) {
              // Silent-skip (silent-catch audit 2026-11-09): a corrupt card made
              // that session's cache invisible, so every summarize() burned a
              // fresh API call with zero signal. Count + warn ONCE after the
              // loop (same convention as tools.js DF-probe, commit 64ca4cae1).
              corrupt++;
              lastCorruptErr = e.message;
            }
          }
        }
        if (corrupt > 0) {
          this._log.warn(
            `Corrupt topic cards skipped: ${corrupt} (those sessions re-summarize on demand) — last: ${lastCorruptErr}`,
          );
        }
        this._log.info(`Loaded ${this._cache.size} cached topic cards`);
        this._loaded = true;
      } catch (err) {
        this._log.warn("Failed to load topic card cache: " + err.message);
        this._loaded = true;
      } finally {
        this._loadInFlight = null;
      }
    })();
    return this._loadInFlight;
  }

  /**
   * Generate topic card + extract facts for a session using GPT-4o-mini
   * COMBINED call — topic card AND atomic facts in ONE API request
   * @param {string} sessionId
   * @param {Array} turns - Array of { user, assistant, date }
   * @returns {Promise<Object>} { topic, entities, dates, summary, relatedTopics, facts }
   */
  async summarize(sessionId, turns, _attempt = 0) {
    if (!this._apiKey) {
      this._log.warn("No API key — skipping summarization for " + sessionId);
      return null;
    }

    await this.loadCache();
    const cachedCard = this._cache.get(sessionId);
    const incomingTurnCount = Array.isArray(turns) ? turns.length : 0;
    if (cachedCard) {
      // A cached card is valid only for the corpus version it summarized.
      // Older cards have no _turnCount, so they are refreshed once safely.
      const cachedTurnCount = Number(cachedCard._turnCount || 0);
      if (cachedTurnCount >= incomingTurnCount) return cachedCard;
    }

    // Build combined prompt (topic card + facts); orphan-surrogate cleanup
    // lives in the module-level stripSurrogates owner ([FIX 2026-09-24]).
    const prompt = stripSurrogates(buildCombinedPrompt(turns));

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120000); // [2026-11-12 Boss directive] 120s — summarisation is background work; losing the card is worse than waiting
      // [FIX 2026-10-17 DEEP-037] when fetch threw (DNS/socket error) the timer
      // was never cleared (clearTimeout only ran on the success path) and kept
      // the event loop alive for up to 30s after every failed summarization.
      if (timeout && typeof timeout.unref === "function") timeout.unref();

      const response = await fetch(`${this._baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this._apiKey}`,
        },
        body: JSON.stringify({
          // [P0 2026-10-09] zai-coding clamp: boot passes the saved chat model
          // (glm-5.3 flagship) raw; on the coding endpoint that is a fake 429
          // "1113". Flash family is plan-covered. Standard endpoint unaffected.
          model:
            (this._baseUrl || "").includes("/coding/") && /^glm-/.test(this._model) && !/flash/.test(this._model)
              ? "glm-5.3-flash"
              : this._model,
          messages: [
            {
              role: "system",
              content:
                "You are a conversation analysis assistant. Extract ALL information exhaustively. Respond in JSON only.",
            },
            { role: "user", content: prompt },
          ],
          temperature: 0.1,
          max_tokens: 4000,
          response_format: { type: "json_object" },
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        this._log.warn(`Summarizer API error ${response.status}: ${errText.substring(0, 100)}`);

        if (
          _isHealable(response.status, errText) &&
          this._authHealBudget > 0 &&
          typeof this._onAuthError === "function"
        ) {
          this._authHealBudget -= 1;
          this._authRetriedOnce = this._authHealBudget <= 0; // keep legacy flag meaningful
          let healed = false;
          try {
            healed = this._onAuthError() === true;
          } catch (handlerErr) {
            this._log.warn("Auth-error handler threw: " + handlerErr.message);
          }
          if (healed) {
            this._log.info("Provider re-resolved after " + response.status + " — retrying summarization once");
            return this.summarize(sessionId, turns);
          }
        }
        return null;
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content || "";

      // [2026-11-03] this key WORKS — refill heal budget so future deaths
      // (even much later in the session) still get their rotation chances.
      if (this._authHealBudget !== this._AUTH_HEAL_BUDGET_MAX) {
        this._authHealBudget = this._AUTH_HEAL_BUDGET_MAX;
        this._authRetriedOnce = false;
        this._log.info("Summarizer key healthy — heal budget refilled");
      }

      let card = null;
      try {
        card = this._extractJson(content);
      } catch (parseErr) {
        const _sample = String(content || "")
          .substring(0, 300)
          .replace(/\s+/g, " ");
        // [w1221 2026-12-18] finish_reason tells us WHY the JSON is missing:
        // "stop"+"" = provider returned no content (empty completion — most
        // of the fleet's failures); "length" = truncated at max_tokens.
        const _finish = (data.choices && data.choices[0] && data.choices[0].finish_reason) || "";
        this._log.warn(
          "Failed to parse topic card JSON for " + sessionId + " | finish=" + _finish + " | sample: " + _sample,
        );
        if (_attempt < 1) {
          this._log.info("Retrying summarization once for " + sessionId + " (empty/invalid JSON)");
          return this.summarize(sessionId, turns, _attempt + 1);
        }
        return null;
      }
      if (!card || typeof card !== "object") {
        this._log.warn("Parsed topic card is not an object for " + sessionId);
        if (_attempt < 1) return this.summarize(sessionId, turns, _attempt + 1);
        return null;
      }

      // Ensure required fields
      card.topic = card.topic || "Unknown topic";
      card.entities = card.entities || [];
      card.dates = card.dates || [];
      card.summary = card.summary || "";
      card.relatedTopics = card.relatedTopics || [];
      card.facts = card.facts || [];
      // Persist the source version so later turns trigger an incremental refresh.
      card._turnCount = incomingTurnCount;

      // Cache to memory + disk
      this._cache.set(sessionId, card);
      await this._saveToDisk(sessionId, card);

      // Save facts separately for FactIndex
      if (card.facts && card.facts.length > 0) {
        await this._saveFacts(sessionId, card.facts);
      }

      this._log.info(
        `[${sessionId}] Topic: "${card.topic}" | ${card.entities.length} entities | ${card.facts.length} facts extracted`,
      );
      try {
        require("../memory/internal-provider-router").reportExtractionSuccess();
      } catch (e) {
        // Telemetry only — the card is already saved, so failure is non-fatal.
        // But a permanently dead router must not be invisible (silent-catch
        // audit 2026-11-09): warn instead of swallow.
        this._log.warn("reportExtractionSuccess telemetry failed (non-fatal): " + e.message);
      }
      return card;
    } catch (err) {
      this._log.warn(`Summarizer error for ${sessionId}: ${err.message}`);
      return null;
    }
  }

  /**
   * Single owner for "parse this candidate, discard it if it is not a JSON
   * object". The parse ladder used to carry three hand-copied try/catch blocks
   * (direct parse, truncation repair, variant sweep), each swallowing its own
   * failure silently with no trail; one owner now records it for ONE bounded log.
   */
  _tryParseJson(candidate, rejects) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === "object") return obj;
      rejects.push("not an object");
    } catch (err) {
      rejects.push(String(err.message).substring(0, 60));
    }
    return null;
  }

  /**
   * Single owner for "where does the outermost {...} end" — string-aware
   * balanced-brace scan. Returns the closing index, or -1 when the input is
   * truncated / unterminated.
   */
  _braceEnd(text, start) {
    let depth = 0,
      inStr = false,
      esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === "\\") {
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        continue;
      }
      if (inStr) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  /**
   * Single owner for truncated-output repair (FIX 2026-09-22): drop 1 char at
   * a time from the tail, close open brackets, try parse. Bulletproof for any
   * truncation shape (mid-string, mid-key, mid-value). Returns the first
   * self-closing variant that parses, or null.
   */
  _repairTruncated(candidate, start, rejects) {
    let work = candidate;
    const maxTrim = Math.min(400, work.length - start - 2);
    for (let t = 0; t <= maxTrim; t++) {
      const base = work.replace(/,\s*$/, "").replace(/:\s*$/, "");
      const opens = { "{": 0, "[": 0 };
      let s = false,
        e2 = false;
      for (const ch of base) {
        if (e2) {
          e2 = false;
          continue;
        }
        if (ch === "\\") {
          e2 = true;
          continue;
        }
        if (ch === '"') {
          s = !s;
          continue;
        }
        if (!s) {
          if (ch === "{") opens["{"]++;
          else if (ch === "[") opens["["]++;
          else if (ch === "}") opens["{"]--;
          else if (ch === "]") opens["["]--;
        }
      }
      if (!s) {
        const closed = base + "]".repeat(Math.max(0, opens["["])) + "}".repeat(Math.max(0, opens["{"]));
        if (this._tryParseJson(closed, rejects)) return closed;
      }
      work = work.slice(0, -1);
    }
    return null;
  }

  /**
   * Single owner for normalisation variants: each fix named ONCE, then
   * composed in order. Returns the first variant that parses, or null.
   */
  _tryVariants(attempts, rejects) {
    const commas = (s) => s.replace(/,\s*([}\]])/g, "$1");
    const quotes = (s) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    const ctrl = (s) =>
      s.replace(
        /[\u0000-\u001F]/g,
        (c) => ({ "\t": "\\t", "\n": "\\n", "\r": "\\r" })[c] || "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
      );
    for (const base of attempts) {
      for (const v of [base, commas(base), quotes(base), commas(quotes(base)), ctrl(base)]) {
        const obj = this._tryParseJson(v, rejects);
        if (obj) return obj;
      }
    }
    return null;
  }

  /**
   * Robust JSON extraction from LLM output.
   * Handles: markdown code fences, prose wrappers, trailing commas, smart quotes,
   * control chars in strings, truncated output (best-effort bracket closing).
   * Ladder (each step a single-owner helper): 1 fences / 2 direct parse /
   * 3 brace span / 4 truncation repair / 5 normalisation variants.
   * @param {string} content - raw LLM response content
   * @returns {object} parsed JSON object
   * @throws when every strategy fails
   */
  _extractJson(content) {
    if (!content) throw new Error("empty content");
    let text = String(content).trim();
    // 1. Strip markdown code fences
    text = text
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```\s*$/, "")
      .trim();
    const rejects = []; // per-call failure reasons, logged once at the end
    // 2. Direct parse
    const direct = this._tryParseJson(text, rejects);
    if (direct) return direct;
    // 3. Balanced-brace extraction (outermost {...}, string-aware)
    const start = text.indexOf("{");
    if (start === -1) throw new Error("no JSON object found");
    const end = this._braceEnd(text, start);
    const candidate = end !== -1 ? text.substring(start, end + 1) : text.substring(start);
    // 4. Truncated output -> brute-force trim-from-tail repair
    const attempts = [candidate];
    if (end === -1) {
      const closed = this._repairTruncated(candidate, start, rejects);
      if (closed) attempts.push(closed);
    }
    // 5. Normalisation variants sweep
    const obj = this._tryVariants(attempts, rejects);
    if (obj) return obj;
    // Bounded trail: ONE line per failed extraction, never one per candidate.
    if (rejects.length) this._log.debug(`JSON extract: ${rejects.length} candidate(s) rejected (${rejects[0]})`);
    throw new Error("all parse strategies failed");
  }

  /**
   * Get a cached topic card (no API call)
   */
  async getTopicCard(sessionId) {
    await this.loadCache();
    return this._cache.get(sessionId) || null;
  }

  /**
   * Get facts for a session (from cache or disk)
   */
  // [AE expandQuery] multi-query expansion for vocabulary-mismatch recall —
  // ported from LoCoMo v12 canary AE (+1 proven, 138/152): a cheap LLM call
  // converts the user's abstract phrasing into 3 concrete keyword probes
  // (diary-style entity nouns) so fact retrieval can hit what literal query
  // terms miss. Called by tools.memory_search AFTER the main query when the
  // main result looks thin. Total added latency ≈1 call; failures degrade
  // gracefully to zero probes (search behaves exactly as before).
  async expandQuery(question) {
    if (!question || question.length < 8) return [];
    // [T2-V] memo hit — same question ⇒ same deterministic probes
    // (temperature 0). Key is the exact string the LLM would see (sliced to
    // 500 below), so two questions sharing a 500-char prefix share one entry.
    const cacheKey = String(question).slice(0, 500);
    if (this._expandCache.has(cacheKey)) return this._expandCache.get(cacheKey);
    try {
      // orphan-surrogate cleanup lives in the module-level stripSurrogates owner
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60000); // [2026-11-12 Boss directive] fast-path cards
      if (timeout && typeof timeout.unref === "function") timeout.unref();
      const response = await fetch(`${this._baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this._apiKey}`,
        },
        body: JSON.stringify({
          model:
            (this._baseUrl || "").includes("/coding/") && /^glm-/.test(this._model) && !/flash/.test(this._model)
              ? "glm-5.3-flash"
              : this._model,
          messages: [
            {
              role: "system",
              content:
                "Convert the question into 3 short keyword search queries (4-8 words each) for a personal-memory database. " +
                "Use CONCRETE entity nouns likely to appear in diary-style notes (concert, band, artist, festival, pottery, camping, adoption) " +
                "instead of abstract phrasing from the question. Output ONLY the 3 queries, one per line, no numbering, no quotes.",
            },
            { role: "user", content: stripSurrogates(String(question).slice(0, 500)) },
          ],
          temperature: 0,
          max_tokens: 120,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        if (_isHealable(response.status, body) && this._authHealBudget > 0 && typeof this._onAuthError === "function") {
          this._authHealBudget -= 1;
          let healed = false;
          try {
            healed = this._onAuthError() === true;
          } catch (handlerErr) {
            // [U1 parity 2026-11-09] mirror summarize() L204: handler failure must
            // answer, not vanish — otherwise a broken re-resolver silently burns
            // the heal budget with zero voice.
            this._log?.warn?.(`[AE expandQuery] Auth-error handler threw: ${handlerErr?.message || handlerErr}`);
          }
          if (healed) {
            this._log?.warn?.(`[AE expandQuery] HTTP ${response.status} — key skipped, re-resolved, retrying once`);
            return this.expandQuery(question);
          }
        }
        this._log?.warn?.(`[AE expandQuery] HTTP ${response.status} — fan-out skipped (${String(body).slice(0, 120)})`);
        return [];
      }
      const j = await response.json().catch(() => null);
      const out = (j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "";
      const probes = out
        .split("\n")
        .map((s) =>
          s
            .replace(/^[\s\d\.\-\*]+/, "")
            .replace(/["'`]/g, "")
            .trim(),
        )
        .filter((s) => s.length > 3)
        .slice(0, 3);
      // [T2-V] memo write — only a COMPLETED call caches. The failure paths
      // above ([] returns) stay uncached on purpose: a healed key or a
      // transient 5xx deserves an honest retry on the next search, and the
      // retry's own success will populate the entry. Eviction: 50 entries,
      // oldest insertion first (Map iterates in insertion order).
      this._expandCache.set(cacheKey, probes);
      if (this._expandCache.size > 50) {
        this._expandCache.delete(this._expandCache.keys().next().value);
      }
      return probes;
    } catch (e) {
      // [AE telemetry 2026-11-07] Same rule: degrade gracefully but NEVER silently.
      this._log?.warn?.(`[AE expandQuery] error — fan-out skipped (${e.message})`);
      return []; // graceful degradation — main search unaffected
    }
  }

  async getFacts(sessionId) {
    const card = this._cache.get(sessionId);
    // [DEBT 4.5 2026-11-15] This reader used to hand back the payload's facts
    // completely un-stamped — measured 0 / 1520 facts traceable (0.0%) while
    // FactIndex.load() was 100%, so formatFacts() dropped the 〔src: …〕
    // traceback and recall_original had no session to point at. Both readers
    // now ask the single owner (fact-provenance); the cached card path is
    // stamped too, since it carries the same anonymous objects.
    if (card?.facts) return stampSessionId(card.facts, resolveSessionId(card, sessionId));
    try {
      const data = JSON.parse(await fsp.readFile(path.join(this._corpusDir, `${sessionId}.facts.json`), "utf8"));
      return withProvenance(data, sessionId).facts;
    } catch (_) {
      return [];
    }
  }

  /**
   * Find related sessions based on shared entities/topics
   */
  async findRelated(sessionId, excludeIds = []) {
    await this.loadCache();
    const card = this._cache.get(sessionId);
    if (!card?.entities) return [];

    const excludeSet = new Set([...excludeIds, sessionId]);

    // Query signal = THIS session's topic + entities + summary.
    const query = [card.topic || "", ...(card.entities || []), card.summary || ""].join(" ");
    const cardEnts = (card.entities || []).map((e) => e.toLowerCase());

    // Candidates = every OTHER session; text/date feed the shared 4-stage ranker.
    const records = [];
    for (const [sid, c] of this._cache) {
      if (excludeSet.has(sid)) continue;
      records.push({
        sessionId: sid,
        text: [c.topic || "", ...(c.entities || []), c.summary || ""].join(" "),
        date: (Array.isArray(c.dates) && c.dates[0]) || _dateFromSessionId(sid),
        entities: c.entities || [],
      });
    }
    if (records.length === 0) return [];

    // Same IDF + coverage gate + recency decay + MMR as facts/KB pushes.
    const ranked = rankRecords(records, query, {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 5,
      halfLifeDays: 90, // sessions: gentle recency preference
      recencyWeight: 0.25,
      requireRare: true, // a session is related only if it shares a NON-ubiquitous entity
    });

    return ranked.map((r) => ({
      sessionId: r.record.sessionId,
      sharedEntities: (r.record.entities || []).filter((e) => cardEnts.includes(e.toLowerCase())),
      score: Math.round(r.final * 1000) / 1000,
    }));
  }

  async getAllTopicCards() {
    await this.loadCache();
    return Array.from(this._cache.entries()).map(([sid, card]) => ({
      sessionId: sid,
      ...card,
    }));
  }

  async _saveToDisk(sessionId, card) {
    try {
      const filepath = path.join(this._corpusDir, `${sessionId}.topic.json`);
      // [HARDENED 2026-09-10] atomic write — crash can no longer corrupt the card
      await WriteQueue.writeFileAtomic(filepath, JSON.stringify(card, null, 2), "utf8");
    } catch (err) {
      this._log.warn("Failed to save topic card to disk: " + err.message);
    }
  }

  async _saveFacts(sessionId, facts) {
    try {
      const filepath = path.join(this._corpusDir, `${sessionId}.facts.json`);
      // [DEBT 4.5 2026-11-15] Stamp per fact, not just at the payload root.
      // The root field was already written, but a payload that is split,
      // re-serialised or copied downstream loses it and every fact inside goes
      // anonymous again — which is exactly how 77% of facts ended up with no
      // source. Same single owner as the read side, so write and read agree.
      const stamped = stampSessionId(facts, resolveSessionId({ sessionId }, sessionId));
      // [HARDENED 2026-09-10] atomic write — facts survive a mid-write crash
      await WriteQueue.writeFileAtomic(filepath, JSON.stringify({ sessionId, facts: stamped }, null, 2), "utf8");
    } catch (err) {
      this._log.warn("Failed to save facts to disk: " + err.message);
    }
  }
}

/**
 * Extract an ISO date embedded in a session id, e.g. "desktop-2026-09-25"
 * -> "2026-09-25". Returns null if none found.
 */
function _dateFromSessionId(sid) {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(String(sid || ""));
  return m ? m[1] : null;
}

module.exports = { SessionSummarizer };
