/**
 * [2026-12-05] Which registry file is "the bundled source"?
 *
 * RegistryClient used to answer by directory order, with the agent-writable workspace copies FIRST. Every HQ agent
 * keeps a workspace/ai-model-registry.json (5.9.12) while the app ships 5.9.15, so the stale copy became the source:
 * builds came from it AND the anti-downgrade guard compared against it. A merged registry update could never land.
 *
 * Rule: the shipped registry is the floor. A workspace copy wins only when its version is genuinely NEWER.
 * Pure so it can be pinned.
 */
"use strict";

function parseVer(v) {
  const m = String(v || "").match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isNewer(aV, bV) {
  const a = parseVer(aV);
  const b = parseVer(bV);
  if (!a) return false; // unparsable candidate never wins on version
  if (!b) return true;
  if (a[0] !== b[0]) return a[0] > b[0];
  if (a[1] !== b[1]) return a[1] > b[1];
  return a[2] > b[2];
}

/**
 * @param {Array<{path:string, version:string|null, kind:"shipped"|"workspace"}>} candidates in preference order
 *        within the same version (shipped first by the caller)
 * @returns {{winner:object|null, ignored:Array<object>, reason:string}}
 */
function pickNewestSource(candidates) {
  const list = (candidates || []).filter((c) => c && c.path);
  if (!list.length) return { winner: null, ignored: [], reason: "none-found" };
  let winner = list[0];
  const ignored = [];
  for (const cand of list.slice(1)) {
    if (isNewer(cand.version, winner.version)) {
      ignored.push(winner);
      winner = cand;
    } else {
      ignored.push(cand);
    }
  }
  const reason = ignored.length
    ? "newest-wins: " +
      winner.kind +
      " " +
      (winner.version || "?") +
      " beat " +
      ignored.map((i) => `${i.kind} ${i.version || "?"}`).join(", ")
    : "single-candidate";
  return { winner, ignored, reason };
}

module.exports = { pickNewestSource, isNewer, parseVer };
