/**
 * Procedural Memory — Playbook Engine (YOY R&D breakthrough, 2026-09-16)
 * =============================================================================
 * WHAT: Captures successful multi-tool sequences ("playbooks") at turn end and
 *       replays them as HINTS for similar future tasks — so the agent skips
 *       trial-and-error it already solved.
 *
 * WHY IT'S A BREAKTHROUGH: Every agent today remembers FACTS (what happened).
 *       None remember PROCEDURES (how it was solved). YOY has ActionLedger
 *       (structured per-call records) + DCI memory — the exact infrastructure
 *       this needs. OpenHuman's learning = preference facets only.
 *
 * DESIGN IRON RULES (non-negotiable):
 *   1. PASSIVE capture — runs after turn success, never blocks the turn.
 *   2. PRIVACY — stores tool names + arg SHAPES (key names), NEVER arg values.
 *   3. HINT-only replay — injected as advisory context, NEVER auto-executed.
 *   4. SILENT failure — playbook engine can never break a chat turn.
 *   5. Zero-cost when no tools used (natural chat = no playbooks, no disk I/O).
 * =============================================================================
 */

const fs = require("fs");
const { getPath } = require("../../../runtime/paths.js");
const path = require("path");
// [W0/W2 2026-10-22] Multilingual tokenizer + unified counters.
// Before this, matching tokenized with /[^a-z0-9\u4e00-\u9fff]+/ — kana, hangul,
// Thai, Arabic and Cyrillic were deleted outright (token set empty → 0% hit),
// and the stored-side digest split on whitespace so a Chinese digest became ONE
// token. Both sides now go through the same script-aware tokenizer.
const { tokenizeSet, jaccard, charSet } = require("./memory-tokenizer");
const { getCounters } = require("./memory-counters");
const { buildCardPayload } = require("./memory-card");

// ── Capture thresholds ──────────────────────────────────────────────────────
const MIN_TOOL_CALLS = 3;        // a "procedure" needs at least 3 steps
const MIN_SUCCESS_RATE = 0.8;    // 80% of calls must have succeeded
const MAX_PLAYBOOK_STEPS = 25;   // cap stored steps (keep playbooks tight)
const MAX_STORED_PLAYBOOKS = 40; // LRU cap on stored playbooks
const SIMILARITY_THRESHOLD = 0.55; // blended jaccard+containment for retrieval
const MAX_HINT_BYTES = 700;       // [W2] hard ceiling on injected pointer block

// Tools whose arg SHAPES are too dynamic to be useful (skip shape capture)
const SHAPELESS_TOOLS = new Set(["shell_exec", "run_tests", "check_syntax"]);

class PlaybookEngine {
  constructor({ dataDir = null } = {}) {
    this.dataDir = dataDir;
    this._dir = dataDir ? path.join(getPath("profileDir", dataDir), "memories", "dci", "playbooks") : null;
    this._cache = null; // lazy-loaded playbook index
  }

  /**
   * [W0] Shared process-wide counters, anchored on this engine's DCI dir so the
   * metrics file always lands beside the data it describes.
   */
  _counters() {
    try {
      if (!this._dir) return getCounters({});
      return getCounters({ dciDir: path.dirname(this._dir) });
    } catch (_) {
      return { inc: () => 0, get: () => 0, snapshot: () => ({}), flush: () => false };
    }
  }

  // ── Capture ───────────────────────────────────────────────────────────────

  /**
   * Called at turn end with the finalized ActionLedger + the user request.
   * Captures a playbook if the turn qualifies (passive; all failures silent).
   */
  capture({ ledger, userRequest, model = null }) {
    try {
      if (!this._dir || !ledger) return false;

      const entries = [...ledger.entries.values()];
      if (entries.length < MIN_TOOL_CALLS) return false;

      const passed = entries.filter((e) => e.status === "✅").length;
      const successRate = passed / entries.length;
      if (successRate < MIN_SUCCESS_RATE) return false;

      // Skip degenerate loops: same tool ≥8 of all calls = tunnel vision, not a procedure
      const counts = {};
      for (const e of entries) counts[e.tool] = (counts[e.tool] || 0) + 1;
      const maxSame = Math.max(...Object.values(counts));
      if (maxSame / entries.length >= 0.6 && entries.length >= 8) return false;

      const playbook = {
        id: "pb_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8),
        capturedAt: new Date().toISOString(),
        model: model || null,
        requestDigest: this._digestRequest(userRequest || ""),
        steps: entries.slice(0, MAX_PLAYBOOK_STEPS).map((e) => ({
          tool: e.tool,
          shape: SHAPELESS_TOOLS.has(e.tool) ? null : this._argShape(e.args),
        })),
        stats: { calls: entries.length, passed, failed: entries.length - passed },
      };

      return this._store(playbook);
    } catch (_) {
      return false; // IRON RULE 4: silent
    }
  }

  /** Argument SHAPE: sorted key names only. Values are NEVER stored. */
  _argShape(args) {
    try {
      if (!args || typeof args !== "object") return null;
      const keys = Object.keys(args)
        .filter((k) => typeof args[k] !== "function")
        .slice(0, 8)
        .sort();
      return keys.length ? keys : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * [W2c 2026-10-22] The digest is the ONLY copy of the user's request that
   * survives into the playbook file, and retrieval is scored against it — so it
   * must be the readable request, never a token soup.
   *
   * The old implementation was `tokenize(req, { maxTokens: 6 }).join(" ")`,
   * which on Chinese stored six bigrams (12 chars) instead of the request:
   *   "建立一個客戶的官網並部署上線"  ->  "建立 立一 一個 個客 客戶 戶的"
   * Every read path then recomputed `_digestWords` from that truncated soup, so
   * the rest of the request was permanently lost — the memory could literally
   * never match a rephrased version of the task it recorded. It also leaked
   * into the user-visible hint as a meaningless "summary".
   *
   * Write-side only. Files already on disk keep their old digest and are read
   * with the old (lossy, never-worse) behaviour — zero migration, zero rewrite
   * (R6 permanent red line #1 and #3).
   */
  _digestRequest(req) {
    try {
      const raw = String(req == null ? "" : req).replace(/\s+/g, " ").trim();
      if (!raw) return "";
      return raw.slice(0, 400);
    } catch (_) {
      return "";
    }
  }

  /**
   * [debt-w699 2026-11-16] SINGLE OWNER of playbook-directory path arithmetic.
   *
   * Before this, 7 sites each re-derived a path with `path.join(this._dir, ...)`
   * — the fs calls were safe only because every caller happened to pass a
   * clean name. Nothing enforced that. `playbook.id` is re-read from JSON on
   * disk (`_loadIndex`), so a hand-edited or corrupt file whose id contains
   * `../` would make `_store` write outside the store and make the retrieval
   * hint hand a foreign absolute path to the caller.
   *
   * One owner means the containment check exists once, not seven times or
   * zero times. Throws on escape — callers are all inside try/catch that
   * honour IRON RULE 4 (a playbook problem may never break a turn), so the
   * throw degrades to "this write/read is skipped", never to a failed turn.
   */
  _p(...parts) {
    const root = path.resolve(this._dir);
    const full = path.resolve(root, ...parts);
    if (full !== root && !full.startsWith(root + path.sep)) {
      throw new Error("playbook path escapes store dir: " + parts.join("/"));
    }
    return full;
  }

  _store(playbook) {
    try {
      fs.mkdirSync(this._dir, { recursive: true });
      const file = this._p(playbook.id + ".json");
      fs.writeFileSync(file, JSON.stringify(playbook, null, 2), "utf8");
      this._cache = null; // invalidate index
      this._counters().inc("playbook_stored");
      this._enforceCap();
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * LRU cap: keep newest MAX_STORED_PLAYBOOKS.
   * [W2 / R6 red line #2 — "先寫後刪"] Eviction ARCHIVES instead of unlinking.
   * The old code silently `unlinkSync`-ed the oldest playbooks, so procedural
   * memory vanished with no trace and no way to measure the loss. Now every
   * evicted playbook is moved to `playbooks/archive/` first; the unlink only
   * happens after the copy is confirmed on disk. If archiving fails, the file
   * is KEPT (over-cap is safe, silent data loss is not).
   */
  _enforceCap() {
    try {
      const files = fs
        .readdirSync(this._dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => ({ f, mtime: fs.statSync(this._p(f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      const evict = files.slice(MAX_STORED_PLAYBOOKS);
      if (!evict.length) return;
      const archiveDir = this._p("archive");
      for (const { f } of evict) {
        const src = this._p(f);
        try {
          fs.mkdirSync(archiveDir, { recursive: true });
          const dest = this._p("archive", f);
          fs.copyFileSync(src, dest);
          if (fs.statSync(dest).size === fs.statSync(src).size) {
            fs.unlinkSync(src);
            this._counters().inc("playbook_archived");
          }
        } catch (e) {
          // Archive best-effort → keep the playbook (never lose procedural memory)
          console.debug("[playbook] archive failed, keeping:", f, e?.message);
        }
      }
    } catch (e) {
      // Non-fatal (IRON RULE 4: never break a turn) but must stay visible.
      console.debug("[playbook] enforceCap failed:", e && e.message);
    }
  }

  // ── Retrieval ──────────────────────────────────────────────────────────────

  /**
   * Find playbooks similar to a new task (advisory only — caller decides
   * whether/how to surface the hint). Returns [] on any failure.
   */
  findSimilar(userRequest, { limit = 2 } = {}) {
    try {
      if (!this._dir) return [];
      const index = this._loadIndex();
      if (!index.length) return [];

      // Retrieval signal: word-jaccard between the new request and the stored
      // request digest — both natural language, same vocabulary. Tool n-gram
      // sigs stay on the stored side for future playbook-to-playbook dedup.
      const reqWords = this._toolNgramSignatureFromRequest(userRequest);
      // [W2b] Space-less scripts: bigram matching alone drops rephrased-but-same
      // tasks (measured 0.52 vs the 0.55 threshold on zh). Character overlap is
      // order-insensitive, so it is blended in as a SECOND, damped signal — it
      // can only lift a score, never lower one, and only fires when both sides
      // actually contain CJK/Thai characters (Latin words already tokenize).
      const reqChars = charSet(userRequest);
      const scored = index
        .map((pb) => {
          let score = this._similarity(reqWords, pb._digestWords || new Set());
          if (reqChars.size >= 4) {
            const pbChars = charSet(pb.requestDigest);
            if (pbChars.size >= 4) {
              const charScore = jaccard(reqChars, pbChars) * 0.95;
              if (charScore > score) score = charScore;
            }
          }
          return { pb, score };
        })
        .filter((x) => x.score >= SIMILARITY_THRESHOLD)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

      const c = this._counters();
      if (scored.length) c.inc("lookup_hits", scored.length);
      else c.inc("lookup_misses");
      return scored.map(({ pb, score }) => ({
        id: pb.id,
        score: Math.round(score * 100) / 100,
        requestDigest: pb.requestDigest,
        steps: pb.steps.map((s) => s.tool),
        stats: pb.stats,
        // Absolute path so a pointer-style hint is directly readable.
        file: this._p(pb.id + ".json"),
      }));
    } catch (_) {
      return [];
    }
  }

  _loadIndex() {
    if (this._cache) return this._cache;
    const out = [];
    try {
      for (const f of fs.readdirSync(this._dir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const pb = JSON.parse(fs.readFileSync(this._p(f), "utf8"));
          pb._sig = this._toolNgramSignature(pb.steps.map((s) => s.tool));
          pb._digestWords = tokenizeSet(pb.requestDigest);
          out.push(pb);
        } catch (e) {
          // A corrupt playbook file must be reported, not silently skipped.
          console.debug("[playbook] skip unreadable playbook:", f, e && e.message);
        }
      }
    } catch (e) {
      console.debug("[playbook] index dir unreadable:", this._dir, e && e.message);
    }
    this._cache = out;
    return out;
  }

  // n-gram signature over the tool sequence (order-aware, unlike a set)
  _toolNgramSignature(tools) {
    const sig = new Set();
    for (let i = 0; i < tools.length; i++) {
      sig.add("u:" + tools[i]);
      if (i + 1 < tools.length) sig.add("b:" + tools[i] + ">" + tools[i + 1]);
    }
    return sig;
  }

  // request-side signature: we can't know the tools yet, but request WORDS
  // that historically mapped to tool names give a weak prior. Primary signal
  // is the requestDigest overlap; n-gram sig is used between stored playbooks.
  _toolNgramSignatureFromRequest(req) {
    // [W2] Script-aware: Han/Kana/Hangul/Thai → bigrams, alphabetic → words.
    return tokenizeSet(req);
  }

  /**
   * Blended similarity = 0.5·Jaccard + 0.5·containment.
   *   - Jaccard alone punishes a short request against a long digest.
   *   - Containment alone (the old formula) returns 1.0 whenever the request
   *     words are a SUBSET of the digest — the false-positive source AME R4
   *     measured. The blend keeps subset matches useful without letting a
   *     3-word request match everything.
   */
  _similarity(a, b) {
    if (!a || !b || !a.size || !b.size) return 0;
    let inter = 0;
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    for (const x of small) if (large.has(x)) inter++;
    const containment = inter / small.size;
    const jac = jaccard(a, b);
    return 0.5 * jac + 0.5 * containment;
  }

  // ── Hint formatting (for prompt injection) ────────────────────────────────

  /**
   * Build the advisory hint block for a new task. Returns "" when no match —
   * callers must treat empty string as "inject nothing" (zero token cost).
   */
  buildHint(userRequest) {
    try {
      const matches = this.findSimilar(userRequest);
      if (!matches.length) return "";
      // [W2 / option C — hybrid POINTER hint] DCI principle: the prompt carries
      // a ROAD SIGN, not the whole map. Old format inlined every step of every
      // match (~2.4 KB/turn, avg 14.8 steps). New format = one-line summary +
      // an absolute path the agent can open with read_file when it decides the
      // playbook is relevant. Strictly smaller than before for every match.
      const baseDir = this._dir;
      const lines = matches.map((m) => {
        const head = m.steps.slice(0, 3).join(" → ");
        const more = m.steps.length > 3 ? ` → …(${m.steps.length})` : "";
        const summary = String(m.requestDigest || "similar task").slice(0, 72);
        const name = m.file ? path.basename(m.file) : "";
        const st = m.stats || {};
        const okPart = Number.isFinite(st.passed) && Number.isFinite(st.calls)
          ? ` [${st.passed}/${st.calls} ok]`
          : "";
        return `- (${m.score}) ${summary}${okPart} ${head}${more} :: ${name}`;
      });
      let block =
        `PLAYBOOK HINTS (advisory pointer — dir: ${baseDir}; open the referenced file for full steps, adapt don't blindly repeat):\n` +
        lines.join("\n");
      // Hard prompt budget: a pointer block may never grow unbounded. Drop
      // trailing matches until it fits (best match always survives).
      let kept = lines.length;
      while (kept > 1 && Buffer.byteLength(block, "utf8") > MAX_HINT_BYTES) {
        kept--;
        block =
          `PLAYBOOK HINTS (advisory pointer — dir: ${baseDir}; open the referenced file for full steps, adapt don't blindly repeat):\n` +
          lines.slice(0, kept).join("\n");
      }
      const c = this._counters();
      c.inc("hint_injections");
      c.inc("hint_bytes", Buffer.byteLength(block, "utf8"));
      return block;
    } catch (_) {
      return "";
    }
  }

  /**
   * m8 Phase 1 (Option B) — the SAME matches buildHint() injects, expressed as
   * renderer metadata instead of prompt text.
   *
   * Shown != injected: the prompt keeps its 700-byte pointer block, while the UI
   * gets titles + scores + paths so the user can see which memory was used and
   * flag a wrong one. Metadata only — a card never carries lesson content.
   *
   * Never throws: a budget breach or a broken playbook dir returns an empty
   * payload, because a missing card must not cost a chat turn.
   *
   * @param {string} userRequest
   * @returns {{hits:Array, maxScore:number, count:number, bytes:number}}
   */
  buildHintCards(userRequest) {
    const empty = { hits: [], maxScore: 0, count: 0, bytes: 0 };
    try {
      const matches = this.findSimilar(userRequest);
      if (!matches.length) return empty;
      return buildCardPayload(matches, { kind: "playbook", baseDir: this._dir });
    } catch (_) {
      return empty;
    }
  }

  /** Wipe all playbooks (user-facing reset). */
  reset() {
    try {
      if (!this._dir) return false;
      // [W2 / R6-10] Archive before wiping: a user-facing "reset" must not be
      // the only copy of otherwise unrecoverable procedural memory.
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const archiveRoot = path.join(path.dirname(this._dir), "playbooks-reset-archive");
        fs.mkdirSync(archiveRoot, { recursive: true });
        const target = path.join(archiveRoot, stamp);
        fs.cpSync(this._dir, target, { recursive: true });
      } catch (_) {
        // If we cannot archive we do NOT proceed to delete.
        return false;
      }
      fs.rmSync(this._dir, { recursive: true, force: true });
      this._cache = null;
      return true;
    } catch (_) {
      return false;
    }
  }

  get count() {
    try {
      return this._loadIndex().length;
    } catch (_) {
      return 0;
    }
  }
}

module.exports = { PlaybookEngine, MIN_TOOL_CALLS, MIN_SUCCESS_RATE, SIMILARITY_THRESHOLD, MAX_HINT_BYTES };
