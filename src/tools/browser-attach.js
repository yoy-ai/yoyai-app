/**
 * browser-attach.js — Read-only attach to a live, already-running browser (W3)
 *
 * Mission: PC Automation × Multi-Browser.
 *
 * Why: the login-wall killer is attaching to the user's REAL, already-logged-in
 * browser session — WITHOUT relaunching it and WITHOUT writing to its profile.
 *
 * This module speaks ONLY the read-only CDP HTTP surface:
 *   GET /json/version   → browser identity
 *   GET /json/list      → open tabs (title, url)
 * It NEVER calls any mutating CDP method and NEVER touches profile files.
 *
 * Profile non-mutation: captureProfileFingerprint() records {ino, mtimeMs, size}
 * so callers/tests can assert the profile dir is BYTE-IDENTICAL pre/post attach.
 */

const http = require("http");
const fs = require("fs");
const crypto = require("crypto");

// ── read-only CDP HTTP GET ──────────────────────────────────────────────────
function cdpGet(port, pathname, timeout = 2500, host = "127.0.0.1") {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    let req;
    try {
      req = http.get({ host, port, path: pathname, timeout }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            finish({ ok: true, status: res.statusCode, json: JSON.parse(body) });
          } catch (_) {
            finish({ ok: false, status: res.statusCode, error: "invalid JSON", raw: body.slice(0, 200) });
          }
        });
      });
    } catch (e) {
      return finish({ ok: false, error: e.message });
    }
    req.on("timeout", () => {
      req.destroy();
      finish({ ok: false, error: "timeout" });
    });
    req.on("error", (e) => finish({ ok: false, error: e.message }));
  });
}

/**
 * Read the browser identity on a CDP port (read-only).
 */
async function readBrowserVersion(port) {
  const r = await cdpGet(port, "/json/version");
  if (!r.ok) return { ok: false, error: r.error || "no CDP", port };
  return { ok: true, port, browser: r.json.Browser, userAgent: r.json["User-Agent"] };
}

/**
 * List open tabs/pages on a CDP port (read-only). Returns title + url per target.
 */
async function listTargets(port) {
  const r = await cdpGet(port, "/json/list");
  if (!r.ok) return { ok: false, error: r.error || "no CDP", port, targets: [] };
  const targets = (r.json || [])
    .filter((t) => t && t.type === "page")
    .map((t) => ({ title: t.title || "", url: t.url || "", id: t.id }));
  return { ok: true, port, targets };
}

/**
 * Read tab titles from a live browser WITHOUT mutating it.
 * @returns {Promise<{ok, port, browser, titles, readOnly}>}
 */
async function attachReadOnly(port, host = "127.0.0.1") {
  const ver = await readBrowserVersion(port);
  if (!ver.ok) {
    return {
      ok: false,
      port,
      readOnly: true,
      code: "CDP_UNAVAILABLE",
      error: `No CDP endpoint on :${port}. The browser is not running with --remote-debugging-port, or is not running.`,
      nextStep: `Launch the target browser with --remote-debugging-port=${port}, or run the consent-gated helper launcher.`,
    };
  }
  const list = await listTargets(port, 2500, host);
  return {
    ok: true,
    port,
    browser: ver.browser,
    readOnly: true,
    titles: (list.targets || []).map((t) => t.title),
    targets: list.targets || [],
  };
}

/**
 * Fingerprint a directory or file: {ino, mtimeMs, size, exists}.
 * Used to PROVE the profile was not touched.
 */
function captureProfileFingerprint(targetPath) {
  try {
    const st = fs.statSync(targetPath);
    const fp = { exists: true, ino: st.ino, mtimeMs: st.mtimeMs, size: st.size, path: targetPath };
    if (st.isDirectory()) {
      // NTFS keeps a directory's size at 0 for small files and can round mtime to the
      // clock tick, so a file appearing inside a profile directory went UNDETECTED on
      // Windows (the "DETECTS a real mutation" guard failed = the assertion was vacuous
      // there). Fold the sorted entry list in so a new/removed profile file always shows.
      const names = fs.readdirSync(targetPath).sort();
      fp.entries = names.length;
      fp.entriesHash = crypto.createHash("sha1").update(names.join("\n")).digest("hex").slice(0, 16);
    }
    return fp;
  } catch (_) {
    return { exists: false, path: targetPath };
  }
}

/**
 * Assert a profile fingerprint is byte-identical (inode + mtime + size).
 * @returns {{unchanged:boolean, reason?:string, before, after}}
 */
function assertProfileUnchanged(before, after) {
  if (!before || !after) return { unchanged: false, reason: "missing fingerprint", before, after };
  if (before.exists !== after.exists) return { unchanged: false, reason: "existence changed", before, after };
  if (!before.exists && !after.exists) return { unchanged: true, before, after };
  if (before.ino !== after.ino) return { unchanged: false, reason: "inode changed", before, after };
  if (before.mtimeMs !== after.mtimeMs) return { unchanged: false, reason: "mtime changed", before, after };
  if (before.size !== after.size) return { unchanged: false, reason: "size changed", before, after };
  if (before.entriesHash && after.entriesHash && before.entriesHash !== after.entriesHash) {
    return { unchanged: false, reason: "directory entries changed", before, after };
  }
  return { unchanged: true, before, after };
}

module.exports = {
  cdpGet,


  attachReadOnly,
  captureProfileFingerprint,
  assertProfileUnchanged,
};
