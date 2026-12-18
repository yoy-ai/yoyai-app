/**
 * Local Diagnostics Export (R27)
 * Opt-in, local-only diagnostic bundle builder for small-group beta testing.
 *
 * PRIVACY CONTRACT:
 * - Exported ONLY when the user explicitly invokes it (no auto-upload, no timers)
 * - Contains: system info, recent error/warn log lines, feedback queue counts
 * - NEVER contains: chat content, API keys, file paths with usernames, memory contents
 * - User reviews the file where it lands (workspace/output/) before choosing to share it
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const logger = require("../runtime/logger.js");
const { getPath } = require("../runtime/paths");
// [row 8.1 (vi)] External-input parsing goes through the labelled owner. The two
// JSON.parse sites here sat inside closures handed to _opt(), so their protection
// lived one function boundary away and the audit could not see it (guard read
// "unprotected non-clone JSON.parse reappeared"). parseExternalJson keeps the same
// failure mode (_opt still catches and returns the fallback) with a labelled message.
const { parseExternalJson } = require("../runtime/safe-json");
// FIX 2026-10-31 (AME batch112): the bundle write below used bare fs.writeFileSync
// straight onto the permanent output path. A crash/AV-lock mid-write left a TORN
// diagnostics JSON in a never-auto-cleaned dir (workspace/output/YYYY-MM). The
// user is later told to review/share that file (privacy contract). tmp+rename
// makes the reader see either the old (absent) or the complete new file only.
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

// Lines that must never appear in an exported bundle
const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/g, // OpenAI-style keys
  /djEw[A-Za-z0-9+/=]{8,}/g, // safeStorage ciphertext prefix
  /yoyfs1\|[A-Za-z0-9+/=]{8,}/g, // file-keyring blobs
  /Bearer\s+[A-Za-z0-9._-]{8,}/g, // bearer tokens
  /api[_-]?key["\s:=]+[^\s"']{8,}/gi, // api_key=... patterns
];
const SECRET_MASK = "[REDACTED]";

function maskSecrets(text) {
  let out = String(text || "");
  for (const re of SECRET_PATTERNS) out = out.replace(re, SECRET_MASK);
  return out;
}

const HOME = os.homedir?.() || "";

/** Replace the user's home path with ~ in any string. */
function maskHomePath(text) {
  if (!HOME) return text;
  return String(text || "")
    .split(HOME)
    .join("~");
}

/** Read the tail of main.log (bounded), masking secrets and home paths. */
function readRecentLogTail(logPath, maxLines = 200) {
  try {
    if (!fs.existsSync(logPath)) return { ok: false, note: "log file not found" };
    const raw = fs.readFileSync(logPath, "utf8");
    const lines = raw.split("\n").filter(Boolean).slice(-maxLines);
    return {
      ok: true,
      lines: lines.map((l) => maskHomePath(maskSecrets(l))),
    };
  } catch (e) {
    return { ok: false, note: `log read failed: ${e.message}` };
  }
}

// One bounded-log owner for every degradable lookup in this module (queue summary
// + export below). The queue once had a bare `catch {}` that discarded the reason.
const _opt = (label, fn, fallback = null) => {
  try {
    return fn();
  } catch (e) {
    logger.warn(`[diagnostics] ${label} unavailable: ${String((e && e.message) || e).slice(0, 200)}`);
    return fallback;
  }
};

// Distinguishes "the lookup failed" from a legitimately-parsed JSON `null`.
const _UNREADABLE = Symbol("diagnostics-unreadable");

/** Count pending/sent feedback reports without exposing their content. */
function feedbackQueueSummary(queuePath) {
  if (!queuePath || !fs.existsSync(queuePath)) return { pending: 0, sent: 0 };
  const q = _opt(
    "feedback queue",
    () => parseExternalJson(fs.readFileSync(queuePath, "utf8"), "diagnostics:feedback-queue"),
    _UNREADABLE,
  );
  if (q === _UNREADABLE) return { pending: -1, sent: -1, note: "queue unreadable" };
  return { pending: ((q && q.pending) || []).length, sent: ((q && q.sent) || []).length };
}

/**
 * Build and write a local diagnostic bundle (JSON) to the permanent output dir.
 * @param {object} opts
 * @param {string} opts.dataDir - YOY data directory
 * @param {string} [opts.trigger] - what prompted the export ("manual" | "diagnose")
 * @param {string[]} [opts.extraNotes] - optional user notes (masked)
 * @returns {object} { success, path, bytes } or { success:false, error }
 */
function exportLocalDiagnostics(opts = {}) {
  const dataDir = opts.dataDir || "";
  if (!dataDir) return { success: false, error: "No data directory configured" };

  const outDir = _opt("output path", () => getPath("outputDated", dataDir));
  if (!outDir) return { success: false, error: "Output path unavailable" };
  fs.mkdirSync(outDir, { recursive: true });

  const logPath = _opt("log path", () => getPath("logs", dataDir));
  const queuePath = _opt("queue path", () => getPath("betaQueue", dataDir));
  const appVersion = _opt(
    "package version",
    () => {
      const pkg = parseExternalJson(
        fs.readFileSync(path.join(__dirname, "../../package.json"), "utf8"),
        "diagnostics:package-version",
      );
      return pkg.version || "unknown";
    },
    "unknown",
  );

  const bundle = {
    kind: "yoy-local-diagnostics",
    version: 1,
    exported_at: new Date().toISOString(),
    trigger: opts.trigger || "manual",
    consent_notice:
      "This file was created only because the user requested a local diagnostics export. Nothing is uploaded automatically. Review before sharing.",
    system: {
      os: maskHomePath(`${os.type()} ${os.release()}`),
      platform: os.platform(),
      arch: os.arch(),
      app_version: appVersion,
      cpu_count: os.cpus().length,
      free_memory_mb: Math.round(os.freemem() / 1024 / 1024),
      process_uptime_minutes: Math.round(process.uptime() / 60),
    },
    recent_log_tail: readRecentLogTail(logPath ? path.join(logPath, "main.log") : null),
    feedback_queue: feedbackQueueSummary(queuePath),
    user_notes: (Array.isArray(opts.extraNotes) ? opts.extraNotes
      : opts.extraNotes == null || opts.extraNotes === "" ? []
      : [String(opts.extraNotes)]).map((n) => maskHomePath(maskSecrets(String(n)))),
    checksum: null, // filled below
  };

  const json = JSON.stringify(bundle, null, 2);
  bundle.checksum = crypto.createHash("sha256").update(json).digest("hex").substring(0, 16);

  const fname = `yoy-diagnostics-${Date.now()}.json`;
  const fpath = path.join(outDir, fname);
  const finalJson = JSON.stringify(bundle, null, 2);
  writeFileAtomicSync(fpath, finalJson, "utf8");

  logger.info(`[Diagnostics] Local bundle exported: ${maskHomePath(fpath)} (${finalJson.length} bytes)`);
  return { success: true, path: fpath, bytes: finalJson.length, filename: fname };
}

module.exports = { exportLocalDiagnostics, maskHomePath };
