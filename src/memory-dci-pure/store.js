/**
 * DCI Store — raw corpus storage with real ripgrep search (async, streaming).
 */

const fs = require("fs");
const fsp = require("fs").promises;
const path = require("path");
const { WriteQueue } = require("./write-queue");
const { Logger } = require("./logger");
const { getPath } = require("../runtime/paths");
const { writeJsonAtomic } = require("../runtime/util/atomic-write"); // single owner: temp name + rename + self-cleanup
const { extractWords, keepWords, dropStopWords } = require("../runtime/sdk/multilingual-tokenizer.js");
const { AhoCorasick } = require("./aho-corasick"); // [T2-Q] bounded slow-lane scorer
const { RECENCY_BOOST, methods: STORE_DATE_METHODS } = require("./store-date-helpers");
const { DCIStoreSessions } = require("./store-sessions");

// [T2-Q 2026-11-15] Measured crossover where one AhoCorasick build + linear
// scan per entry beats terms.length x includes() per entry (n=50 parity,
// n=150 2.3x, n=440 6.1x on this host's frozen corpus; identical hit sets).
const AC_SLOW_LANE_MIN_TERMS = 64;

// Scan fairness cadence: count FILES ATTEMPTED — results holds one entry per SESSION.
const YIELD_EVERY_FILES = 10;

// Cross-platform ripgrep path detection.
// [2026-11-02] Three hardening fixes, each of which was a live cost:
//  1. $RG_PATH wins — the operator escape hatch the window tree already has, and the
//     only way to point at a rg that lives somewhere this list cannot guess.
//  2. More candidates: Linux/CI (/usr/local/bin, GitHub runner images) and the usual
//     Windows package managers (scoop / choco / winget links).
//  3. Resolution is re-tryable instead of a one-shot module-const: if rg is installed
//     after the app started (winget install ripgrep, brew install ripgrep) — or a
//     transient existsSync/which failure happened at import — a null is NOT cached
//     for the life of the process.
// Getting this wrong is not cosmetic: no rg means every memory_search pays the
// O(corpus) Node re-scan (2.5-3.6s measured vs 21ms) AND silently loses the
// legacy-memory directory, which only rg ever searched.
let RG_PATH = null;
let RG_RESOLVED = false;

function _rgCandidates() {
  const home = (() => {
    try {
      return require("os").homedir() || "";
    } catch (e) {
      // Home-less daemons exist (systemd units, stripped CI containers). Losing the
      // per-user candidates is survivable, but say so: a silent "" here looked exactly
      // like "rg is not installed" in the old one-shot resolver.
      console.debug("[MEM:RG] homedir unavailable, skipping per-user candidates:", e && e.message);
      return "";
    }
  })();
  const list = [
    "/opt/homebrew/bin/rg", // macOS Homebrew (Apple Silicon)
    "/usr/local/bin/rg", // macOS Homebrew (Intel) + GitHub Linux runners
    "/usr/bin/rg", // Linux system
    "/usr/bin/ripgrep", // Linux (alt name)
    "/snap/bin/rg", // Linux (snap)
  ];
  if (home) {
    list.push(`${home}/.cargo/bin/rg`, `${home}/.local/bin/rg`, `${home}/bin/rg`);
  }
  list.push(
    "C:\\Program Files\\ripgrep\\rg.exe", // Windows (common install)
    "C:\\Program Files (x86)\\ripgrep\\rg.exe", // Windows (32-bit install)
    "C:\\ProgramData\\chocolatey\\bin\\rg.exe", // choco shim
  );
  if (process.env.LOCALAPPDATA) {
    list.push(
      `${process.env.LOCALAPPDATA}\\Microsoft\\WinGet\\Links\\rg.exe`, // winget link
      `${process.env.LOCALAPPDATA}\\Programs\\ripgrep\\rg.exe`,
    );
  }
  if (process.env.USERPROFILE) {
    list.push(`${process.env.USERPROFILE}\\scoop\\shims\\rg.exe`); // scoop shim
  }
  return list;
}

/** Resolve the ripgrep binary. Caches a HIT forever, retries a MISS on the next call. */
function resolveRgBinary() {
  if (RG_RESOLVED && RG_PATH) return RG_PATH;
  const fromEnv = String(process.env.RG_PATH || "").trim();
  if (fromEnv) {
    RG_PATH = fromEnv;
    RG_RESOLVED = true;
    return RG_PATH;
  }
  try {
    const fsSync = require("fs");
    for (const p of _rgCandidates()) {
      try {
        if (fsSync.existsSync(p)) {
          RG_PATH = p;
          RG_RESOLVED = true;
          return RG_PATH;
        }
      } catch (e) {
        // existsSync swallows FS errors by design; reaching here means a hard
        // FS fault on that path — leave a trail, keep scanning.
        console.debug("[MEM:RG] existsSync threw for candidate " + p + ":", e && e.message);
      }
    }
  } catch (e) {
    console.debug("[MEM:RG] candidate scan failed:", e && e.message);
  }
  try {
    const { execSync } = require("child_process");
    const cmd = process.platform === "win32" ? "where rg" : "which rg";
    const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const found = execSync(cmd, { encoding: "utf8", shell }).trim().split(/\r?\n/)[0];
    if (found) {
      RG_PATH = found;
      RG_RESOLVED = true;
      return RG_PATH;
    }
  } catch (e) {
    // `which` exit 1 just means "not on PATH" — expected on most Windows boxes.
    // Anything else (ENOENT on the shell itself) is worth a trail.
    console.debug("[MEM:RG] which/where rg failed:", e && e.message);
  }
  // Last resort: the bare name, resolved by the OS at spawn time.
  RG_PATH = "rg";
  RG_RESOLVED = true;
  return RG_PATH;
}

// Resolve once at import so the first search does not pay for it.
try {
  resolveRgBinary();
} catch (e) {
  // resolveRgBinary() itself never throws (every path is caught inside), so
  // this is belt-and-braces for module-load integrity — leave a trail, fall
  // back to lazy resolution on first search.
  console.debug("[MEM:RG] import-time resolution failed:", e && e.message);
}

class DCIStore {
  // [AME u306] date helper methods grafted from store-date-helpers.js
  _relativeTime(...args) {
    return STORE_DATE_METHODS._relativeTime.apply(this, args);
  }
  _recencyBoost(...args) {
    return STORE_DATE_METHODS._recencyBoost.apply(this, args);
  }
  _parseDateRange(...args) {
    return STORE_DATE_METHODS._parseDateRange.apply(this, args);
  }
  _isInRange(...args) {
    return STORE_DATE_METHODS._isInRange.apply(this, args);
  }

  constructor(dataDir) {
    this._dataDir = dataDir;
    this._corpusDir = getPath("dciCorpus", dataDir);
    this._legacyDir = getPath("legacyMemory", dataDir);
    this._writeQueue = new WriteQueue();
    this._log = new Logger("DCI:Pure");
    this._sessionCounter = 0;
    this._semantic = null;
  }

  async init() {
    await fsp.mkdir(this._corpusDir, { recursive: true });
    await fsp.mkdir(this._legacyDir, { recursive: true });
    const files = await fsp.readdir(this._corpusDir).catch(() => []);
    this._sessionCounter = files.filter((f) => f.endsWith(".jsonl") || f.endsWith(".json")).length;
    this._log.info(`Store initialized — ${this._sessionCounter} conversation files in corpus`);
  }

  setLegacyDir(legacyPath) {
    if (legacyPath) {
      this._legacyDir = legacyPath;
      this._log.info("Legacy memory dir set: " + legacyPath);
    }
  }

  setSemantic(semantic) {
    this._semantic = semantic;
    this._log.info("Semantic index connected to store");
  }

  // ==================== CORE STORAGE ====================

  async saveConversation(first, userMessage, aiMessage) {
    let params;
    if (typeof first === "object" && first !== null) {
      params = first;
    } else {
      params = { sessionId: first, userMessage, aiMessage };
    }
    const sid = params.sessionId || "session_" + Date.now();
    const dt = params.date || new Date().toISOString().split("T")[0];
    const ts = new Date().toISOString();
    const entry = {
      dateText: "[Date: " + dt + "]",
      date: dt,
      timestamp: ts,
      user: params.userMessage || "",
      assistant: params.aiMessage || params.assistantMessage || "",
    };
    const filename = sid + ".jsonl";
    const filepath = path.join(this._corpusDir, filename);
    // Assign the index inside the serialized write operation. Computing it
    // before enqueue allowed concurrent saves to observe the same file length
    // and emit duplicate turnIndex values into the semantic index.
    let turnIndex = 0;
    await this._writeQueue.enqueue(async () => {
      // The .catch(() => "") on readFile already absorbs ENOENT (a fresh
      // session file legitimately doesn't exist yet) and split/filter cannot
      // throw, so the previous outer try/catch here was unreachable dead
      // weight — removed rather than voiced (silent-catch sweep 2026-11-09).
      const buf = await fsp.readFile(filepath, "utf8").catch(() => "");
      turnIndex = buf.split("\n").filter(Boolean).length;
      await fsp.appendFile(filepath, JSON.stringify(entry) + "\n", "utf8");
    });

    // Hybrid DCI: queue embedding (buffered, non-blocking, bullet-proof)
    // semantic.js handles: buffer queue → single-worker → circuit breaker
    // _writeReady(), NOT isReady(): local-embedder spins its child down after
    // IDLE_SPIN_DOWN_MS and isReady() goes false while everything is FINE —
    // embed() lazily restarts the child on demand. Gating the WRITE path on
    // isReady() meant every turn saved while the machine sat idle was never
    // queued, so dci_conversations stalled forever (measured 2026-11-03:
    // Brian 6 rows / Grace 0 rows, both with a healthy embedder and 545 / 996
    // lesson rows). Same bug class as the rebuild() gate, one layer up.
    // Fall back to isReady() only if _writeReady() is absent (older builds).
    // Null-guard FIRST: _semantic is null until setSemantic() is called, and
    // dereferencing it here shortened the whole save path to a TypeError.
    const _canQueue =
      this._semantic &&
      (typeof this._semantic._writeReady === "function" ? this._semantic._writeReady() : this._semantic.isReady());
    if (_canQueue) {
      try {
        this._semantic.embedAndStore(sid, dt, turnIndex, entry.user, entry.assistant);
      } catch (e) {
        // Bounded log (silent-catch sweep 2026-11-09): a dead embed queue was invisible.
        console.warn("[DCI] embedAndStore failed: " + (e && e.message));
      }
    }

    return { saved: true, sessionId: sid, turnIndex, turnCount: turnIndex + 1 };
  }

  // ==================== DIGEST SUPPORT (Wave B) ====================

  /**
   * Read all turns of a session from its JSONL corpus file.
   * Used by DigestEngine for progressive digestion.
   * @returns {Promise<Array<{user, assistant, date}>>}
   */
  async getSessionTurns(sessionId) {
    const filepath = path.join(this._corpusDir, sessionId + ".jsonl");
    let content;
    try {
      content = await fsp.readFile(filepath, "utf8");
    } catch (_) {
      return []; // no corpus file — empty session
    }
    const turns = [];
    for (const line of content.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        const entry = JSON.parse(t);
        turns.push({
          user: entry.user || "",
          assistant: entry.assistant || "",
          date: entry.date || null,
        });
      } catch (e) {
        // skip corrupted line — JSONL is line-independent. Trail only: one
        // bad line in a healthy corpus is routine (torn writes), a corpus of
        // only-bad lines smells like disk corruption and deserves a look.
        this._log.debug(`getSessionTurns: skipped corrupted line: ${(e && e.message) || e}`);
      }
    }
    return turns;
  }

  /**
   * Write a completed digest (array of {batch, summary}) for a session.
   * Stored in digests/ dir as one JSON per session — idempotent overwrite.
   */
  async writeDigest(sessionId, digest) {
    const digestDir = getPath("dciDigests", this._dataDir);
    await fsp.mkdir(digestDir, { recursive: true });
    const payload = {
      sessionId,
      digestedAt: new Date().toISOString(),
      batches: digest.length,
      digest,
    };
    const filepath = path.join(digestDir, sessionId + ".json");
    await writeJsonAtomic(filepath, payload);
    return { written: true, sessionId, batches: digest.length };
  }

  /**
   * Read a previously written digest for a session (F6: digest-first injection).
   * @returns {Promise<{sessionId, digestedAt, batches, digest}|null>}
   */
  async getDigest(sessionId) {
    const filepath = path.join(getPath("dciDigests", this._dataDir), sessionId + ".json");
    try {
      const raw = await fsp.readFile(filepath, "utf8");
      const parsed = JSON.parse(raw);
      return parsed && Array.isArray(parsed.digest) ? parsed : null;
    } catch (_) {
      return null; // no digest yet — caller falls back to map pointer
    }
  }

  // ==================== SEARCH (ASYNC — CRITICAL FIX) ====================

  // Helper: run a child process and hand back its stdout ONE LINE AT A TIME.
  // argv array, no shell.
  // [FIX 2026-10-17 DEEP-036] grep() used to build a shell STRING with POSIX
  // quoting ('-e term') and a hardcoded "2>/dev/null". On Windows cmd.exe treats
  // that as a redirect to \dev\null -> execError -> rg NEVER ran and every
  // search silently fell back to the slow Node scan. argv removes the shell.
  //
  // [FIX 2026-10-31 P3-130] The old version buffered ALL of rg's stdout through
  // execFile({maxBuffer: 4MB}) and resolved "" whenever execFile reported any
  // error — but 4MB is not enough for this workload, so that error was the
  // NORMAL case, not the rare one. Measured on Eric's real corpus (582 files,
  // 9.7MB) with a realistic 446-term query: ripgrep's full --json output is
  // 67.4MB (4 684 match records) and takes 194ms. So every search overflowed,
  // dropped all of it, and re-ran the O(corpus) Node scan: 30/30 logged
  // memory_search calls cost 2.5-3.6s. Keeping just the first 4MB is not a fix
  // either — it silently biased results toward the alphabetically-first (oldest)
  // sessions, because the cut lands mid-directory.
  //
  // Streaming removes the class of bug instead of choosing a bigger number:
  // memory is bounded by the longest single LINE (~14KB), not by match volume,
  // so a query that matches 67MB or 400MB costs the same. Every record is
  // parsed (no truncation, no bias) and a partial run still keeps every line it
  // delivered — including when rg exits 2 or hits the timeout.
  //
  // kind: ok | no-match | timeout | spawn-error | rg-error | unavailable
  _spawnRg(file, args, timeoutMs, onLine) {
    const { spawn } = require("child_process");
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(file, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      } catch (e) {
        const detail = e?.message ? e.message : String(e);
        this._log.warn(`[MEM:RG] could not spawn ${file}: ${detail}`);
        return resolve({ kind: "spawn-error", detail, lines: 0 });
      }

      let settled = false;
      let tail = "";
      let lines = 0;
      let timedOut = false;
      const settle = (kind, detail) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ kind, detail, lines });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL"); // no-op (false) if it already exited
      }, timeoutMs);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        tail += chunk;
        let nl = tail.indexOf("\n");
        while (nl >= 0) {
          const line = tail.slice(0, nl);
          tail = tail.slice(nl + 1);
          if (line.trim()) {
            lines += 1;
            onLine(line);
          }
          nl = tail.indexOf("\n");
        }
      });

      child.on("error", (e) => settle("spawn-error", e?.code ? e.code : String(e)));
      child.on("close", (code, signal) => {
        if (tail.trim()) {
          lines += 1;
          onLine(tail); // last record without a trailing newline
          tail = "";
        }
        if (timedOut) return settle("timeout", `killed after ${timeoutMs}ms`);
        if (signal) return settle("rg-error", `signal ${signal}`);
        if (code === 0) return settle(lines > 0 ? "ok" : "no-match");
        // rg(1): exit 1 = "no match found" (authoritative), 2 = real error.
        if (code === 1) return settle("no-match");
        settle("rg-error", `exit ${code}`);
      });
    });
  }

  // [P3-132 2026-10-31] IDF from a document-frequency table. Same formula the
  // corpus scan used (`log(totalDocs / docFreq)`, 0 when the term is nowhere),
  // but the caller now supplies the counts instead of paying a full corpus read.
  _idfFromDf(df, totalDocs) {
    const idf = {};
    const total = totalDocs > 0 ? totalDocs : 1;
    for (const [term, files] of df) {
      const n = files instanceof Set ? files.size : Number(files) || 0;
      idf[term] = n > 0 ? Math.log(total / n) : 0;
    }
    return idf;
  }

  // Calculate IDF weights for terms — rare terms get higher weight.
  // [P3-127 2026-10-31] Was O(terms x files) SYNCHRONOUS re-reads: an agent that passes
  // a whole 2.2KB scheduled-task prompt as the query yields 477 terms, and Eric did
  // 477 x 641 = 305,757 readFileSync() calls per search = 25.4s of frozen event loop
  // (measured on mini2 against the live corpus). One pass over the corpus, one
  // lowercase per file, same IDF formula, same values.
  _calcIDF(terms) {
    const idf = {};
    if (!Array.isArray(terms) || terms.length === 0) return idf;
    try {
      const files = fs.readdirSync(this._corpusDir).filter((f) => f.endsWith(".jsonl") || f.endsWith(".json"));
      const totalDocs = files.length || 1;

      // dedupe: duplicate terms share one doc-frequency count (same value as before)
      const docsWithTerm = new Map();
      for (const term of terms) docsWithTerm.set(term, 0);

      // Named for the audit's counter-capture rule (skip…): increment-onto-a-
      // problem-counter that the function surfaces = handling, not silence.
      let skippedFiles = 0;
      for (const file of files) {
        let content;
        try {
          content = fs.readFileSync(path.join(this._corpusDir, file), "utf8").toLowerCase();
        } catch {
          // W57-class: a skipped file silently shrinks the corpus the IDF
          // weights are computed over (every score becomes relative to a
          // corpus the caller doesn't know is smaller). Keep the skip — a
          // torn file must not kill the whole search — but count it and
          // surface it once, so "weights are approximate" is observable.
          skippedFiles += 1;
          continue;
        }
        for (const term of docsWithTerm.keys()) {
          if (content.includes(term)) docsWithTerm.set(term, docsWithTerm.get(term) + 1);
        }
      }
      if (skippedFiles > 0) {
        console.warn(
          `[DCI] _calcIDF: skipped ${skippedFiles} unreadable file(s); ` +
            `IDF weights computed over ${files.length - skippedFiles}/${files.length} corpus files`,
        );
      }

      for (const [term, n] of docsWithTerm) {
        // IDF = log(totalDocs / docsWithTerm). Higher = rarer = more important
        idf[term] = n > 0 ? Math.log(totalDocs / n) : 0;
      }
    } catch (e) {
      // IDF is an optimisation, not a contract: on failure scoring degrades to
      // plain term counts (weight 1). The skip-count log above covers unreadable
      // files; this covers anything else (e.g. stat/readdir races) in one line.
      this._log.debug(`_calcIDF failed — falling back to unweighted scoring: ${(e && e.message) || e}`);
    }
    return idf;
  }

  // Single owner for dateRange -> {after, before}. Both search paths
  // (_nodeSearchAsync, grep) had this three-line block inline; a third path
  // added later would have been a third copy of the same window logic.
  _resolveDateWindow(dateRange) {
    if (!dateRange) return { after: null, before: null };
    const range = this._parseDateRange(dateRange);
    return { after: range.after, before: range.before };
  }

  // Single owner for "which corpus files do we scan": readdir + extension
  // filter + the unreadable-dir warn. Returning [] here is indistinguishable
  // from "no matches", so a missing/unreadable corpus dir must warn.
  async _readCorpusFileNames() {
    try {
      const names = await fsp.readdir(this._corpusDir);
      return names.filter((f) => f.endsWith(".jsonl") || f.endsWith(".json"));
    } catch (e) {
      this._log.warn(`_nodeSearchAsync: corpus dir unreadable — search returns empty: ${(e && e.message) || e}`);
      return [];
    }
  }

  // Single owner for corpus file -> parsed entries. .jsonl = NDJSON (many
  // objects, one per line), .json = single object (legacy format). A torn line
  // must not zero out the file's other turns, and an unreadable .json is a
  // debug trail rather than a thrown abort.
  _parseCorpusEntries(file, content) {
    const entries = [];
    if (file.endsWith(".jsonl")) {
      for (const line of content.split("\n").filter((l) => l.trim())) {
        try {
          entries.push(JSON.parse(line.trim()));
        } catch (e) {
          this._log.debug(`_nodeSearchAsync: skipped corrupted line in ${file}: ${(e && e.message) || e}`);
        }
      }
      return entries;
    }
    try {
      entries.push(JSON.parse(content));
    } catch (e) {
      this._log.debug(`_nodeSearchAsync: unreadable .json corpus file ${file}: ${(e && e.message) || e}`);
    }
    return entries;
  }

  // Single owner for the term/index score of one entry (IDF-weighted).
  _scoreEntry(entry, terms, idf) {
    const fullText = ((entry.user || "") + " " + (entry.assistant || "")).toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (fullText.includes(term)) score += 1 + (idf[term] || 0); // IDF-weighted scoring
    }
    return score;
  }

  // Single owner for "fold this entry into the session's hit": recency boost
  // applied once, then either insert a new hit or upgrade the existing one
  // when the new turn scores higher. The five fields that move together stay
  // together instead of being re-derived at two call-shaped sites.
  _mergeHit(results, sessionId, entry, score) {
    const boosted = score + this._recencyBoost(entry.date);
    const existing = results.find((r) => r.session_id === sessionId);
    if (!existing) {
      results.push({
        session_id: sessionId,
        date: entry.date || "",
        relativeTime: this._relativeTime(entry.date),
        dateText: entry.dateText || "",
        user: entry.user || "",
        assistant: entry.assistant || "",
        score: boosted,
        keywordScore: Math.floor(boosted),
        recencyBoost: +(boosted - Math.floor(boosted)).toFixed(2),
      });
      return;
    }
    if (boosted > existing.score) {
      existing.score = boosted;
      existing.keywordScore = Math.floor(boosted);
      existing.recencyBoost = +(boosted - Math.floor(boosted)).toFixed(2);
      existing.user = entry.user || existing.user;
      existing.assistant = entry.assistant || existing.assistant;
      existing.date = entry.date || existing.date;
      existing.relativeTime = this._relativeTime(entry.date);
    }
  }

  // Node fallback search. Sequencing only: window -> terms -> files -> entries
  // -> score -> merge. Each step owns its own failure mode.
  async _nodeSearchAsync(query, opts = {}) {
    const maxResults = opts.maxResults || opts.limit || 15;
    const dateRange = opts.dateRange || null;
    if (!query?.trim()) return [];

    const { after: rangeAfter, before: rangeBefore } = this._resolveDateWindow(dateRange);

    const terms = keepWords(extractWords(query.toLowerCase()), 2);
    const idf = this._calcIDF(terms);
    if (terms.length === 0) return [];

    const files = await this._readCorpusFileNames();
    const results = [];
    let filesScanned = 0;

    for (const file of files) {
      filesScanned += 1;
      try {
        const content = await fsp.readFile(path.join(this._corpusDir, file), "utf8");
        const sessionId = file.replace(/\.(jsonl|json)$/, "");
        for (const entry of this._parseCorpusEntries(file, content)) {
          if (dateRange && !this._isInRange(entry.date, rangeAfter, rangeBefore)) continue;
          const score = this._scoreEntry(entry, terms, idf);
          if (score > 0) this._mergeHit(results, sessionId, entry, score);
        }
      } catch (e) {
        // one unreadable/perm-denied file must not abort the whole corpus scan
        this._log.debug(`_nodeSearchAsync: skipped corpus file ${file}: ${(e && e.message) || e}`);
      }

      // Counted on attempts, so files that failed to read still yield.
      if (filesScanned % YIELD_EVERY_FILES === 0) {
        await new Promise((r) => setImmediate(r));
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, maxResults);
  }

  // Thin orchestrator — sequencing only: window -> terms -> doc-counts -> rg
  // stream (via _rgConsume) -> whole-file parse -> score -> finish. Each step
  // owns its own failure mode (split per debt row src::complexity store.js).
  async grep(query, opts = {}) {
    const maxResults = opts.maxResults || opts.limit || 15;
    const dateRange = opts.dateRange || null;
    if (!query?.trim()) return [];

    const { after: rangeAfter, before: rangeBefore } = this._resolveDateWindow(dateRange);

    const rawTerms = keepWords(extractWords(query.toLowerCase()), 2);
    if (rawTerms.length === 0) return [];
    // [perf 2026-12-21] Function words match nearly every line (df ~= N so IDF ~= 0:
    // +1 score of noise) while inflating the rg stream Node must parse — the stream
    // that, under event-loop contention, blows the 10s rg deadline and falls back to
    // the O(corpus) Node scan (live MEM:SLOW grep_at=14997ms). Measured on the
    // GraceRoy corpus: 66.1 MB/41,664 lines -> 37.7 MB/14,419 lines, rg 512->155ms.
    // Fallback: a query made only of stop words must still search for something.
    const filteredTerms = dropStopWords(rawTerms);
    const terms = filteredTerms.length > 0 ? filteredTerms : rawTerms;

    // [T2-Q 2026-11-15] Prompt-sized queries made the scoring fallback pay
    // terms.length x fullText.length per matched entry (440-term query:
    // 1202.7ms flat includes vs 198.0ms automaton walk over the same 3350
    // entries with IDENTICAL hit sets — t2q bench). Above the crossover one
    // AhoCorasick build plus one linear scan per entry wins; scan hits are
    // bit-identical to includes() membership, so hits stay identical and the
    // C6 brute-force pin still passes through the unchanged null branch.
    const grepAc = terms.length >= AC_SLOW_LANE_MIN_TERMS ? new AhoCorasick(terms) : null;

    // [P3-132 2026-10-31] The IDF table is now read off ripgrep's OWN stream
    // instead of a second pass over the corpus — the COST/CORRECTNESS
    // rationale lives on _rgDocCounts, which owns the decision.
    // Scoring is unchanged (Σ 1+IDF over matched terms + recency), so the only
    // values that move are the ones that were wrong.
    const { searchPaths, totalDocs } = await this._rgDocCounts();

    // ripgrep ASYNC via argv array (no shell) — cross-platform safe.
    const termArgs = [];
    for (const t of terms) termArgs.push("-e", t);
    const rgArgs = ["-i", "-N", "--json", ...termArgs, "-g", "*.jsonl", "-g", "*.json", ...searchPaths];

    const env = this._rgCollector(dateRange, rangeAfter, rangeBefore, terms, grepAc);

    // this._rgBinary is the test/ops seam; it wins over the module resolver so a
    // stubbed _spawnRg is always reachable (the old gate made every B-case test
    // silently skip its stub on hosts where rg lived outside the candidate list).
    const rgBin = this._rgBinary === undefined ? resolveRgBinary() : this._rgBinary;
    const rg = rgBin
      ? await this._spawnRg(rgBin, rgArgs, 10000, (line) => this._rgConsume(line, env)) // 10s async timeout
      : { kind: "unavailable", detail: "ripgrep binary not found", lines: 0 };

    await this._rgParseWholeFiles(env);
    this._rgScorePending(env, totalDocs);
    // Semantic merge handled by bridge caller (with 15s timeout) — not here
    return await this._rgFinish(env, maxResults, rg, query, opts);
  }

  // Documents rg will actually scan: the IDF denominator has to be the corpus
  // rg searched, not one extension of it.
  // [P3-132] (a) COST: `_calcIDF(437 terms)` re-read 14 MB and ran `includes()`
  //     for every term × every file = 712ms of a 1821ms grep on Eric's live
  //     prompt-sized query (mini2, 2026-10-31). The whole search already
  //     streams the same text, and rg reports per matched line WHICH terms
  //     hit it (submatches) plus the file it hit — distinct files per term
  //     IS the document frequency. (b) CORRECTNESS: `_calcIDF` only read
  //     `*.jsonl` while rg searches `*.jsonl` + `*.json` (501 of Eric's 582
  //     corpus files are .json), so `totalDocs` was 135 instead of 663 and
  //     any term living only in a .json document got docFreq 0 → IDF 0 →
  //     weight 0. Those documents could not win a ranking at all.
  async _rgDocCounts() {
    const searchPaths = [this._corpusDir];
    let totalDocs = 0;
    const countDocs = (names) => names.filter((f) => f.endsWith(".jsonl") || f.endsWith(".json")).length;
    try {
      totalDocs += countDocs(await fsp.readdir(this._corpusDir));
    } catch (e) {
      // Corpus dir unreadable: rg will find nothing there either, but a
      // denominator of 0 silently poisons every IDF weight — trail it.
      this._log.debug(`grep: corpus readdir failed (totalDocs stays ${totalDocs}): ${(e && e.message) || e}`);
    }
    try {
      const lf = await fsp.readdir(this._legacyDir);
      if (lf.some((f) => f.endsWith(".jsonl"))) {
        searchPaths.push(this._legacyDir);
        totalDocs += countDocs(lf);
      }
    } catch (e) {
      // legacy dir is optional (setLegacyDir may never have been called) —
      // debug, not warn: absent = normal on fresh installs.
      this._log.debug(`grep: legacy dir skipped: ${(e && e.message) || e}`);
    }
    return { searchPaths, totalDocs };
  }

  // Shared mutable state for one grep run: candidate bookkeeping the stream
  // consumer, whole-file parse and scorer all operate on.
  // One result per session: the best-scoring entry seen for it (same rule the
  // Node scan uses), so this stays small whatever rg streams through.
  // [P3-132] Scoring MOVED after the stream (the IDF table does not exist yet
  // while it runs), so candidates are held as (entry, matched-terms) and
  // scored once. Two entries of one session that matched the SAME term set can
  // only be separated by recency, so the older one is dropped on arrival —
  // that keeps the buffer proportional to distinct term sets, not to records.
  _rgCollector(dateRange, rangeAfter, rangeBefore, terms, grepAc) {
    return {
      dateRange,
      rangeAfter,
      rangeBefore,
      terms,
      grepAc,
      termSet: new Set(terms),
      df: new Map(terms.map((t) => [t, new Set()])),
      pending: new Map(), // sessionId -> Map(termSetKey -> candidate)
      needsFileParse: new Set(),
      results: [],
    };
  }

  _rgTryParse(s) {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  }

  // Single owner of the hit-detection ladder: submatch fast path -> AhoCorasick
  // slow lane -> brute-force includes().
  _rgEntryHits(fullText, submatches, env) {
    // [PERF] A jsonl entry IS the matched line, so rg already told us which
    // terms hit it (submatches). Re-testing all ~440 terms with includes()
    // cost 536ms on Eric's real corpus vs 35ms this way. The includes() check
    // stays because rg matches the whole JSON line (keys like "date" count)
    // while scoring only counts user/assistant text — same numbers, not a
    // different rule. [T2-Q] The remaining fallback loop itself is bounded
    // too: >= AC_SLOW_LANE_MIN_TERMS it walks an AhoCorasick automaton
    // whose hits are membership-identical to this includes() loop.
    const fastTerms = submatches?.length > 0 ? this._distinctSubmatchTerms(submatches) : null;
    if (fastTerms?.every((t) => env.termSet.has(t))) {
      return fastTerms.filter((t) => fullText.includes(t));
    }
    if (env.grepAc) {
      // [T2-Q] bounded: one automaton walk per entry instead of
      // terms.length x includes(); same membership, same terms order.
      const hitSet = env.grepAc.scan(fullText);
      return env.terms.filter((t) => hitSet.has(t));
    }
    return env.terms.filter((t) => fullText.includes(t));
  }

  _rgCheckEntry(sessionId, entry, submatches, env) {
    if (!sessionId || !entry || typeof entry !== "object") return;
    if (env.dateRange && !this._isInRange(entry.date, env.rangeAfter, env.rangeBefore)) return;

    const fullText = ((entry.user || "") + " " + (entry.assistant || "")).toLowerCase();
    const hits = this._rgEntryHits(fullText, submatches, env);

    const rec = this._recencyBoost(entry.date);
    const key = hits.slice().sort().join("\u0000");
    let slot = env.pending.get(sessionId);
    if (!slot) {
      slot = new Map();
      env.pending.set(sessionId, slot);
    }
    const prev = slot.get(key);
    if (!prev || rec > prev.rec) slot.set(key, { entry, hits, rec });
  }

  _rgConsume(line, env) {
    const parsed = this._rgTryParse(line);
    if (!parsed || parsed.type !== "match" || !parsed.data?.lines) return;
    // [P3-132] Document frequency, read off the stream: one file per term.
    // Deliberately NOT routed through _distinctSubmatchTerms — this count must
    // stay identical in both scoring branches (the p3-130 C6 pin swaps that
    // method out to force the brute-force path).
    const filePath = parsed.data.path?.text;
    if (filePath && parsed.data.submatches) {
      const hit = new Set();
      for (const sm of parsed.data.submatches) {
        const t = String(sm?.match?.text || "").toLowerCase();
        if (t) hit.add(t);
      }
      for (const t of hit) {
        const seen = env.df.get(t);
        if (seen) seen.add(filePath);
      }
    }
    const entry = this._rgTryParse(String(parsed.data.lines.text || "").trim());
    const sessionId = this._extractSessionId(parsed);
    if (entry) return this._rgCheckEntry(sessionId, entry, parsed.data.submatches, env);
    if (filePath) env.needsFileParse.add(filePath);
  }

  // A matching LINE is not always a whole entry: 501 of Eric's 582 corpus
  // files are one pretty-printed .json document per conversation, so the match
  // is a fragment like `  "assistant": "...` and can never parse on its own.
  // Dropping those silently made the fast path blind to 86% of the corpus, so
  // remember the file and parse it whole once the stream is done (a .json file
  // holds one entry, so this costs one small read per matched file).
  async _rgParseWholeFiles(env) {
    for (const filePath of env.needsFileParse) {
      const doc = this._rgTryParse(await this._readText(filePath));
      if (doc === null) continue;
      const sessionId = this._sessionIdFromPath(filePath);
      for (const entry of Array.isArray(doc) ? doc : [doc]) this._rgCheckEntry(sessionId, entry, undefined, env);
    }
  }

  // [P3-132] Phase 2: the IDF table exists now, so score what the stream kept.
  _rgScorePending(env, totalDocs) {
    if (env.pending.size === 0) return;
    const idf = this._idfFromDf(env.df, totalDocs);
    for (const [sessionId, slot] of env.pending) {
      let best = null;
      for (const cand of slot.values()) {
        let score = cand.rec;
        for (const t of cand.hits) score += 1 + (idf[t] || 0); // IDF-weighted
        if (!best || score > best.score) best = { entry: cand.entry, score };
      }
      const entry = best.entry;
      env.results.push({
        session_id: sessionId,
        date: entry.date || "",
        relativeTime: this._relativeTime(entry.date),
        dateText: entry.dateText || "",
        user: entry.user || "",
        assistant: entry.assistant || "",
        score: best.score,
        keywordScore: Math.floor(best.score),
        recencyBoost: +(best.score - Math.floor(best.score)).toFixed(2),
      });
    }
    env.pending.clear();
  }

  async _rgFinish(env, maxResults, rg, query, opts) {
    if (env.results.length > 0) {
      if (rg.kind !== "ok" && rg.kind !== "no-match") {
        this._log.warn(
          `[MEM:RG] partial ripgrep run (${rg.kind}: ${rg.detail || "?"}) — kept ${env.results.length} results from ${rg.lines} records`,
        );
      }
      env.results.sort((a, b) => b.score - a.score);
      return env.results.slice(0, maxResults);
    }

    // Nothing matched. "ok"/"no-match" are authoritative: rg read the same files
    // a Node re-scan would read, so scanning again cannot find more — it only
    // costs O(corpus) seconds (and it silently drops legacyMemory, which only rg
    // searches).
    if (rg.kind === "ok" || rg.kind === "no-match") return [];

    this._log.warn(`[MEM:RG] ${rg.kind} (${rg.detail || "?"}) — falling back to the slow Node scan`);
    return await this._nodeSearchAsync(query, opts);
  }

  async flush(timeoutMs = 120000) {
    // Wait for the write queue to drain (promise chain already serialized).
    return await this._writeQueue.enqueue(async () => true);
  }

  async close() {
    // No persistent connection to close — writes are queued file ops.
    // Returning true keeps lifecycle callers happy.
    return true;
  }

  async getStats() {
    let files = [];
    try {
      files = await fsp.readdir(this._corpusDir);
      files = files.filter((f) => f.endsWith(".jsonl") || f.endsWith(".json"));
    } catch (e) {
      this._log.debug(`getStats: corpus dir unreadable: ${(e && e.message) || e}`);
    }

    let totalLines = 0;
    let totalSize = 0;
    for (const file of files) {
      try {
        const stat = await fsp.stat(path.join(this._corpusDir, file));
        totalSize += stat.size;
        const content = await fsp.readFile(path.join(this._corpusDir, file), "utf8");
        if (file.endsWith(".jsonl")) {
          totalLines += content.split("\n").filter((l) => l.trim()).length;
        } else {
          // .json single object = 1 turn
          totalLines += 1;
        }
      } catch (e) {
        this._log.debug(`getStats: skipped unreadable corpus file ${file}: ${(e && e.message) || e}`);
      }
    }

    return {
      sessionCount: files.length,
      totalMessages: totalLines,
      totalTurns: totalLines,
      totalSizeMB: +(totalSize / 1024 / 1024).toFixed(2),
    };
  }
}

Object.assign(DCIStore.prototype, STORE_DATE_METHODS);
// [AME b1/u312] sessions/read family re-bound from store-sessions.js (byte-verbatim carve)
// NOTE: class prototype methods are non-enumerable => Object.assign would silently copy nothing; defineProperty is required.
for (const name of Object.getOwnPropertyNames(DCIStoreSessions.prototype)) {
  if (name === "constructor") continue;
  Object.defineProperty(DCIStore.prototype, name, Object.getOwnPropertyDescriptor(DCIStoreSessions.prototype, name));
}

module.exports = { DCIStore, resolveRgBinary };
