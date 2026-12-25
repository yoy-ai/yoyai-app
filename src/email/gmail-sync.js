/**
 * YOY Email Sync — Gmail API Module
 * ─────────────────────────────────────────────────────────────────────────────
 * Downloads emails from Gmail and prepares them for Knowledge Base ingestion.
 * Two sync modes:
 *   1. Gmail API (OAuth) — fast batch downloads, native thread IDs, label filtering
 *   2. IMAP (App Password) — fallback for users without OAuth setup
 *
 * Filtering: Skips Spam, Trash, Promotions, Updates, Social, Forums.
 *   Uses Gmail's native label system — noise is filtered at source.
 *
 * Output: JSON files → fed to existing Knowledge Base ingestion pipeline
 */

const { ImapFlow } = require("imapflow");
const { simpleParser } = require("mailparser");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const logger = require("../runtime/logger.js");
const { applyGmailSyncNormalizeMethods } = require("./gmail-sync-normalize");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

// [archive budget] A backfill must never fill the user's disk: an oversized
// attachment or a runaway 1-year range used to write unbounded bytes.
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB per attachment sidecar
const MAX_RUN_BYTES = 1024 * 1024 * 1024; // 1 GiB written per sync run

// Swallowed-error owners (debt beat 2026-11-14): one owner, warn-once per site,
// 200-char bound, never throws — a hot sync loop cannot flood the log.
const _swallowedSites = new Set();
function noteSwallowed(site, e) {
  if (_swallowedSites.has(site)) return;
  _swallowedSites.add(site);
  logger.warn("[GmailSync] swallowed " + site + ": " + String((e && e.message) || e).slice(0, 200));
}
// Checkpoint + sync-state are the same read: JSON, or null on any fault.
function readJsonStateSync(file) {
  try {
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  } catch (e) {
    noteSwallowed("readJsonState:" + path.basename(String(file)), e);
    return null;
  }
}
function writeJsonStateSync(file, state) {
  if (!file) return;
  try {
    writeFileAtomicSync(file, JSON.stringify(state, null, 2));
  } catch (e) {
    noteSwallowed("writeJsonState:" + path.basename(String(file)), e);
  }
}

/**
 * W1110-A10 — settle-once IMAP disconnect.
 *
 * Every path that opens an ImapFlow client must release it, including the ones
 * that throw. Why this is a real leak and not hygiene theatre:
 *   • `logout()` only exists on the happy path historically; a `catch` that
 *     `return`s leaves the client connected. The TCP socket plus its
 *     `'timeout'`/`'error'`/`'close'` listeners survive until imapflow's
 *     socketTimeout fires (default 300000 ms — 5 min), and when the failure
 *     happened before the greeting completed there is no socket timer yet, so
 *     nothing reaps it at all.
 *   • `logout()` itself throws on an already-dead/greeting-phase socket, so the
 *     cleanup must not be able to turn a clean error report into a second throw.
 *
 * Settle-once: the marker makes a second call a no-op, which is what lets us put
 * the release in `finally` while paused paths keep their own early logout.
 */
async function _safeLogout(client) {
  if (!client || client.__yoyLogoutDone) return;
  client.__yoyLogoutDone = true;
  try {
    await client.logout();
  } catch {
    // Socket already gone / greeting never completed — hard close, no throw.
    try {
      client.close();
    } catch (e) {
      noteSwallowed("safeLogout.close", e);
    }
  }
}

// Gmail labels to skip (noise folders)
const SKIP_LABELS = ["\\Spam", "\\Trash", "\\Drafts", "[Gmail]/Spam", "[Gmail]/Trash", "[Gmail]/Drafts"];
// Gmail category labels to skip
const SKIP_CATEGORIES = ["[Gmail]/Promotions", "[Gmail]/Updates", "[Gmail]/Social", "[Gmail]/Forums"];

// [2026-12-25 ROOT FIX — Brian crash 06:36] imapflow emits 'error' on the client
// EventEmitter (e.g. `Error: Socket timeout` from a dead IMAP socket). With NO
// 'error' listener, Node turns it into an uncaughtException → the whole YOY
// process crashed ("[CRASH] Uncaught exception: Socket timeout", auto-restart
// blocked → Brian DOWN) right after a GmailSync tick. Every ImapFlow client must
// carry an error listener; the sync's own try/catch only sees awaited rejections,
// never an async socket error event.
function _makeImapClient(opts) {
  const client = new ImapFlow(opts);
  // Test doubles may be plain objects without EventEmitter methods — guard.
  if (client && typeof client.on === "function") {
    client.on("error", (e) => {
      noteSwallowed("imap.clientError", e);
    });
  }
  return client;
}

class GmailSync {
  constructor() {
    this._syncing = false;
    this._paused = false;
    this._cancelled = false;
    this._progress = null;
    this._onProgress = null;
    this._credentials = null;
    this._accessToken = null; // OAuth access token (Gmail API mode)
    this._syncStatePath = null; // Path to incremental sync state file
    this._checkpointPath = null; // Path to pause/resume checkpoint file
    this._consecutiveErrors = 0; // Rate limit tracking
    // [W1110-A13] Live batch cursor — the only source of truth for a
    // no-argument _saveCheckpoint() (pause()/crash). Previously declared
    // implicitly and never assigned, so every pause checkpoint said "batch 0".
    this._lastProcessedIndex = 0;
  }

  /** Pause active sync — saves checkpoint, can be resumed */
  pause() {
    if (!this._syncing) return false;
    this._paused = true;
    this._saveCheckpoint();
    logger.debug("[GmailSync] ⏸️  Paused — checkpoint saved");
    return true;
  }

  /** Resume paused sync — loads checkpoint, continues from last position */
  resume() {
    if (!this._paused) return false;
    this._paused = false;
    logger.debug("[GmailSync] ▶️  Resumed from checkpoint");
    return true;
  }

  /** Save checkpoint for pause/resume */
  _saveCheckpoint(state) {
    if (!this._checkpointPath) return;
    try {
      const checkpoint = {
        ...state,
        timestamp: new Date().toISOString(),
        progress: { ...this._progress },
        results: { processed: this._progress?.processed || 0, skipped: 0, errors: 0 },
        // [W1110-A13] pause() calls _saveCheckpoint() with no state, so the
        // checkpoint written on pause carried NO nextBatchIndex at all and the
        // resume path (checkpoint?.nextBatchIndex || 0) restarted at batch 0,
        // re-walking up to maxMessages ids and under-counting threads.
        nextBatchIndex: state?.nextBatchIndex ?? (this._lastProcessedIndex || 0),
        lastMessageIndex: this._lastProcessedIndex || 0,
        allMessageIds: this._checkpointMessageIds || [],
      };
      writeJsonStateSync(this._checkpointPath, checkpoint);
    } catch (e) {
      noteSwallowed("saveCheckpoint", e);
    }
  }

  /** Load checkpoint for resume */
  _loadCheckpoint() {
    return this._checkpointPath ? readJsonStateSync(this._checkpointPath) : null;
  }

  /** Clear checkpoint after successful completion */
  _clearCheckpoint() {
    if (this._checkpointPath && fs.existsSync(this._checkpointPath)) {
      try {
        fs.unlinkSync(this._checkpointPath);
      } catch (e) {
        noteSwallowed("clearCheckpoint", e);
      }
    }
  }

  /** Sleep helper — used for rate limit backoff */
  _sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  /**
   * Wait for a paused sync to resume (or be cancelled).
   *
   * [W1110 2026-11-10] Timer hygiene. The previous inline implementation in
   * syncViaAPI() created `setInterval(..., 500)` without binding the handle,
   * without unref() and without a guaranteed clearInterval(). Consequences
   * verified by reading the old code:
   *   - a paused API sync pinned the Node event loop open (no unref) so the
   *     process could never reach a natural exit while paused;
   *   - there was no single release point, so any teardown that abandoned the
   *     await left a 500 ms poll running forever.
   * This helper binds the handle once, unrefs it (a paused wait must never keep
   * the app alive on its own) and always clears it via settle-once `done()`.
   *
   * @param {number} intervalMs poll interval (default 500)
   * @returns {Promise<void>} resolves once resumed or cancelled
   */
  _waitForResume(intervalMs = 500) {
    return new Promise((resolve) => {
      let handle = null;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (handle) {
          clearInterval(handle);
          handle = null;
        }
        resolve();
      };
      // Already resumed/cancelled before the first tick — don't arm a timer.
      if (!this._paused || this._cancelled) {
        resolve();
        return;
      }
      handle = setInterval(() => {
        if (!this._paused || this._cancelled) done();
      }, intervalMs);
      if (handle && typeof handle.unref === "function") handle.unref();
    });
  }

  /** Exponential backoff on rate limits — returns true if should retry */
  async _handleRateLimit(error) {
    const is429 =
      error?.message?.includes("429") || error?.message?.includes("rate") || error?.message?.includes("quota");
    if (!is429) return false;
    this._consecutiveErrors++;
    const backoffMs = Math.min(2000 * 2 ** (this._consecutiveErrors - 1), 60_000); // 2s → 60s max
    logger.debug(`[GmailSync] ⏳ Rate limited — backing off ${backoffMs / 1000}s (attempt ${this._consecutiveErrors})`);
    await this._sleep(backoffMs);
    return true;
  }

  /**
   * Set OAuth access token for Gmail API mode
   * When set, sync() uses the REST API instead of IMAP
   */
  setAccessToken(token) {
    this._accessToken = token;
  }

  /**
   * Configure with credentials (IMAP mode)
   */
  configure(creds) {
    this._credentials = creds;
  }

  async testConnection(creds) {
    const client = _makeImapClient({
      host: creds.imapServer || "imap.gmail.com",
      port: 993,
      secure: true,
      auth: { user: creds.email, pass: creds.password },
      logger: false,
      emitLogs: false,
    });
    try {
      await client.connect();
      const mailboxes = await client.list();
      return {
        success: true,
        mailboxes: mailboxes.length,
        message: "Connected — " + mailboxes.length + " folders found",
      };
    } catch (e) {
      return { success: false, error: e.message || "Connection failed" };
    } finally {
      // W1110-A10: auth/greeting failures land in the catch with the socket
      // already open — release it there too, not only on the success path.
      await _safeLogout(client);
    }
  }

  async sync(opts = {}) {
    if (this._syncing) return this._reentryResult();

    if (!this._credentials) return { error: "No credentials configured" };

    const run = this._beginImapRun(opts);
    if (run.error) return { error: run.error };
    const { since, folders, maxMessages, outputDir, client, results } = run;
    // [THREAD BACKFILL] max legacy records refreshed with threading headers per run
    let backfillLeft = 50;
    results.threadBackfilled = results.threadBackfilled || 0;

    try {
      await client.connect();
      this._progress.phase = "scanning";
      this._emitProgress();

      for (const folder of folders) {
        if (this._cancelled) break;
        if (this._paused) return this._pausedExit(results);

        const messages = await this._collectFolderUids(client, folder, since, maxMessages, results);
        if (!messages) continue;

        const folderResult = { folder, processed: 0, skipped: 0 };
        this._progress.phase = "Syncing " + folder;
        this._emitProgress();

        for await (const msg of messages) {
          if (this._cancelled) break;
          if (this._paused) return this._pausedExit(results, client);
          if (folderResult.processed >= maxMessages) break;
          if (results.budgetExhausted) break; // [archive budget] stop pulling bodies

          const labels = msg.labels || [];
          if (this._shouldSkip(labels, msg.flags || [])) {
            folderResult.skipped++;
            continue;
          }

          // [incremental] Envelope-level dedupe — the archive filename only needs
          // the envelope, so a known mail is skipped BEFORE fetchOne pulls the
          // full raw source (previously every already-archived message paid a
          // whole-body download before the existsSync check discarded it).
          if (this._imapArchiveExists(msg, outputDir)) {
            folderResult.skipped++;
            // [THREAD BACKFILL] The record predates #5358 → refresh its two
            // threading headers in place. Bounded per run so a large legacy
            // archive is topped up over several ticks instead of one long run.
            if (backfillLeft > 0) {
              const file = this._imapArchivePath(msg, outputDir);
              if (file && this._needsThreadBackfill(file)) {
                backfillLeft--;
                if (await this._backfillThreadHeaders(client, file)) results.threadBackfilled++;
              }
            }
            continue;
          }

          await this._persistImapMessage(client, msg, outputDir, folderResult, results);
        }

        results.folders.push(folderResult);
        results.processed += folderResult.processed;
        results.skipped += folderResult.skipped;
      }
    } catch (e) {
      this._syncing = false;
      // [SYNCDIAG 2026-12-21 Hugo] Socket-level failures (ETIMEDOUT / ECONNRESET)
      // carry a `code`, not a `message`, so the auto-sync scheduler logged the
      // useless literal "Sync failed" on 3 of 32 ticks and the cause was lost.
      // Surface code/name and log the stack so a failed tick is diagnosable.
      const _errCode = (e && (e.code || e.name)) || "";
      logger.warn(
        "[GmailSync] IMAP sync failed" +
          (_errCode ? " (" + _errCode + ")" : "") +
          ": " +
          String((e && (e.stack || e.message)) || e).slice(0, 400),
      );
      return { error: (e && e.message) || (_errCode ? "Sync failed (" + _errCode + ")" : "Sync failed"), ...results };
    } finally {
      // W1110-A10: ONE release point for every exit out of the connected window —
      // happy path, early-pause (used to `return` with the client still connected),
      // per-message pause, and throws. settle-once keeps it safe when a paused
      // path already logged out above.
      await _safeLogout(client);
    }

    this._syncing = false;
    this._progress.phase = "done";
    this._emitProgress();
    this._clearCheckpoint();
    try {
      writeJsonStateSync(this._imapStatePath, { lastSync: new Date().toISOString() });
    } catch (e) {
      noteSwallowed("sync.stateWrite", e);
    }
    return results;
  }

  /**
   * [debt beat 2026-11-18] single-owner helpers split out of sync() (CC 62 -> sub-30).
   * Code moved verbatim from the monolith; only the two duplicated pause-exit
   * blocks were collapsed into _pausedExit() (one mechanism, one owner).
   */
  _reentryResult() {
    if (!this._paused) return { error: "Sync already in progress" };

    // Resume from checkpoint if paused.
    // [W1110] The comment that used to live here said "the original sync loop
    // will check _paused and continue" — but the code then fell THROUGH into the
    // body below, reset `_progress` to "connecting", cleared `_cancelled`, and
    // opened a second ImapFlow connection against the same archive (duplicate
    // writes, two checkpoint writers, double provider spend). Resume = flip the
    // flag and return; the parked loop is already polling for it.
    this._paused = false;
    this._consecutiveErrors = 0;
    logger.debug("[GmailSync] ▶️  Resume requested — the in-flight IMAP sync continues");
    return { success: true, resumed: true, syncing: true };
  }

  _beginImapRun(opts) {
    this._syncing = true;
    this._cancelled = false;
    this._paused = false;
    this._runBytes = 0; // [archive budget] per-run disk-write counter
    this._consecutiveErrors = 0;
    this._progress = {
      phase: "connecting",
      processed: 0,
      total: 0,
      current: "",
    };
    this._onProgress = opts.onProgress || null;

    const folders = opts.folders || ["INBOX", "[Gmail]/Sent Mail"];
    const maxMessages = opts.maxMessages || 10000;
    const outputDir = opts.outputDir;

    if (!outputDir) {
      this._syncing = false;
      return { error: "No output directory specified" };
    }

    fs.mkdirSync(outputDir, { recursive: true });
    this._checkpointPath = path.join(outputDir, ".sync-checkpoint.json");
    this._imapStatePath = path.join(outputDir, ".sync-state-imap.json");

    // [incremental] No explicit `since` → resume from the last successful IMAP
    // sync (1-day overlap so late-arriving mail is never missed) instead of
    // re-scanning the whole default window on every run.
    let since = this._parseDateRange(opts.since || "3m");
    if (!opts.since) {
      const st = readJsonStateSync(this._imapStatePath);
      const last = st && st.lastSync ? Date.parse(st.lastSync) : NaN;
      if (Number.isFinite(last)) since = new Date(last - 24 * 60 * 60 * 1000);
    }

    const client = _makeImapClient({
      host: this._credentials.imapServer || "imap.gmail.com",
      port: 993,
      secure: true,
      auth: { user: this._credentials.email, pass: this._credentials.password },
      logger: false,
      emitLogs: false,
    });

    const results = { processed: 0, skipped: 0, errors: 0, folders: [] };
    return { since, folders, maxMessages, outputDir, client, results };
  }

  async _pausedExit(results, client) {
    // [W1110-A13] canonical single owner (was duplicated at the folder-boundary and
    // in-message pause exits). IMAP pause ENDS the run — unlike the Gmail REST path
    // there is no `_waitForResume()` park here, so this exit is the last thing the
    // loop ever does. Releasing `_syncing` is mandatory: without it the instance
    // reported "syncing" forever, `resume()` only flipped a flag nobody was watching,
    // and every later `sync()` short-circuited at the `if (this._syncing)` guard —
    // a permanent wedge (`cancel()` never clears the flag either).
    this._progress.phase = "paused";
    this._emitProgress();
    if (client) {
      // W1110-A10: settle-once (finally may re-enter) — only the in-message exit
      // carried this explicit settle; the folder-boundary exit relied on finally.
      await _safeLogout(client);
    }
    this._syncing = false;
    return { paused: true, ...results };
  }

  async _collectFolderUids(client, folder, since, maxMessages, results) {
    try {
      await client.mailboxOpen(folder);
    } catch (e) {
      results.errors++;
      // [debt beat 2026-11-16] Counter alone loses WHY the folder failed; the
      // only surviving evidence was an integer. Route through the file's
      // bounded once-per-site owner (logger.warn, 200-char cap, dedup by site).
      noteSwallowed("sync.folderOpen", e);
      return null;
    }

    // 2026-10-19 AME P1: NO seen filter — unread mail must be searchable too.
    // Read-only is guaranteed by BODY.PEEK in the body fetch below (flags never change).
    const searchCriteria = {};
    if (since) searchCriteria.since = since;

    // 2026-10-19 AME P1: COLLECT the uid list FIRST, then close the FETCH
    // iterator before downloading bodies. imapflow serialises commands — issuing
    // a per-message body fetch from INSIDE an open fetch iterator deadlocks
    // (verified: sync hung forever, 0 files written, no error raised).
    let messages = [];
    try {
      for await (const m of client.fetch(searchCriteria, {
        uid: true,
        envelope: true,
        flags: true,
        labels: true,
      })) {
        messages.push({ uid: m.uid, envelope: m.envelope, flags: m.flags, labels: m.labels });
        if (messages.length >= maxMessages * 20) break; // bounded scan
      }
    } catch (e) {
      results.errors++;
      // [debt beat 2026-11-16] Same count-only swallow: folder reported "failed"
      // with no evidence. Bounded once-per-site trace via the file-local owner.
      noteSwallowed("sync.messageScan", e);
      return null;
    }
    return messages;
  }

  /**
   * [incremental] True when this UID is already on disk. Mirrors the filename
   * rule in _persistImapMessage (email_imap_<uid>_<md5(messageId||subject)>.json)
   * but needs only the envelope — so the caller can skip the body download.
   */
  _imapArchiveExists(msg, outputDir) {
    const env = msg.envelope || {};
    const key = env.messageId || "";
    if (!key) return false; // subject is only decoded after parse → no pre-check
    const hash = crypto.createHash("md5").update(key).digest("hex").slice(0, 8);
    return fs.existsSync(path.join(outputDir, "email_imap_" + msg.uid + "_" + hash + ".json"));
  }

  /** Path of an already-archived UID, or "" when it is not on disk. */
  _imapArchivePath(msg, outputDir) {
    const env = msg.envelope || {};
    const key = env.messageId || "";
    if (!key) return "";
    const hash = crypto.createHash("md5").update(key).digest("hex").slice(0, 8);
    const file = path.join(outputDir, "email_imap_" + msg.uid + "_" + hash + ".json");
    return fs.existsSync(file) ? file : "";
  }

  /**
   * [THREAD BACKFILL 2026-12-22 Hugo] Records written before #5358 carry no
   * `inReplyTo` / `references` keys, and the incremental skip meant they were
   * never revisited — so EmailMemory could not thread any of them (165 of 167
   * in the live archive). Refresh ONLY those two header lines for such records
   * (BODY.PEEK[HEADER.FIELDS], no body download) and merge them into the file.
   */
  _needsThreadBackfill(file) {
    try {
      const rec = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!rec || typeof rec !== "object") return false;
      // "Asked the server already" is the marker — NOT "has data". A conversation
      // root legitimately answers with empty threading headers, so testing for
      // non-empty values would re-fetch every root mail on every tick forever.
      if (rec.threadHeadersChecked === true) return false;
      const hasKey = (k) => Object.prototype.hasOwnProperty.call(rec, k);
      if (!hasKey("inReplyTo") || !hasKey("references")) return true;
      return !rec.inReplyTo && !(Array.isArray(rec.references) && rec.references.length);
    } catch {
      return false; // unreadable record: leave it alone
    }
  }

  _parseThreadHeaders(buf) {
    const out = { inReplyTo: "", references: [] };
    if (!buf || !buf.length) return out;
    // Unfold (continuation lines start with whitespace), then split by header.
    const text = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf);
    const lines = text.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
    const refs = [];
    for (const line of lines) {
      const i = line.indexOf(":");
      if (i < 0) continue;
      const name = line.slice(0, i).trim().toLowerCase();
      const value = line.slice(i + 1).trim();
      if (name === "in-reply-to") out.inReplyTo = (value.match(/<[^>]+>/) || [""])[0];
      if (name === "references") refs.push(...(value.match(/<[^>]+>/g) || []));
    }
    out.references = refs;
    return out;
  }

  async _backfillThreadHeaders(client, file) {
    const base = path.basename(file);
    const m = /^email_imap_(\d+)_/.exec(base);
    if (!m) return false;
    let msg;
    try {
      msg = await client.fetchOne(String(m[1]), { uid: true, headers: ["in-reply-to", "references"] }, { uid: true });
    } catch (e) {
      noteSwallowed("sync.threadBackfill", e);
      return false;
    }
    if (!msg || !msg.headers || !msg.headers.length) return false;
    const thread = this._parseThreadHeaders(msg.headers);
    try {
      const rec = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!rec || typeof rec !== "object") return false;
      rec.inReplyTo = thread.inReplyTo;
      rec.references = thread.references;
      rec.threadHeadersChecked = true;
      writeFileAtomicSync(file, JSON.stringify(rec, null, 2));
      return true;
    } catch (e) {
      noteSwallowed("sync.threadBackfillWrite", e);
      return false;
    }
  }

  async _persistImapMessage(client, msg, outputDir, folderResult, results) {
    // Per-message retry with rate limit backoff
    let retries = 0;
    const MAX_RETRIES = 3;
    while (retries < MAX_RETRIES) {
      try {
        // Whole raw message via fetchOne({source:true}) — BODY.PEEK under the
        // hood in imapflow 1.3.x, so no \Seen flag is set on the user mailbox.
        const fullMsg = await client.fetchOne(
          msg.uid,
          { source: true, uid: true, envelope: true, flags: true, labels: true },
          { uid: true },
        );
        if (!fullMsg?.source) {
          folderResult.skipped++;
          break;
        }

        // Merge envelope/flags/labels from the full fetch (freshest view)
        const msgMeta = {
          uid: msg.uid,
          envelope: fullMsg.envelope || msg.envelope,
          flags: fullMsg.flags || msg.flags,
          labels: fullMsg.labels || msg.labels,
        };
        const parsed = await simpleParser(fullMsg.source);
        const emailJson = await this._persistAttachments(parsed, this._normalizeEmail(parsed, msgMeta), outputDir);
        const filename =
          "email_imap_" +
          msg.uid +
          "_" +
          crypto
            .createHash("md5")
            .update(emailJson.messageId || emailJson.subject)
            .digest("hex")
            .slice(0, 8) +
          ".json";
        const filePath = path.join(outputDir, filename);

        if (!fs.existsSync(filePath)) {
          const payload = JSON.stringify(emailJson, null, 2);
          const _bytes = Buffer.byteLength(payload);
          if ((this._runBytes || 0) + _bytes > MAX_RUN_BYTES) {
            // [archive budget] stop instead of filling the disk
            results.budgetExhausted = true;
            folderResult.skipped++;
            break;
          }
          this._runBytes = (this._runBytes || 0) + _bytes;
          writeFileAtomicSync(filePath, payload); /* atomic [b77/b109/b77-vl port 2026-11-01] */
          folderResult.processed++;
          this._progress.processed++;
          this._progress.current = (emailJson.subject || "").slice(0, 60);
          this._emitProgress();
        } else {
          folderResult.skipped++;
        }
        this._consecutiveErrors = 0; // Reset on success
        break; // Success — exit retry loop
      } catch (e) {
        retries++;
        const retriable = await this._handleRateLimit(e);
        if (!retriable) {
          // Non-rate-limit error — don't retry
          // [debt beat 2026-11-16] This is the ONLY branch that sees a
          // non-rate-limit fetch failure, and it discarded the error after
          // counting it. Bounded once-per-site trace so the cause survives.
          noteSwallowed("sync.messageFetch", e);
          folderResult.skipped++;
          results.errors++;
          break;
        }
        // Rate limit — retry if we have retries left
        if (retries >= MAX_RETRIES) {
          folderResult.skipped++;
          results.errors++;
        }
      }
    }
  }

  /**
   * Gmail API sync — fast batch download via REST API (OAuth mode)
   * Uses Gmail's native history/thread IDs for accurate grouping
   * @param {Object} opts - { since, maxMessages, outputDir, onProgress }
   */
  async syncViaAPI(opts = {}) {
    if (this._syncing) {
      if (!this._paused) return { error: "Sync already in progress" };
      // [W1110] Paused re-entry. The old guard only caught the !_paused case, so a
      // paused instance fell straight through the body below: `_paused = false`
      // un-parked the loop already sitting in _waitForResume(), while a SECOND
      // pagination loop started against the same archive (duplicate message
      // writes, double provider spend, two writers on one checkpoint file).
      // The parked loop resumes on its own 500 ms poll — return, don't restart.
      this._paused = false;
      this._consecutiveErrors = 0;
      logger.debug("[GmailSync] ▶️  Resume requested — the in-flight API sync continues");
      return { success: true, resumed: true, syncing: true };
    }
    if (!this._accessToken)
      return {
        error: "No OAuth access token. Use IMAP mode or complete OAuth first.",
      };

    this._syncing = true;
    this._cancelled = false;
    this._paused = false;
    this._consecutiveErrors = 0;
    this._progress = {
      phase: "connecting",
      processed: 0,
      total: 0,
      current: "",
    };
    this._onProgress = opts.onProgress || null;

    const outputDir = opts.outputDir;
    if (!outputDir) {
      this._syncing = false;
      return { error: "No output directory specified" };
    }
    fs.mkdirSync(outputDir, { recursive: true });

    // Load incremental sync state (history ID)
    this._syncStatePath = path.join(outputDir, ".sync-state.json");
    // [fix EMAIL-01] checkpoint path was only assigned in IMAP sync() — API-mode
    // pause/crash checkpoints were silently never written (resume always batch 0)
    this._checkpointPath = path.join(outputDir, ".sync-checkpoint.json");
    const syncState = this._syncStatePath ? readJsonStateSync(this._syncStatePath) : null;
    const since = this._parseDateRange(opts.since || "3m");
    const maxMessages = opts.maxMessages || 10000;

    const results = { processed: 0, skipped: 0, errors: 0, threads: 0 };

    try {
      // Step 1: Get user profile (email + history ID)
      this._progress.phase = "Connecting to Gmail API";
      this._emitProgress();

      const profile = await this._gmailFetch("users/me/profile");
      if (!profile || profile.error) {
        throw new Error(profile?.error?.message || "Failed to get Gmail profile");
      }

      // Step 2: List messages — only INBOX + SENT, exclude categories
      this._progress.phase = "Scanning messages";
      this._emitProgress();

      // Build query: exclude category promotions, updates, social, forums
      const queryParts = [
        "-category:promotions",
        "-category:updates",
        "-category:social",
        "-category:forums",
        "-in:spam",
        "-in:trash",
        "-in:drafts",
      ];
      if (since) {
        const afterDate = since instanceof Date ? since.toISOString().split("T")[0].replace(/-/g, "/") : since;
        queryParts.push("after:" + afterDate);
      }
      const query = queryParts.join(" ");

      const allMessageIds = await this._listAllMessageIds(query, maxMessages, results);

      this._progress.total = allMessageIds.length;
      this._progress.phase = "Indexing " + allMessageIds.length + " messages";
      this._emitProgress();

      // Step 3: Batch fetch messages (groups of 100 for API efficiency)
      const BATCH_SIZE = 100;
      const seenThreads = new Set();

      // Load checkpoint for resume
      const checkpoint = this._loadCheckpoint();
      // [W1110-A13] Accept either cursor key and clamp into the freshly listed
      // id array — a checkpoint from an older/newer listing must never skip
      // unprocessed mail (startIndex beyond the list = silent skips).
      const rawStart = checkpoint?.nextBatchIndex ?? checkpoint?.lastMessageIndex ?? 0;
      const startIndex = Number.isFinite(rawStart) ? Math.max(0, Math.min(rawStart, allMessageIds.length)) : 0;
      this._lastProcessedIndex = startIndex;
      if (startIndex > 0) {
        logger.debug("[GmailSync] 🔄 Resuming from batch " + startIndex);
        // [W1110-A13] Counter key mismatch: an explicit save ({processed}) lands
        // at the checkpoint top level, but a no-arg save (pause()) nests its
        // numbers under `results`. Reading only the top level reset the resumed
        // run's counts to 0, so a 450-message resume reported 50 processed.
        const cpa = checkpoint || {};
        results.processed = cpa.processed ?? cpa.results?.processed ?? 0;
        results.skipped = cpa.skipped ?? cpa.results?.skipped ?? 0;
        results.errors = cpa.errors ?? cpa.results?.errors ?? 0;
      }

      for (let i = startIndex; i < allMessageIds.length; i += BATCH_SIZE) {
        if (this._cancelled) break;

        // Pause support — wait until resumed
        if (this._paused) {
          this._saveCheckpoint({
            nextBatchIndex: i,
            processed: results.processed,
            skipped: results.skipped,
            errors: results.errors,
          });
          logger.debug("[GmailSync] ⏸️  Paused at batch " + i + " — checkpoint saved");
          // Wait until resumed or cancelled — the helper owns the poll handle
          // ([W1110] bound + unref'd + always cleared; the old inline
          // setInterval here leaked a live 500 ms timer that pinned the
          // process open for as long as the sync stayed paused).
          await this._waitForResume();
          if (this._cancelled) break;
          logger.debug("[GmailSync] ▶️  Resumed from batch " + i);
        }

        const batch = allMessageIds.slice(i, i + BATCH_SIZE);

        // Fetch each message's metadata + body in parallel within batch
        const batchPromises = batch.map((msgId) => this._fetchGapiMessage(msgId, outputDir, results, seenThreads));

        const batchResults = await Promise.all(batchPromises);
        const batchProcessed = batchResults.filter(Boolean).length;
        results.processed += batchProcessed;
        results.skipped += batch.length - batchProcessed;

        this._progress.processed = results.processed;
        this._progress.current = batchResults.filter(Boolean).slice(-1)[0]?.subject?.slice(0, 60) || "Processing…";
        this._emitProgress();

        // Save checkpoint after each batch for crash recovery
        // [W1110-A13] publish the cursor BEFORE saving, so a pause()/crash that
        // lands between these two lines still records the batch we just finished
        // instead of falling back to 0.
        this._lastProcessedIndex = i + BATCH_SIZE;
        this._saveCheckpoint({
          nextBatchIndex: i + BATCH_SIZE,
          processed: results.processed,
          skipped: results.skipped,
          errors: results.errors,
        });
      }

      results.threads = seenThreads.size;

      // Save sync state for incremental sync next time
      writeJsonStateSync(this._syncStatePath, {
        lastSync: new Date().toISOString(),
        historyId: profile.historyId,
      });
      // [fix EMAIL-01] checkpoint is per-run; leaving it behind would make the next
      // sync resume at a stale batch index and silently skip messages
      this._clearCheckpoint();
    } catch (e) {
      return { error: e.message || "Gmail API sync failed", ...results };
    } finally {
      // [W1110] single release point. Previously the flag was cleared on the
      // happy path and in the catch block only — any future early return or
      // thrown-after-catch path would leave the instance reporting
      // "Sync already in progress" forever. finally covers throw / cancel /
      // resume-from-pause / success alike.
      this._syncing = false;
    }

    this._progress.phase = "done";
    this._emitProgress();
    return results;
  }

  /**
   * Fetch from Gmail API with auth token
   */
  /**
   * [1125] Single owner of the message-ID pagination loop - moved verbatim
   * from syncViaAPI (behaviour unchanged).
   */
  async _listAllMessageIds(query, maxMessages, results) {
    const allMessageIds = [];
    let pageToken = null;

    do {
      if (this._cancelled) break;

      let listUrl = `users/me/messages?q=${encodeURIComponent(query)}&maxResults=500`;
      if (pageToken) listUrl += `&pageToken=${pageToken}`;

      const listResult = await this._gmailFetch(listUrl);
      if (!listResult || listResult.error) {
        results.errors++;
        break;
      }

      if (listResult.messages) {
        allMessageIds.push(...listResult.messages.map((m) => m.id));
      }
      pageToken = listResult.nextPageToken || null;

      // Cap at maxMessages
      if (allMessageIds.length >= maxMessages) {
        allMessageIds.length = maxMessages;
        break;
      }
    } while (pageToken);
    return allMessageIds;
  }

  /**
   * [1125] Single owner of per-message fetch + retry/backoff - moved
   * verbatim from the syncViaAPI batch map lambda (behaviour unchanged).
   */
  async _fetchGapiMessage(msgId, outputDir, results, seenThreads) {
    if (this._cancelled || this._paused) return null;

    // Per-message retry with rate limit backoff
    let retries = 2;
    while (retries >= 0) {
      try {
        const msg = await this._gmailFetch(`users/me/messages/${msgId}?format=full`);
        if (!msg || msg.error) {
          // Check for rate limit (bounded: F-1 — _handleRateLimit returns a
          // boolean, so the old "waitMs === -1" bail-out could never fire and a
          // persistent 429/403 retried the same message forever, hanging the sync)
          if (msg?.error?.code === 429 || msg?.error?.code === 403) {
            retries--;
            if (retries < 0 || this._cancelled || this._paused) {
              results.errors++;
              return null;
            }
            await this._handleRateLimit(new Error(msg.error.code + " " + msg.error.message));
            continue; // Retry same message
          }
          return null;
        }

        // Check if already indexed
        const filePath = path.join(outputDir, `email_gapi_${msgId}.json`);
        if (fs.existsSync(filePath)) {
          results.skipped++;
          return null;
        }

        // Track unique threads
        if (msg.threadId) {
          seenThreads.add(msg.threadId);
        }

        // Extract email data
        const emailJson = this._normalizeGapiMessage(msg);

        // Skip if subject looks automated
        if (this._isAutomated(emailJson)) {
          results.skipped++;
          return null;
        }

        writeFileAtomicSync(
          filePath,
          JSON.stringify(emailJson, null, 2),
        ); /* atomic [b77/b109/b77-vl port 2026-11-01] */
        this._consecutiveErrors = 0; // Reset on success
        return emailJson;
      } catch (e) {
        retries--;
        if (retries < 0) {
          results.errors++;
          return null;
        }
        // Brief pause before retry
        await new Promise((r) => setTimeout(r, 1000 * (3 - retries)));
      }
    }
    return null;
  }

  async _gmailFetch(endpoint) {
    const token = this._accessToken;
    if (!token) throw new Error("No access token");
    const res = await fetch("https://gmail.googleapis.com/gmail/v1/" + endpoint, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(15000),
    });
    return res.json();
  }

  cancel() {
    this._cancelled = true;
  }

  getStatus() {
    return { syncing: this._syncing, progress: this._progress };
  }

  /**
   * P3 (m-mvf4iq6c): persist raw attachment payloads as sidecar files (so they
   * are downloadable offline) and extract searchable text into emailJson
   * .attachmentText. Fail-soft by contract: never throws, never blocks a sync.
   */
  async _persistAttachments(parsed, emailJson, outputDir) {
    try {
      const atts = (parsed && Array.isArray(parsed.attachments) ? parsed.attachments : []).filter(
        (a) => a && a.content,
      );
      if (!atts.length) return emailJson;
      const { extractAttachmentText } = require("./attachment-extractor");
      const cryptoLib = require("crypto");
      const safeBase =
        String(emailJson.messageId || emailJson.subject || emailJson.uid || Date.now())
          .replace(/[^a-zA-Z0-9_-]+/g, "_")
          .slice(0, 40) || "mail";
      const attDir = path.join(outputDir, "attachments");
      fs.mkdirSync(attDir, { recursive: true });
      const texts = [];
      const enriched = [];
      for (const a of atts) {
        const buf = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content);
        // [archive budget] never write an oversized attachment sidecar to disk
        if (buf.length > MAX_ATTACHMENT_BYTES) {
          enriched.push({
            filename: a.filename || "",
            contentType: a.contentType || "",
            size: buf.length,
            savedPath: "",
            skipped: "too-large",
          });
          continue;
        }
        let savedPath = "";
        try {
          const safeName = String(a.filename || "attachment")
            .replace(/[/\\:*?"<>|]+/g, "_")
            .slice(0, 80);
          const digest = cryptoLib.createHash("md5").update(buf).digest("hex").slice(0, 8);
          const fPath = path.join(attDir, safeBase + "_" + digest + "_" + safeName);
          if (!fs.existsSync(fPath)) writeFileAtomicSync(fPath, buf); /* atomic [b77/b109/b77-vl port 2026-11-01] */
          savedPath = path.relative(outputDir, fPath);
          this._runBytes = (this._runBytes || 0) + buf.length;
        } catch (e) {
          noteSwallowed("persistAttachment.write", e);
        }
        enriched.push({
          filename: a.filename || "",
          contentType: a.contentType || "",
          size: a.size || buf.length,
          savedPath,
        });
        let extracted = { status: "skipped", text: "" };
        try {
          extracted = await extractAttachmentText({ filename: a.filename, contentType: a.contentType, buffer: buf });
        } catch (e) {
          noteSwallowed("persistAttachment.extract", e);
        }
        if (extracted && extracted.status === "ok" && extracted.text) {
          texts.push(String(extracted.text));
        }
      }
      emailJson.attachments = enriched;
      if (texts.length) {
        emailJson.attachmentText = texts.join("\n\n").slice(0, 65536);
      }
    } catch (err) {
      logger.warn && logger.warn("[GmailSync] attachment persist/extract failed (non-fatal): " + (err && err.message));
    }
    return emailJson;
  }

  _formatAddress(addr) {
    if (!addr) return "";
    if (typeof addr === "string") return addr;
    if (addr.value?.[0]) {
      const a = addr.value[0];
      return a.name ? a.name + " <" + a.address + ">" : a.address;
    }
    return addr.text || addr.address || "";
  }

  _formatAddresses(addrs) {
    if (!addrs) return [];
    if (Array.isArray(addrs))
      return addrs.map((a) => {
        if (typeof a === "string") return a;
        if (a.value?.[0]) {
          const v = a.value[0];
          return v.name ? v.name + " <" + v.address + ">" : v.address;
        }
        return a.text || a.address || "";
      });
    return [this._formatAddress(addrs)];
  }

  _emitProgress() {
    if (this._onProgress) this._onProgress({ ...this._progress });
  }
}

// u313: message mapping + parse/normalize family lives in gmail-sync-normalize.js
applyGmailSyncNormalizeMethods(GmailSync, { SKIP_LABELS, SKIP_CATEGORIES });

const gmailSync = new GmailSync();
module.exports = { gmailSync };
