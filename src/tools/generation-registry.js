/**
 * Generation Registry — request-level dedup for image/video generation
 * ─────────────────────────────────────────────────────────────────────
 * PROBLEM: _generateImage / _generateVideo have ZERO request dedup.
 * Every re-ask fires a FRESH fal/OpenAI job — even if the identical
 * request was already submitted or already completed and the file sits
 * on disk. When delivery fails (offline mid-wait, download error, chatroom
 * push fail), the user re-asks → duplicate generation + wasted credits.
 *
 * FIX: A persistent, disk-backed registry keyed by a content-hash of the
 * request (type + prompt + model + size/duration + style + imageUrl).
 * It survives restarts, so a generation that completed while YOY was
 * offline is FOUND on re-ask and re-DELIVERED instead of re-generated.
 *
 * STATES:
 *   in-flight   → same request already submitted → DON'T fire a 2nd job,
 *                 report "already generating", re-deliver when done.
 *   completed   → result file on disk → DON'T regenerate, just re-push
 *                 the existing file to chat + return the cached result.
 *   failed      → clear the entry so a re-ask is allowed to retry.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const { makeWarnOnce } = require("./warn-once-owner.js"); // single owner: bounded warn-once trio (debt beat)

/** Content-hash of a generation request. Returns a stable hex string. */
function requestKey(opts) {
  const { type, prompt, model, size, duration, style, imageUrl, editVideoUrl } = opts || {};
  const norm = [
    type || "img",
    String(prompt || "")
      .trim()
      .toLowerCase(),
    String(model || "")
      .trim()
      .toLowerCase(),
    String(size || ""),
    String(duration || ""),
    String(style || "")
      .trim()
      .toLowerCase(),
    String(imageUrl || ""),
    String(editVideoUrl || ""),
  ].join("::");
  return crypto.createHash("sha256").update(norm).digest("hex").slice(0, 24);
}

/**
 * Disk-backed generation registry.
 * @param {string} dataDir  canonical user data dir (this.dataDir)
 */
function createGenerationRegistry(dataDir) {
  const file = path.join(dataDir || path.join(require("os").tmpdir(), "yoy"), "generation-registry.json");
  let entries = {};
  let dirty = false;

  // [LaneB §5] visibility: a corrupt registry file must not vanish silently.
  const _counters = { loadFailed: 0, flushFailed: 0 };
  const _warnOnce = makeWarnOnce("generation-registry");

  function load() {
    try {
      if (fs.existsSync(file)) {
        entries = JSON.parse(fs.readFileSync(file, "utf8")) || {};
      }
    } catch (e) {
      // [LaneB §5] fail-open stays (callers get a working empty registry), but
      // wiping every in-flight/completed generation entry must be visible.
      _counters.loadFailed++;
      _warnOnce(
        "load",
        "could not load " + file + " (" + ((e && e.message) || e) + ") — starting empty (fail-open)",
      );
      entries = {};
    }
  }
  function flush() {
    if (!dirty) return;
    try {
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomicSync(file, entries, 2);
      dirty = false;
    } catch (e) {
      // [LaneB §5] flush stays best-effort (entries remain in memory), but
      // silently losing every queued generation entry is the same visibility
      // debt load() already pays — reuse the same counter + warn-once owner.
      _counters.flushFailed++;
      _warnOnce(
        "flush",
        "could not flush " + file + " (" + ((e && e.message) || e) + ") — entries kept in memory",
      );
    }
  }
  load();

  const self = {
    get file() {
      return file;
    },
    get all() {
      return entries;
    },
    __laneBCounters: _counters,

    /** Look up a request by its content hash. */
    get(key) {
      return entries[key] || null;
    },

    /** Compute + look up. Returns entry or null. */
    lookup(opts) {
      const key = requestKey(opts);
      const entry = entries[key];
      return entry ? { key, entry } : null;
    },

    /** Mark a request as in-flight. */
    markInFlight(opts) {
      const key = requestKey(opts);
      entries[key] = {
        key,
        state: "in-flight",
        type: opts.type || "img",
        prompt: opts.prompt,
        model: opts.model || "",
        size: opts.size || "",
        duration: opts.duration || "",
        style: opts.style || "",
        imageUrl: opts.imageUrl || "",
        editVideoUrl: opts.editVideoUrl || "",
        startedAt: Date.now(),
      };
      dirty = true;
      flush();
      return key;
    },

    /** Mark a request as completed with its local result path + remote url. */
    markCompleted(key, { localPath, url }) {
      if (!entries[key]) return;
      entries[key].state = "completed";
      entries[key].localPath = localPath || null;
      entries[key].url = url || null;
      entries[key].completedAt = Date.now();
      dirty = true;
      flush();
    },

    /** Mark a request as failed — allows a future re-ask to retry. */
    markFailed(key, error) {
      if (!entries[key]) return;
      entries[key].state = "failed";
      entries[key].error = error || "generation failed";
      entries[key].failedAt = Date.now();
      dirty = true;
      flush();
    },

    /** Re-push a completed result (delivery retry). */
    async redeliver(key, notify) {
      const entry = entries[key];
      if (!entry || entry.state !== "completed") return false;
      if (entry.localPath && fs.existsSync(entry.localPath)) {
        if (notify) await notify(entry.localPath, path.basename(entry.localPath));
        return true;
      }
      return false;
    },

    /** Prune old/failed entries to keep the registry small. */
    prune(maxAgeMs) {
      const cutoff = Date.now() - (maxAgeMs || 1000 * 60 * 60 * 24 * 7); // 7d default
      for (const k of Object.keys(entries)) {
        const t = entries[k].startedAt || entries[k].completedAt || 0;
        if (t && t < cutoff) delete entries[k];
      }
      dirty = true;
      flush();
    },
  };

  self.prune();
  return self;
}

module.exports = { createGenerationRegistry, requestKey };
