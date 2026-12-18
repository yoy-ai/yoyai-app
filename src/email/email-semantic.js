/**
 * YOY Email Semantic Search — Wave 5
 * ─────────────────────────────────────────────────────────────────────────────
 * Semantic email search via local BGE-M3 embeddings (zero API, zero cost).
 *
 * Design:
 *   - Lazy: vectors built on first semantic query, cached by email id
 *   - Bounded: embeds only the most recent N emails (default 400)
 *   - Hybrid: keyword hits get a boost on top of cosine similarity
 *   - Fail-safe: ANY error → returns null → caller falls back to keyword scan
 *
 * Wave 5 of the email upgrade plan (Boss-approved 2026-10-12).
 */

const fs = require("fs");
const { tryParseExternalJson } = require("../runtime/safe-json");
const path = require("path");
const { BM25Index, rrfFuse } = require("./email-bm25");
const { expandQuery } = require("./email-lexicon");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

const MAX_EMBED_EMAILS = parseInt(process.env.YOY_EMAIL_MAX_EMBED || "2000", 10);
const MIN_QUERY_LEN = 2; // short queries → keyword path
const MAX_INDEX_FILES = parseInt(process.env.YOY_EMAIL_MAX_FILES || "20000", 10);
const EMBED_TEXT_BUDGET = parseInt(process.env.YOY_EMAIL_EMBED_CHARS || "1200", 10);
const EMBED_BATCH = parseInt(process.env.YOY_EMAIL_EMBED_BATCH || "8", 10);
const CACHE_VERSION = 3; // v3: fingerprint-stamped vectors (stale bodies re-embed)
// Body budget for the lexical index. 4k chars silently dropped every term past
// the first ~600 words — a real recall bug found on 2026-10-19 (an email whose
// only "complaint" mention sat deep in the thread was invisible to BM25 while
// the full-text ground truth counted it as a hit). 12k covers normal business
// threads; quoted history beyond that adds no retrieval signal.
const BM25_BODY_BUDGET = parseInt(process.env.YOY_EMAIL_BM25_CHARS || "12000", 10);
// Scoring strategies (trust scaling, recency, literal/expansion ranking) are
// pure functions in ./email-semantic-scorers — formulas byte-identical.
const {
  isCJKQuery,
  fusionWeights,
  bm25TrustWeight,
  semanticScore,
  applyRecencyTiebreak,
  inAccount,
  lexicalDead,
  seedConfident,
  rankLiteral,
  expandSeedTerms,
} = require("./email-semantic-scorers");

function toStrFor(v) {
  return Array.isArray(v) ? v.join(" ") : v || "";
}

// Single owner for "where is the body" — three call sites used to spell this
// chain out by hand and one of them drifted (see _emailToText note below).
function bodyOf(e) {
  return e.textBody || e.text || e.bodyText || e.body || e.snippet || "";
}

// Single owner for attachment filenames. Returns an array; callers join when
// they need the lexical/embed string form.
function attachmentNames(e) {
  return Array.isArray(e.attachments) ? e.attachments.map((a) => (a && a.filename) || "").filter(Boolean) : [];
}

class EmailSemantic {
  constructor(opts = {}) {
    this._intel = opts.intelligence || null; // EmailIntelligence (archive dir + account mgr)
    this._embedder = opts.embedder || null; // lazy: set later to avoid boot cost
    this._cacheDir = opts.cacheDir || null; // where vectors persist
    this._log = opts.log || console;
    this._vectors = new Map(); // emailId -> Float32Array(1024)
    this._vectorFp = new Map(); // emailId -> "mtimeMs:size" the vector was built from
    this._meta = new Map(); // emailId -> { subject, from, date, snippet, file }
    this._indexBuilt = false;
    this._building = null; // in-flight build promise
    this._embedFailCount = 0; // circuit breaker
    this._bm25 = null; // lexical index (CJK-safe, no embedder needed)
    this._lastSearchSource = null; // observability: which retriever actually served
  }

  setEmbedder(e) {
    this._embedder = e;
  }
  setCacheDir(d) {
    this._cacheDir = d;
  }

  // ── Archive loading (mirrors email-intelligence file-scan, incl. multi-account) ──
  _listArchiveFiles() {
    const dirs = [];
    const root = this._intel && this._intel._emailArchiveDir;
    if (root && fs.existsSync(root)) dirs.push({ dir: root, account: null });
    // Wave 2 per-account subdirs
    if (root && fs.existsSync(root)) {
      for (const f of fs.readdirSync(root)) {
        const p = path.join(root, f);
        try {
          if (fs.statSync(p).isDirectory()) dirs.push({ dir: p, account: f });
        } catch (e) {
          this._log.warn && this._log.warn("[EmailSemantic] cache dir scan skipped entry: " + e.message);
        }
      }
    }
    const files = [];
    for (const { dir, account } of dirs) {
      for (const f of fs
        .readdirSync(dir)
        .filter((x) => x.endsWith(".json"))
        .slice(0, MAX_INDEX_FILES)) {
        const file = path.join(dir, f);
        // One stat per file. Previously the sort comparator stat'd both sides of
        // every comparison (2N log N blocking syscalls per rebuild).
        let mtimeMs = 0;
        let size = 0;
        try {
          const st = fs.statSync(file);
          mtimeMs = st.mtimeMs;
          size = st.size;
        } catch (_) {
          /* keep it; the read will surface the real error */
        }
        files.push({ file, account, mtimeMs, fp: mtimeMs ? `${Math.round(mtimeMs)}:${size}` : "" });
      }
    }
    // newest first by mtime (already collected above)
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files;
  }

  _emailToText(e) {
    const toStr = toStrFor(e.to);
    // textBody FIRST: gmail-sync always writes a 300-char snippet, so
    // "snippet || textBody" silently dropped the full body from the index.
    const body = bodyOf(e);
    const atts = attachmentNames(e).join(" ");
    // P3: extracted attachment text (gmail-sync) is real content — rank it,
    // but cap it so a huge PDF cannot crowd the live body out of the budget.
    const attText = String(e.attachmentText || "").slice(0, 4000);
    return [e.subject, e.from, toStr, atts, attText, body].filter(Boolean).join("\n").slice(0, EMBED_TEXT_BUDGET);
  }

  _loadCache() {
    if (!this._cacheDir) return;
    try {
      const p = path.join(this._cacheDir, "email-vectors.json");
      if (!fs.existsSync(p)) return;
      const raw = JSON.parse(fs.readFileSync(p, "utf-8"));
      if (raw.v !== CACHE_VERSION) return;
      for (const [id, ent] of Object.entries(raw.entries || {})) {
        if (!ent || !Array.isArray(ent.vec)) continue;
        this._vectors.set(id, Float32Array.from(ent.vec));
        if (ent.fp) this._vectorFp.set(id, ent.fp);
      }
      this._log.info && this._log.info("[EmailSemantic] cache loaded — " + this._vectors.size + " vectors");
    } catch (e) {
      this._log.warn && this._log.warn("[EmailSemantic] vector cache load failed — reindexing: " + e.message);
    }
  }

  _saveCache() {
    if (!this._cacheDir) return;
    try {
      const entries = {};
      for (const [id, v] of this._vectors) {
        entries[id] = { fp: this._vectorFp.get(id) || "", vec: Array.from(v) };
      }
      writeFileAtomicSync(path.join(this._cacheDir, "email-vectors.json"),
        JSON.stringify({ v: CACHE_VERSION, entries }));
    } catch (e) {
      this._log.warn && this._log.warn("[EmailSemantic] vector cache save failed: " + e.message);
    }
  }

  // ── Build index (idempotent, in-flight dedup) ──
  async _ensureIndex() {
    if (this._indexBuilt) return true;
    if (this._building) return this._building;
    this._building = (async () => {
      // P1: the lexical index needs NO embedder. Building it first means email
      // search still works when the ONNX model fails to load or is disabled.
      const canEmbed = !!(this._embedder && this._embedFailCount < 3);
      try {
        await this._openEmbedder(canEmbed);
        const { files, completeScan } = this._scanPlan();
        const { seen, pending } = this._ingestFiles(files, canEmbed);
        if (pending.length && canEmbed) {
          await this._embedPending(pending);
          this._saveCache();
        }
        this._pruneStaleVectors(seen, files, completeScan);
        if (this._bm25) this._bm25.build();
        this._indexBuilt = true; // lexical index alone is enough to serve queries
        this._logIndexReady();
        return true;
      } catch (e) {
        this._embedFailCount++;
        this._log.warn &&
          this._log.warn("[EmailSemantic] index build failed (" + this._embedFailCount + "/3): " + e.message);
        return false;
      } finally {
        this._building = null;
      }
    })();
    return this._building;
  }

  /** Embedder bring-up: model then persisted vectors. No-op on the lexical-only path. */
  async _openEmbedder(canEmbed) {
    if (!canEmbed) return;
    if (typeof this._embedder.initialize === "function") {
      await this._embedder.initialize(this._cacheDir);
    }
    this._loadCache();
  }

  /** Which archive files to scan, and whether the cap truncated the scan. */
  _scanPlan() {
    const allFiles = this._listArchiveFiles();
    const files = allFiles.slice(0, MAX_EMBED_EMAILS);
    // Only trust "these are all the emails" when the cap did not truncate;
    // otherwise pruning would delete vectors for emails we simply did not scan.
    return { files, completeScan: allFiles.length <= MAX_EMBED_EMAILS };
  }

  /** Metadata + lexical + embed-queue for every scanned file. */
  _ingestFiles(files, canEmbed) {
    const seen = new Set();
    const pending = [];
    for (const entry of files) {
      try {
        this._ingestFile(entry, canEmbed, seen, pending);
      } catch (err) {
        this._log.warn && this._log.warn("[EmailSemantic] email skipped from index: " + (err && err.message));
      }
    }
    return { seen, pending };
  }

  _ingestFile({ file, account, fp }, canEmbed, seen, pending) {
    const _raw = fs.readFileSync(file, "utf-8");
    // Cached email JSON is EXTERNAL: one truncated file must not abort the whole ingest.
    const _p = tryParseExternalJson(_raw, "email-cache");
    if (!_p.ok) return;
    const e = _p.value;
    const id = (e.gmailId || e.messageId || e.id || path.basename(file)) + (account ? "@" + account : "");
    seen.add(id);
    const fullBody = bodyOf(e);
    this._recordMeta(id, e, { account, file, fullBody });
    this._recordLexical(id, e, fullBody);
    if (canEmbed) this._queueForEmbed(id, e, fp, pending);
  }

  _recordMeta(id, e, { account, file, fullBody }) {
    this._meta.set(id, {
      subject: e.subject,
      from: e.from,
      to: e.to,
      date: e.date || e.internalDate,
      snippet: fullBody.substring(0, 300),
      excerpt: fullBody.substring(0, 1500),
      account,
      file,
      attachments: attachmentNames(e),
      attachmentText: String(e.attachmentText || "").slice(0, 4000),
    });
  }

  _recordLexical(id, e, fullBody) {
    if (!this._bm25) this._bm25 = new BM25Index();
    this._bm25.add(id, {
      subject: e.subject,
      people: [e.from, toStrFor(e.to), toStrFor(e.cc)].filter(Boolean).join(" "),
      attachments: attachmentNames(e).join(" ") + " " + String(e.attachmentText || "").slice(0, BM25_BODY_BUDGET),
      body: String(fullBody).slice(0, BM25_BODY_BUDGET),
    });
  }

  /**
   * A changed source file must re-embed: otherwise a backfilled body or a
   * corrected subject keeps ranking on stale text, silently.
   */
  _queueForEmbed(id, e, fp, pending) {
    const prevFp = this._vectorFp.get(id);
    const stale = this._vectors.has(id) && fp && prevFp !== fp;
    if (this._vectors.has(id) && !stale) return;
    if (stale) this._vectors.delete(id);
    pending.push({ id, fp, text: this._emailToText(e) });
  }

  async _embedPending(pending) {
    const BATCH = EMBED_BATCH;
    for (let i = 0; i < pending.length; i += BATCH) {
      const chunk = pending.slice(i, i + BATCH);
      const vecs = await this._embedder.embedBatch(chunk.map((c) => c.text));
      chunk.forEach((c, j) => {
        if (vecs && vecs[j]) {
          this._vectors.set(c.id, Float32Array.from(vecs[j]));
          if (c.fp) this._vectorFp.set(c.id, c.fp);
        }
      });
    }
  }

  /**
   * Drop vectors for emails that no longer exist on disk (cache otherwise grows
   * without bound). Skipped when the scan was truncated by the cap.
   */
  _pruneStaleVectors(seen, files, completeScan) {
    if (!completeScan) return;
    let pruned = 0;
    for (const id of [...this._vectors.keys()]) {
      if (seen.has(id)) continue;
      if (files.length === 0) break;
      this._vectors.delete(id);
      this._vectorFp.delete(id);
      pruned++;
    }
    if (!pruned) return;
    this._saveCache();
    this._log.info && this._log.info("[EmailSemantic] pruned " + pruned + " stale vectors");
  }

  _logIndexReady() {
    this._log.info &&
      this._log.info(
        "[EmailSemantic] index ready — " +
          this._meta.size +
          " emails, " +
          this._vectors.size +
          " vectors, " +
          (this._bm25 ? this._bm25.size : 0) +
          " lexical docs",
      );
  }

  _cosine(a, b) {
    let dot = 0,
      na = 0,
      nb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  /**
   * Semantic search. Returns null on ANY failure (caller falls back to keyword).
   * @param {string} query natural language, e.g. "嗰單機場項目嘅email"
   * @param {object} opts { limit=10, account=null }
   */
  async search(query, opts = {}) {
    const limit = opts.limit || 10;
    const q = String(query || "").trim();
    // Script-aware length gate (scorers.isCJKQuery): one Han/Kana/Hangul char
    // is a complete word; blocking it silently killed real Chinese searches.
    const minLen = isCJKQuery(q) ? 1 : MIN_QUERY_LEN;
    if (q.length < minLen) return null;
    await this._ensureIndex();

    const hasLexical = !!(this._bm25 && this._bm25.size > 0);
    const hasVectors = this._vectors.size > 0;
    if (!hasLexical && !hasVectors) return null;

    try {
      const poolSize = Math.max(limit * 5, 50);
      const lists = [];
      const only = Array.isArray(opts.retrievers) ? new Set(opts.retrievers) : null;
      const want = (label) => !only || only.has(label);

      // Fusion weights: env-tunable, defaults = 2026-10-19 grid fit; bridge 1.3
      // = 2026-10-24 P5 live sweep winner (scorers.fusionWeights).
      const W = fusionWeights(opts.weights);
      const RRF_K = opts.rrfK || parseInt(process.env.YOY_EMAIL_RRF_K || "60", 10);

      // Retriever legs run in a fixed order (bm25 -> semantic -> literal ->
      // expanded -> bridge) because later legs read earlier legs' outputs:
      // literal inherits semantic rank order, expansion seeds from the
      // semantic top-3, literal/expanded gate on bm25's overlap stats.
      const bm = this._retrBm25(q, opts, W, { hasLexical, hasVectors, want, poolSize });
      this._pushLeg(lists, bm.leg);

      const sem = await this._retrSemantic(q, opts, W, { hasVectors, want, poolSize });
      const semRanked = sem.semRanked;
      this._pushLeg(lists, sem.leg);

      this._pushLeg(lists, this._retrLiteral(q, opts, W, { want, bmStats: bm.bmStats, semRanked }));
      this._pushLeg(lists, this._retrExpanded(q, opts, W, { hasLexical, want, bmStats: bm.bmStats, semRanked, poolSize }));
      const bridge = this._retrBridge(q, opts, W, { hasLexical, want, poolSize });

      if (!lists.length) return null;

      // ── Fusion: reciprocal rank fusion (no score normalisation needed) ──
      const fused = rrfFuse(lists, { k: RRF_K });

      // Recency is a tiebreaker only — multiplicative, capped at +3%
      // (scorers.applyRecencyTiebreak).
      applyRecencyTiebreak(fused, this._meta);
      fused.sort((a, b) => b.score - a.score);

      const source = lists.length > 1 ? "hybrid" : lists[0].label;
      this._lastSearchSource = source;
      return {
        success: true,
        source,
        retrieverRanks: lists.map((l) => l.label),
        lexicalTrust: bm.bmStats ? Math.round(bm.bmStats.matchedRatio * 100) / 100 : null,
        bridge: bridge.bridgeInfo,
        emails: fused.slice(0, limit).map((f) => {
          const m = this._meta.get(f.id) || {};
          return {
            id: f.id,
            subject: m.subject,
            from: m.from,
            to: m.to,
            date: m.date,
            snippet: m.snippet,
            account: m.account,
            score: Math.round(f.score * 10000) / 10000,
            ranks: f.ranks,
            file: m.file || null,
            attachments: m.attachments || [],
          };
        }),
      };
    } catch (e) {
      this._log.warn && this._log.warn("[EmailSemantic] search failed: " + e.message);
      return null;
    }
  }

  // ── Retriever 1: BM25 lexical (CJK bigrams + folded Latin words) ──
  // Earliest and most precise signal for names, invoice numbers, codes.
  // Trust gate (measured, not guessed): lexical overlap only helps when the
  // query actually shares terms with the mailbox. A Chinese query over an
  // English archive scores matchedRatio 0 → fusing it in *lowered* MRR by
  // 5.9pt in the 2026-10-19 benchmark. So weight the leg by real overlap.
  _retrBm25(q, opts, W, ctx) {
    if (!ctx.hasLexical || !ctx.want("bm25")) return { bmStats: null, leg: null };
    const bmStats = this._bm25.searchDetailed(q, { limit: ctx.poolSize });
    let bm = bmStats.ranked;
    if (opts.account) bm = bm.filter((r) => inAccount(this._meta.get(r.id), opts.account));
    if (!bm.length) return { bmStats, leg: null };
    // No semantic leg → lexical must carry the query, never gate it away
    // (scorers.bm25TrustWeight: continuous trust scaling).
    const weight = bm25TrustWeight(bmStats.matchedRatio, ctx.hasVectors, W);
    if (weight <= 0) return { bmStats, leg: null };
    return { bmStats, leg: { label: "bm25", weight, ranked: bm } };
  }

  // ── Retriever 2: semantic (BGE-M3 cosine) ──
  // Wins on paraphrase and cross-language ("發票" → "invoice").
  async _retrSemantic(q, opts, W, ctx) {
    if (!ctx.hasVectors || !this._embedder || !ctx.want("semantic")) return { semRanked: null, leg: null };
    try {
      const qvecs = await this._embedder.embedBatch([q.slice(0, 500)]);
      if (!qvecs || !qvecs[0]) return { semRanked: null, leg: null };
      const qv = Float32Array.from(qvecs[0]);
      const scored = [];
      for (const [id, vec] of this._vectors) {
        const m = this._meta.get(id);
        if (!m) continue;
        if (opts.account && m.account && m.account !== opts.account) continue;
        // Recency inside the semantic score, BEFORE rank fusion (RRF is
        // rank-based and would discard it) — scorers.semanticScore.
        const cos = this._cosine(qv, vec);
        scored.push({ id, score: semanticScore(cos, m), cos });
      }
      scored.sort((a, b) => b.score - a.score);
      if (!scored.length) return { semRanked: null, leg: null };
      return {
        semRanked: scored,
        leg: { label: "semantic", weight: W.semantic, ranked: scored.slice(0, ctx.poolSize) },
      };
    } catch (e) {
      this._log.warn && this._log.warn("[EmailSemantic] semantic leg failed: " + e.message);
      return { semRanked: null, leg: null };
    }
  }

  // ── Retriever 3: exact phrase in subject/sender/attachment ──
  // Kept from Wave 5, but now rank-fused instead of a flat score bump, so it
  // can no longer outrank a genuinely relevant hit (scorers.rankLiteral).
  // Literal is correlated with BM25 (both are token overlap); fusing both
  // double-counted the lexical signal, so literal only votes when the
  // lexical leg is dead — it is a fallback (scorers.lexicalDead).
  _retrLiteral(q, opts, W, ctx) {
    if (!ctx.want("literal") || !lexicalDead(ctx.bmStats)) return null;
    const ranked = rankLiteral(q, ctx.semRanked, ctx.bmStats, this._meta, opts.account);
    if (!ranked.length) return null;
    return { label: "literal", weight: W.literal, ranked };
  }

  // ── Retriever 4: cross-lingual expansion (pseudo-relevance feedback) ──
  // A Chinese query over an English archive shares zero tokens, so the
  // lexical leg is dead weight. Use the semantic top-3 as a translation
  // bridge: pull their distinctive Latin terms and re-run BM25 with them
  // (scorers.expandSeedTerms: Latin words + CJK bigrams, consensus >= 2
  // seeds, top-8). Only bridges when lexical overlap is genuinely absent —
  // expansion on top of matched tokens is noise (-3.2pt MRR Spanish).
  _retrExpanded(q, opts, W, ctx) {
    if (!ctx.hasLexical || !ctx.want("expanded") || !lexicalDead(ctx.bmStats)) return null;
    if (!seedConfident(ctx.semRanked) || !ctx.semRanked || !ctx.semRanked.length) return null;
    const expansion = expandSeedTerms(ctx.semRanked.slice(0, 3), q, this._meta);
    if (expansion.length < 2) return null;
    const expDiag = this._bm25.searchDetailed(expansion.join(" "), { limit: ctx.poolSize });
    let expRanked = expDiag.ranked;
    if (opts.account) expRanked = expRanked.filter((r) => inAccount(this._meta.get(r.id), opts.account));
    if (!expRanked.length) return null;
    return { label: "expanded", weight: W.expanded, ranked: expRanked };
  }

  // ── Retriever 5: lexicon bridge (cross-lingual query translation) ──
  // Retriever 4 needs the embedder to seed it, and on short CJK queries the
  // embedder is exactly what fails ("ビザ" never surfaced the English visa
  // emails, so there was nothing to expand from). The lexicon translates the
  // query terms themselves — deterministic and independent of vector quality.
  _retrBridge(q, opts, W, ctx) {
    if (!ctx.hasLexical || !ctx.want("bridge") || !(W.bridge > 0)) return { leg: null, bridgeInfo: null };
    const bridge = expandQuery(q);
    if (!bridge.terms.length) return { leg: null, bridgeInfo: null };
    let br = this._bm25.searchDetailed(bridge.terms.join(" "), { limit: ctx.poolSize }).ranked;
    if (opts.account) br = br.filter((r) => inAccount(this._meta.get(r.id), opts.account));
    if (!br.length) return { leg: null, bridgeInfo: null };
    return {
      leg: { label: "bridge", weight: W.bridge, ranked: br },
      bridgeInfo: { concepts: bridge.concepts, terms: bridge.terms.length },
    };
  }

  _pushLeg(lists, leg) {
    if (leg) lists.push(leg);
  }

  /**
   * VIP instant check — given fresh emails, return those from VIP senders.
   * Used by digest-engine's VIP watcher.
   */
  filterVip(emails, vipList) {
    if (!Array.isArray(vipList) || !vipList.length || !Array.isArray(emails)) return [];
    const vips = vipList.map((v) => String(v).toLowerCase());
    return emails.filter((e) => {
      const f = (e.from || "").toLowerCase();
      return vips.some((v) => f.includes(v));
    });
  }
}

module.exports = { EmailSemantic };
