/**
 * [AME v2 Wave 3.2] Ledger Audit — the three mechanical probes every sync
 * must run against an upstream-candidates ledger (Ivan's marooned-cure
 * audits #1–19 found: dangling hashes, incomplete file lists, stale paths).
 *
 * Input: a ledger markdown file whose rows reference cures as
 *   `<path> @<short-or-full-hash> [<paths…>]`
 * Probes per row:
 *   P1 hash reachability — commit exists in this repo AND is an ancestor of
 *      the reference branch (default: origin/main). A hash on a dead/dangling
 *      lane can never be ported — the marooned state.
 *   P2 file-list completeness — the paths the row claims the commit touches
 *      must ALL appear in `git show --stat` of that commit. Rows routinely
 *      under-listed (one row listed 1 of 3 files → porting by the row
 *      marooned 2/3 of the cure — audit #11).
 *   P3 path existence — every claimed path exists in the commit's tree.
 *
 * Pure functions over injected git runners (testable without a real repo).
 */

const { execFileSync } = require("child_process");

function _reachableFiles(git, hash, ref) {
  try {
    git(["cat-file", "-e", hash + "^{commit}"]);
    git(["merge-base", "--is-ancestor", hash, ref]);
    return git(["show", "--stat=", "--format=", "--name-only", hash]);
  } catch {
    return null;
  } // unreachable / dangling / git error
}

function _inTree(git, hash, p) {
  // [C-Eric B3 fix 2026-11-01] `git ls-tree <hash> -- <path>` exits 0 with
  // EMPTY output when the path does not exist in that tree — so the old
  // try/exit-code form returned true for every path and P3 could never fire
  // (real-path smoke: fabricated row with a ghost path scored 0 findings).
  // Existence = non-empty ls-tree output.
  try {
    const out = git(["ls-tree", hash, "--", p]);
    return String(out || "").trim().length > 0;
  } catch {
    return false;
  }
}

function _git(repoDir, args) {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// SECURITY NOTE (T2-BC-b4, Grace debt beat 2026-11-16): BOUNDED, not exploitable.
// security/detect-unsafe-regex flags the nested (?:[A-Za-z0-9_.-]+/)+ as unbounded nesting, but the
// inner class excludes '/', so every outer iteration must consume at least one '/'. The engine has
// exactly one way to split each starting position (inner run stops where the literal '/' begins),
// so the number of paths is bounded by the slash count = linear, not exponential. Measured on
// adversarial input (slash-dense path + a tail that can never satisfy the extension, i.e. total
// match failure = worst case): 0.02ms @4k, 0.06ms @16k, 0.24ms @64k, 0.97ms @256k chars — linear.
// Input is a claim path from the disease ledger (short, local), not attacker-nestable content.
// Documented suppression per debt spec option (b) (precedent #3109/#3112/#3114/#3126).
// eslint-disable-next-line security/detect-unsafe-regex
const PATH_SHAPE_RE = /^(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]*[A-Za-z0-9_-]\.[A-Za-z0-9]{1,8}$/;

/**
 * [W1110-A28] Strip a trailing `:line` / `:line-line` from a claim so
 * `src/x.js:123` (the disease-ledger key shape) is audited as `src/x.js`.
 */
function _normalizeClaim(p) {
  const m = /^(.+?):(?:\d+-\d+|\d+)$/.exec(p);
  return m ? m[1] : p;
}

/**
 * [W1110-A28] Is this backticked span actually a file path? Backticks in a
 * ledger row hold commands, refs and hashes too, and every one of them was
 * being handed to P2/P3 as a "claimed path" — a guaranteed false finding on a
 * clean row (real smoke: `git log` and `origin/main` both came out as claims).
 */
function _looksLikePath(p) {
  if (!p || /\s/.test(p)) return false;
  if (!p.includes("/")) return false;
  return PATH_SHAPE_RE.test(_normalizeClaim(p));
}

/**
 * [W1110-A28] Do two path strings name the same file? P2 originally compared
 * BASENAMES to tolerate rows that abbreviate `src/renderer/index.html` as
 * `renderer/index.html`. Basename equality also accepted a row naming the
 * WRONG DIRECTORY: `src/renderer/index.html` against a commit that only
 * touched `src/main/index.html` scored clean (real smoke: findings 0,
 * cleanRows 1) — a silent false negative on exactly the marooning P2 exists
 * to catch. Tolerance now requires a path-boundary suffix match: abbreviated
 * paths still pass, wrong directories do not.
 */
function _pathMatches(committed, claimed) {
  return committed === claimed || committed.endsWith("/" + claimed) || claimed.endsWith("/" + committed);
}

/**
 * Parse ledger rows: returns [{line, hash, paths[]}].
 * Row grammar (tolerant): anything with @<hex≥7> plus backtick/plain paths.
 */
function parseLedgerRows(md) {
  const rows = [];
  const lines = String(md || "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hashMatch = line.match(/@([0-9a-f]{7,40})\b/);
    if (!hashMatch) continue;
    const paths = [];
    const pathRe = /`([^`]+)`|(?:^|[\s(|])(src\/[A-Za-z0-9_./-]+\.[a-z]{2,3})/g;
    let m;
    while ((m = pathRe.exec(line))) {
      const p = (m[1] || m[2] || "").trim();
      if (!p) continue;
      // Backticked spans are only claims when they are path-shaped (see
      // _looksLikePath); bare `src/…` spans are path-shaped by construction.
      if (m[1] != null && !_looksLikePath(p)) continue;
      if (p.startsWith("@") || /^\d+$/.test(p)) continue;
      paths.push(_normalizeClaim(p));
    }
    rows.push({ line: i + 1, hash: hashMatch[1], paths: [...new Set(paths)] });
  }
  return rows;
}

/**
 * @param {object} opts
 * @param {string} opts.repoDir
 * @param {string} [opts.referenceBranch=origin/main]
 * @param {string} opts.ledgerMarkdown
 * @param {function} [opts.git] injectable git runner (tests)
 * @returns {{rows: number, findings: [{line, hash, probe, problem, detail}], cleanRows: number}}
 */
function auditLedger(opts = {}) {
  const repoDir = opts.repoDir;
  const ref = opts.referenceBranch || "origin/main";
  const git = opts.git || ((args) => _git(repoDir, args));
  const rows = parseLedgerRows(opts.ledgerMarkdown || "");
  const findings = [];
  let cleanRows = 0;

  for (const row of rows) {
    let rowClean = true;

    // P1: reachability (probe returns null on any git failure)
    const stat = _reachableFiles(git, row.hash, ref);
    if (!stat) {
      findings.push({
        line: row.line,
        hash: row.hash,
        probe: "P1-reachability",
        problem: "dangling-or-unreachable",
        detail: "cat-file/merge-base/show failed (see repo git log)",
      });
      rowClean = false;
      continue;
    }

    const committedFiles = stat
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    // P2: claimed paths must appear in the commit's file list
    for (const p of row.paths) {
      if (!committedFiles.some((cf) => _pathMatches(cf, p))) {
        findings.push({
          line: row.line,
          hash: row.hash,
          probe: "P2-file-list",
          problem: "claimed-path-not-in-commit",
          detail: `${p} not in ${row.hash.slice(0, 9)} (commit touches: ${committedFiles.slice(0, 4).join(", ")}${committedFiles.length > 4 ? " …" : ""})`,
        });
        rowClean = false;
      }
    }

    // P3: claimed paths exist in the commit's tree (a path that exists in the
    // commit but was renamed since = stale row)
    for (const p of row.paths) {
      if (!_inTree(git, row.hash, p)) {
        findings.push({
          line: row.line,
          hash: row.hash,
          probe: "P3-tree-existence",
          problem: "path-not-in-tree",
          detail: p,
        });
        rowClean = false;
      }
    }

    if (rowClean) cleanRows++;
  }
  return { rows: rows.length, findings, cleanRows };
}

module.exports = { auditLedger, parseLedgerRows };
