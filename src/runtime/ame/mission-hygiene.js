/**
 * [AME v2 Wave 3.6] Mission Hygiene — 目錄 lint.
 *
 * Fay's `Faw` twin directory, sprawling 23 dirs with no structure: this
 * linter reports naming violations, near-duplicate directory names (the
 * typo-twin class), mission dirs missing mission.json, and empty zombie
 * dirs. Report-only — never mutates.
 *
 * [W1110-A33] Two report-integrity fixes, both observed on real census:
 *  1. TWIN NOISE — a raw edit-distance test on the whole name flags every
 *     SEQUENTIAL sibling, because AME mission dirs are numbered by
 *     construction (`m-001`, `m-002`, `wave-2`). 30 numbered missions
 *     produced 435 `possible-twin` lines, burying the Fay/Faw class this
 *     rule exists to catch. Names that differ ONLY in their digits are a
 *     sequence, not a misspelling, and are no longer reported.
 *  2. `clean` CONTRADICTED `findings` — `clean` was incremented inside the
 *     per-dir loop, i.e. BEFORE twin pairs were computed, so one report
 *     could honestly say "7 dirs, 7 clean" and list 5 findings at the same
 *     time. `clean` now means what the docstring always claimed: dirs with
 *     zero findings, counted after every rule has run.
 */

const fs = require("fs");
const path = require("path");

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

function levenshtein(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** Digits folded to `#` — equal forms mean "same name, different number". */
function digitsNormalized(s) {
  return s.replace(/\d+/g, "#");
}

/**
 * @param {string} missionsDir
 * @returns {{dirs: number, findings: [{dir, problem, detail}], clean: number}}
 */
function lintMissionsDir(missionsDir) {
  const out = { dirs: 0, findings: [], clean: 0 };
  let entries = [];
  try { entries = fs.readdirSync(missionsDir, { withFileTypes: true }); } catch { return out; }
  const names = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  out.dirs = names.length;
  const flagged = new Set();

  for (const name of names) {
    const dir = path.join(missionsDir, name);
    let problems = 0;
    if (!NAME_RE.test(name)) {
      out.findings.push({ dir: name, problem: "naming", detail: "must match ^[a-z0-9][a-z0-9-]*$ (no typos/case tricks)" });
      problems++;
    }
    const hasLedger = fs.existsSync(path.join(dir, "mission.json"));
    const files = (() => { try { return fs.readdirSync(dir); } catch { return []; } })();
    if (!hasLedger && files.length === 0) {
      out.findings.push({ dir: name, problem: "zombie-empty", detail: "empty dir — remove" });
      problems++;
    } else if (!hasLedger) {
      out.findings.push({ dir: name, problem: "missing-ledger", detail: "no mission.json (orphan or broken create)" });
      problems++;
    }
    if (problems > 0) flagged.add(name);
  }

  // typo twins (Faw vs Fay class): same dir prefix, distance ≤2, both exist
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i], b = names[j];
      // [W1110-A33] The shared stem must carry identity: a 1–2 char stem is a
      // namespace prefix, not a mission name. Without this, every `m-*` dir
      // pairs with every other `m-*` dir (observed: `m-good ↔ m-orphan`).
      const stemA = a.replace(/-[a-z0-9]+$/, ""), stemB = b.replace(/-[a-z0-9]+$/, "");
      const sameStem = stemA === stemB && stemA.length >= 3 && a !== b;
      const nearName = levenshtein(a, b) <= 2 && a !== b;
      if (!sameStem && !nearName) continue;
      // [W1110-A33] sequential siblings (m-001 ↔ m-002) are a numbering
      // convention, not a typo split of one mission — never report them.
      if (digitsNormalized(a) === digitsNormalized(b)) continue;
      out.findings.push({ dir: `${a} ↔ ${b}`, problem: "possible-twin", detail: "near-duplicate names — verify not a typo split of one mission" });
      flagged.add(a);
      flagged.add(b);
    }
  }

  // [W1110-A33] `clean` = dirs with ZERO findings, computed after all rules.
  out.clean = Math.max(0, out.dirs - flagged.size);
  return out;
}

module.exports = { lintMissionsDir };
