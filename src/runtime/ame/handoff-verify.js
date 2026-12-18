/**
 * [AME v2 Wave 3.7] Handoff Verify — 交接防腐.
 *
 * Hugo's handoff rotted SIX times in a row: successors opened stale knife
 * coordinates, dead paths (src/agent.js vs src/runtime/sdk/agent.js), or
 * already-completed work. The cure: a handoff carries VERIFIABLE FACTS
 * (target file bytes/lines + repo HEAD), and the successor's FIRST action
 * is verifyHandoff() — trust bytes, never prose.
 */

const fs = require("fs");
const { execFileSync } = require("child_process");

/**
 * @param {object} h the handoff facts
 * @param {string} h.repoDir
 * @param {string} [h.targetFile] relative path — verified size + line count
 * @param {number} [h.expectedBytes]
 * @param {number} [h.expectedLines]
 * @param {string} [h.expectedHead] commit hash the handoff was written against
 * @param {boolean} [h.headMustMatch] default true when expectedHead given:
 *        mismatch = FAIL (the tree moved; re-RECON before touching anything)
 * @param {object} [opts] {git} injectable runner
 * @returns {{ok: boolean, checks: [{name, pass, detail}], summary: string}}
 */
function _gitHead(git) {
  try {
    return git(["rev-parse", "HEAD"]).trim();
  } catch (e) {
    return "GIT-FAILED: " + String(e.message).slice(0, 80);
  }
}

function _statOrNull(abs) {
  try {
    return fs.statSync(abs);
  } catch {
    return null;
  } // absent = stale handoff path
}

function _lineCount(abs) {
  try {
    return fs.readFileSync(abs, "utf8").split("\n").length;
  } catch {
    return -1;
  }
}

function verifyHandoff(h = {}, opts = {}) {
  const git =
    opts.git ||
    ((args) => execFileSync("git", args, { cwd: h.repoDir, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }));
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass, detail });

  if (h.repoDir && h.expectedHead) {
    const head = _gitHead(git);
    if (head.startsWith("GIT-FAILED")) {
      add("head", false, head);
    } else if (h.headMustMatch === false) {
      add("head", true, `HEAD ${head.slice(0, 9)} (handoff ${h.expectedHead.slice(0, 9)}; drift allowed)`);
    } else if (head.startsWith(h.expectedHead)) {
      add("head", true, `HEAD ${head.slice(0, 9)} matches handoff`);
    } else {
      add(
        "head",
        false,
        `HEAD moved: ${head.slice(0, 9)} ≠ handoff ${h.expectedHead.slice(0, 9)} — re-RECON before any edit`,
      );
    }
  }

  if (h.targetFile) {
    const abs = h.targetFile.startsWith("/") ? h.targetFile : `${(h.repoDir || "").replace(/\/$/, "")}/${h.targetFile}`;
    const st = _statOrNull(abs);
    if (!st) {
      add("file-exists", false, `${abs} — handoff path is STALE (the C385 src/agent.js class)`);
    } else {
      add("file-exists", true, abs);
      if (typeof h.expectedBytes === "number") {
        add("bytes", st.size === h.expectedBytes, `${st.size}B actual vs ${h.expectedBytes}B claimed`);
      }
      if (typeof h.expectedLines === "number") {
        const lines = _lineCount(abs); // split-count (wc -l differs by 1 — C386 lesson)
        add("lines", lines === h.expectedLines, `${lines}L actual vs ${h.expectedLines}L claimed (split-count)`);
      }
    }
  }

  const ok = checks.every((c) => c.pass);
  const failed = checks.filter((c) => !c.pass);
  return {
    ok,
    checks,
    summary: ok
      ? "handoff verified — proceed"
      : `HANDOFF ROTTED (${failed.map((c) => c.name).join(", ")}) — re-RECON, do NOT trust the prose`,
  };
}

module.exports = { verifyHandoff };
