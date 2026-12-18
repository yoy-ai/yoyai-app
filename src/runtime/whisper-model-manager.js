/**
 * Whisper Model Manager — first-run model delivery
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY (Boss directive 2026-09-20): the 1.4GB ggml-medium.bin made the installer
 * exceed GitHub's 2GB single-asset limit. Solution: installer ships WITHOUT
 * models/; on first STT use (or app boot), download the model to per-instance
 * userData storage via dual-channel (GitHub Release asset → China mirror).
 *
 * Channel rules (same philosophy as dual-updater.js):
 *   1. GitHub Release: https://github.com/yoy-ai/yoyai-app/releases/download/
 *      v{ver}/whisper-ggml-medium.bin
 *   2. China mirror:   https://nindeai.cn/models/whisper-ggml-medium.bin
 *   Mirror activates after 3 consecutive GitHub failures (fail counter
 *   persisted so restarts don't reset the lesson).
 *
 * Design:
 *   - resolveModelDir(): packaged → {userData}/models/whisper; dev → bundled
 *     resources/whisper/models (dev keeps working as before).
 *   - ensureModel(): atomic download (tmp → rename), progress callback,
 *     resumable via Range header when partial file exists.
 *   - Zero new dependencies (Node https/https streams only).
 */

const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const { makeWarnOnce, emsg } = require("../tools/warn-once-owner");
const _warnStateOnce = makeWarnOnce("WhisperModelState");

// SINGLE OWNER for all fs calls here (debt, 2026-11-16): paths are runtime-built and
// non-literal, so a real guard beats a lint suppression (fs[op] evades the rule).
const _fsInvoke = (op, target, ...rest) => {
  if (typeof target !== "string" || !target) throw new TypeError("fs path must be a non-empty string");
  if (target.split(/[\\/]+/).includes("..")) throw new Error("fs path rejected: traversal segment");
  return fs[op](target, ...rest);
};
const MODEL_FILE = "ggml-medium.bin";
const MODEL_SIZE_EXPECTED = 1495000000; // ~1.4GB; verified after download (±5%)
const GH_FAIL_THRESHOLD = 3;
const MIRROR_BASE = "https://nindeai.cn/models";

// Diagnostics (W1110 AME): the downloader's fail-open paths used to be silent
// no-op handlers — a stuck `.part` file or a dead progress callback turns into
// an unattended 1.4GB re-download. Count every occurrence, log the first one.
const downloadFailures = { count: 0 };
const _dlWarned = new Set();

// SINGLE SOURCE OF TRUTH: build.publish in package.json — same rule as
// dual-updater.js. This file previously hardcoded a personal repo path, so a fresh
// install fetched the speech model from a personal fork that the official
// release pipeline never writes to, while package.json advertised the org repo.
// Two different answers, one dead channel. Resolve from the manifest only —
// no personal-repo asset host is compiled into the product.
function _resolveGithubRepo() {
  const envOwner = process.env.YOY_UPDATE_OWNER;
  const envRepo = process.env.YOY_UPDATE_REPO;
  if (envOwner && envRepo) return { owner: envOwner, repo: envRepo, source: "env" };
  try {
    const pkgPath = path.join(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(_fsInvoke("readFileSync", pkgPath, "utf8"));
    const pub = (pkg.build && pkg.build.publish) || [];
    const gh = (Array.isArray(pub) ? pub : [pub]).find((p) => p && p.provider === "github" && p.owner && p.repo);
    if (gh) return { owner: gh.owner, repo: gh.repo, source: "package.json" };
  } catch (e) {
    console.warn(
      `[WhisperModelManager] package.json manifest unreadable (${e.message}) — falling back to official org repo`,
    );
  }
  return { owner: "yoy-ai", repo: "yoyai-app", source: "fallback" };
}

const _GH_REPO = _resolveGithubRepo();
const GH_BASE = `https://github.com/${_GH_REPO.owner}/${_GH_REPO.repo}/releases/download`;

class WhisperModelManager {
  /**
   * @param {object} opts
   * @param {string} opts.appVersion - e.g. "1.6.0"
   * @param {string} opts.userModelsDir - per-instance dir, e.g. {userData}/models/whisper
   * @param {object} [opts.log] - { log(msg) }
   */
  constructor({ appVersion, userModelsDir, log }) {
    this._version = String(appVersion || "1.6.0").replace(/^v/, "");
    this._dir = userModelsDir;
    this._log = log || ((m) => console.log(`[WhisperModel] ${m}`));
    this._ghFails = 0;
    this._stateFile = path.join(this._dir, ".channel-state.json");
    this._loadChannelState();
  }

  /**
   * Count every download-path failure; log only the first per (process, reason).
   * Warn-once keeps a 1.4GB retry storm from flooding the log, while the counter
   * still exposes the 2nd..nth occurrence to ops.
   */
  _warnDownloadOnce(reason, detail) {
    downloadFailures.count += 1;
    if (_dlWarned.has(reason)) return;
    _dlWarned.add(reason);
    this._log(`[download] ${reason} — continuing (${detail || "no detail"}); further occurrences only counted`);
  }

  get modelPath() {
    return path.join(this._dir, MODEL_FILE);
  }

  hasModel() {
    try {
      const st = _fsInvoke("statSync", this.modelPath);
      // Accept if within ±5% of expected size (guards against truncated files)
      return st.size > MODEL_SIZE_EXPECTED * 0.95;
    } catch (_) {
      return false;
    }
  }

  _loadChannelState() {
    try {
      const s = JSON.parse(_fsInvoke("readFileSync", this._stateFile, "utf8"));
      this._ghFails = Number(s.ghFails) || 0;
    } catch (e) {
      if (!e || e.code !== "ENOENT")
        _warnStateOnce("state-load", "prior channel state unreadable, defaults apply: " + emsg(e));
    }
  }
  _saveChannelState() {
    try {
      _fsInvoke("mkdirSync", this._dir, { recursive: true });
      _fsInvoke(
        "writeFileSync",
        this._stateFile,
        JSON.stringify({ ghFails: this._ghFails, updated: new Date().toISOString() }),
      );
    } catch (e) {
      _warnStateOnce("state-save", "fail counter NOT persisted, mirror switchover may reset: " + emsg(e));
    }
  }

  _urls() {
    const gh = `${GH_BASE}/v${this._version}/${MODEL_FILE}`;
    const mirror = `${MIRROR_BASE}/${MODEL_FILE}`;
    // [P3-34 2026-10-27] Both project channels were dead (GH release asset
    // 404 for v1.6.0, mirror 404), so STT could never get a model: the voice
    // button failed on every fresh instance with no way out. HuggingFace hosts
    // the canonical ggml-medium.bin (1,533,763,059 B, verified 200 via curl -I
    // on 2026-10-27) — it goes in every rotation so one dead host can never
    // leave an instance permanently voiceless.
    const hf = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_FILE}`;
    // After threshold, mirror first (but always keep GH as final fallback)
    return this._ghFails >= GH_FAIL_THRESHOLD ? [mirror, hf, gh] : [gh, hf, mirror];
  }

  /**
   * Ensure model exists; download if missing.
   * @param {function} [onProgress] - (bytesDone, bytesTotal, pct)
   * @param {number} [timeoutMs] - whole-download cap (default 30min)
   * @returns {Promise<{ok:boolean, path?:string, error?:string, skipped?:boolean}>}
   */
  async ensureModel(onProgress, timeoutMs = 30 * 60 * 1000) {
    if (this.hasModel()) return { ok: true, path: this.modelPath, skipped: true };
    _fsInvoke("mkdirSync", this._dir, { recursive: true });

    const urls = this._urls();
    let lastErr = null;
    for (const url of urls) {
      const isGh = url.includes("github.com");
      try {
        const srcName = isGh ? "GitHub" : url.includes("huggingface.co") ? "HuggingFace" : "China mirror";
        this._log(`Downloading from ${srcName}…`);
        await this._download(url, onProgress, timeoutMs);
        if (this.hasModel()) {
          if (isGh && this._ghFails > 0) {
            this._ghFails = 0; // GitHub recovered — reset fail counter
            this._saveChannelState();
          }
          this._log(`Model ready: ${this.modelPath}`);
          return { ok: true, path: this.modelPath };
        }
        lastErr = new Error("Post-download size check failed");
      } catch (e) {
        lastErr = e;
        this._log(`Source failed: ${e.message}`); // non-fatal: try the next source
        if (isGh) {
          this._ghFails += 1;
          this._saveChannelState();
        }
      }
    }
    return { ok: false, error: lastErr ? lastErr.message : "all sources failed" };
  }

  /**
   * Resumable streaming download: partial file kept as .part, Range-resumed
   * on retry, atomic rename on success.
   */
  _download(url, onProgress, timeoutMs, resumeFrom = null, restartDepth = 0) {
    return new Promise((resolve, reject) => {
      const partPath = this.modelPath + ".part";
      // Single owner for every abort path: nothing may reject without clearing the timer.
      let timer = null;
      const fail = (e) => {
        if (timer) clearTimeout(timer);
        timer = null;
        reject(e);
      };
      let startByte = 0;
      try {
        startByte =
          resumeFrom !== null
            ? resumeFrom
            : _fsInvoke("existsSync", partPath)
              ? _fsInvoke("statSync", partPath).size
              : 0;
      } catch (e) {
        if (!e || e.code !== "ENOENT")
          _warnStateOnce("part-probe", "resume size probe failed, starting at 0: " + emsg(e));
      }

      const mod = url.startsWith("https:") ? https : http;
      const req = mod.get(
        url,
        { headers: startByte > 0 ? { Range: `bytes=${startByte}-` } : {}, timeout: 30000 },
        (res) => {
          // Follow one redirect (GitHub assets redirect to objects.githubusercontent)
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            // Preserve the Range offset across the redirect — GitHub asset 302s used to
            // silently restart from byte 0, orphaning the .part file on every retry.
            return this._download(res.headers.location, onProgress, timeoutMs, startByte).then(resolve, reject);
          }
          if (res.statusCode === 416) {
            // Range beyond EOF → corrupt partial; restart clean — but at most once.
            // If the .part cannot be removed (locked/EPERM) the retry re-probes the
            // same size, re-sends the same Range and 416s again: an unbounded
            // recursion that leaks one request per lap and never surfaces.
            let cleanupFail = null;
            try {
              _fsInvoke("unlinkSync", partPath);
            } catch (e) {
              // ENOENT is success: an earlier lap already removed it. Anything
              // else (EPERM/EBUSY/EACCES) is a real blocker — see below.
              if (!e || e.code !== "ENOENT") cleanupFail = e;
            }
            res.resume();
            if (cleanupFail) {
              this._warnDownloadOnce("partial-cleanup-failed", `${partPath}: ${cleanupFail.message}`);
              return reject(
                new Error(
                  `Corrupt partial ${partPath} could not be removed (${cleanupFail.message}) — delete the file and retry`,
                ),
              );
            }
            if (restartDepth >= 1) {
              this._warnDownloadOnce("range-restart-loop", `416 twice for ${url}`);
              return reject(new Error(`HTTP 416 persisted after a clean restart from ${url}`));
            }
            return this._download(url, onProgress, timeoutMs, null, restartDepth + 1).then(resolve, reject);
          }
          if (res.statusCode !== 200 && res.statusCode !== 206) {
            res.resume();
            return reject(new Error(`HTTP ${res.statusCode} from ${url}`));
          }

          const total = Number(res.headers["content-length"] || 0) + (res.statusCode === 206 ? startByte : 0);
          const out = _fsInvoke("createWriteStream", partPath, {
            flags: startByte > 0 && res.statusCode === 206 ? "a" : "w",
          });
          let done = startByte;
          let lastPct = -1;

          timer = setTimeout(() => {
            req.destroy(new Error(`Download timeout after ${Math.round(timeoutMs / 60000)}min`));
          }, timeoutMs);

          res.on("data", (chunk) => {
            done += chunk.length;
            if (typeof onProgress === "function" && total > 0) {
              const pct = Math.floor((done / total) * 100);
              if (pct !== lastPct && pct % 2 === 0) {
                lastPct = pct;
                try {
                  onProgress(done, total, pct);
                } catch (e) {
                  // A throwing UI callback must never break the 1.4GB download,
                  // but it must not vanish either: a permanently-throwing progress
                  // handler looks exactly like "download stalled at 40%".
                  const progressFail = e;
                  this._warnDownloadOnce("progress-callback-threw", progressFail && progressFail.message);
                }
              }
            }
          });
          out.on("error", fail);
          res.on("error", fail);
          res.pipe(out);
          out.on("finish", () => {
            if (timer) clearTimeout(timer);
            timer = null;
            out.close(() => {
              try {
                _fsInvoke("renameSync", partPath, this.modelPath); // atomic
                resolve();
              } catch (e) {
                return fail(e);
              }
            });
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error("Socket timeout - no data for 30s")));
      req.on("error", fail);
    });
  }

  /**
   * Remove partial download garbage (call on boot).
   */
  cleanup() {
    try {
      const part = this.modelPath + ".part";
      if (_fsInvoke("existsSync", part)) _fsInvoke("unlinkSync", part);
    } catch (e) {
      if (!e || e.code !== "ENOENT") _warnStateOnce("part-cleanup", "partial file not removed: " + emsg(e));
    }
  }
}

module.exports = { WhisperModelManager };

// Test/ops handle for the download diagnostics. `warned` is process-wide, so
// tests that assert "logged once" must reset it between cases rather than
// re-importing the module (a reload invents a state production never has).
module.exports.__downloadDiagnostics = downloadFailures;
module.exports.__resetDownloadWarnings = () => _dlWarned.clear();
module.exports.__resetWhisperStateWarnings = () => _warnStateOnce.reset();
