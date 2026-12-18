#!/usr/bin/env node
/**
 * live-blob-lineage.js — W199
 *
 * QUESTION THIS ANSWERS (and nothing else):
 *   For each asset the phone actually downloads, does its EXACT byte content
 *   exist in this repository's history — i.e. was this artifact ever committed,
 *   or was it uploaded from a working tree that git has never seen?
 *
 * WHY IT EXISTS (W198 proved it by hand, once)
 *   W198 measured live 2026-10-27T03:29Z:
 *       live sw.js   gitblob 159ca1a15526 -> NOT_IN_GIT_AT_ALL
 *       live chat.js gitblob aecb867f35d0 -> NOT_IN_GIT_AT_ALL
 *       live strings.js (control)          -> IN_OBJECT_DB
 *   Two of the three assets the phone runs are content that no commit has ever
 *   contained, and the working tree that produced them is gone. That was a
 *   hand-run derivation: `git hash-object` + `git cat-file -e`, typed twice.
 *   A one-off measurement is not a gate. After C9 deploys, nobody re-runs a
 *   hand derivation — so the property that would catch the NEXT out-of-band
 *   upload is the property that goes unmeasured. This probe makes it a gate:
 *
 *     node scripts/chat-link-rig/live-blob-lineage.js --dir=<live capture>
 *
 *   It is the fourth deploy-acceptance gate. The other three (stamp-provenance,
 *   sw-convergence, live-diag-audit) all compare NUMBERS; this one compares
 *   BYTES against git's own object store, which is the only oracle that can say
 *   "this exact content was committed" rather than "these ids agree".
 *
 * THREE DISTINCT FAILURES, because they mean different things
 *   COMMITTED          the blob is in the object DB AND reachable from a commit
 *                      => the artifact is reproducible from history
 *   UNCOMMITTED_UPLOAD the blob is in the object DB but NO commit reaches it
 *                      => dangling: written by `hash-object -w`, or left behind
 *                         by a stash/reset. It was never part of the product.
 *   OUT_OF_BAND        the blob is not in the object DB at all
 *                      => served from a filesystem that never committed it.
 *                         This is the Sept-21-style failure: the server and the
 *                         repository are not describing the same software, and
 *                         no amount of id comparison can detect it.
 *
 * CONTROLS (a test that can only say "bad" is not a test)
 *   W198's discipline: prove the method can find something before believing it
 *   when it finds nothing. Two controls run every invocation.
 *     positive  a path known to be committed (HEAD:package.json) must resolve
 *               to a blob that is found AND reachable
 *     negative  a random 40-hex id must NOT be found
 *   If either control misbehaves, the verdict is UNMEASURABLE — never a pass.
 *
 * VERDICT / EXIT (three-valued, W194 discipline)
 *   LINEAGE_COMMITTED  exit 0 — every required live asset is committed content
 *   UNCOMMITTED_UPLOAD exit 1 — at least one asset is a dangling blob
 *   OUT_OF_BAND        exit 1 — at least one asset is unknown to git entirely
 *   UNMEASURABLE       exit 2 — missing asset, git unavailable, control failure,
 *                               or the pure-JS sha1 disagrees with git
 *
 * `--allow-uncommitted` changes the exit code of UNCOMMITTED_UPLOAD only. It
 * never touches the verdict, and it never downgrades OUT_OF_BAND.
 *
 * SCOPE / doesNotProve
 *   - Does not prove the committed content is the RIGHT content, only that it is
 *     some commit's content. Correctness of the build is stamp-provenance's job.
 *   - Does not say when or by whom an out-of-band upload happened (no snapshot
 *     of the uploading filesystem survives).
 *   - Reachability is evaluated against `git log --all`, i.e. refs only.
 *     A commit reachable solely from a reflog or a dangling commit is treated as
 *     not committed — conservative, and it matches "is this in the product".
 *   - Assumes the server serves bytes identical to what was uploaded. A CDN
 *     transform surfaces as OUT_OF_BAND, which is a conservative failure.
 *   - The repo argument must point at the repository that is supposed to have
 *     produced the deployment. Pointing it at the wrong repo yields OUT_OF_BAND.
 *
 * Usage:
 *   node scripts/chat-link-rig/live-blob-lineage.js --dir=<live capture>
 *   node scripts/chat-link-rig/live-blob-lineage.js --dir=. --repo=/path/to/repo
 *   node scripts/chat-link-rig/live-blob-lineage.js --dir=. --json
 *   node scripts/chat-link-rig/live-blob-lineage.js --dir=. --allow-uncommitted
 */

"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const REQUIRED = ["sw.js", "chat.js", "strings.js"];
const OPTIONAL = ["shell.html", "index.html", "buildid.txt"];

const EXIT = {
  LINEAGE_COMMITTED: 0,
  UNCOMMITTED_UPLOAD: 1,
  OUT_OF_BAND: 1,
  UNMEASURABLE: 2,
};

/** Worst-first total order. Higher = worse. */
const SEVERITY = { COMMITTED: 0, UNCOMMITTED_UPLOAD: 1, OUT_OF_BAND: 2 };

/**
 * The git blob id of a byte string: sha1("blob <byteLen>\0" + bytes).
 *
 * Computed in pure JS so it is unit-testable without a repository, and
 * cross-checked against `git hash-object --stdin --no-filters` at run time.
 * Two independent implementations that must agree is the point: if either
 * drifts, the CLI returns UNMEASURABLE rather than a confident wrong answer.
 */
function gitBlobSha(bytes) {
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes == null ? "" : String(bytes), "utf8");
  const h = crypto.createHash("sha1");
  h.update(Buffer.from(`blob ${buf.length}\u0000`, "utf8"));
  h.update(buf);
  return h.digest("hex");
}

/** Per-asset status from the two observable facts. Never invents a third state. */
function classifyAsset(asset) {
  const a = asset || {};
  if (!a.found) return "OUT_OF_BAND";
  return a.reachable ? "COMMITTED" : "UNCOMMITTED_UPLOAD";
}

function worseOf(a, b) {
  const sa = SEVERITY[a];
  const sb = SEVERITY[b];
  if (sa === undefined) return b;
  if (sb === undefined) return a;
  return sb > sa ? b : a;
}

function verdictForWorst(worst) {
  if (worst === "COMMITTED") return "LINEAGE_COMMITTED";
  if (worst === "OUT_OF_BAND") return "OUT_OF_BAND";
  if (worst === "UNCOMMITTED_UPLOAD") return "UNCOMMITTED_UPLOAD";
  return "UNMEASURABLE"; // unknown status is never a pass
}

function exitFor(verdict, { allowUncommitted = false } = {}) {
  const base = EXIT[verdict];
  if (base === undefined) return EXIT.UNMEASURABLE;
  if (verdict === "UNCOMMITTED_UPLOAD" && allowUncommitted) return 0;
  return base;
}

/**
 * Pure evaluation. Inputs are already-measured facts, so every branch below is
 * unit-testable without touching git.
 *
 *   assets  [{ name, found, reachable }]
 *   control { positiveOk, negativeOk }
 *   methodAgrees  pure sha1 === `git hash-object`
 *   missing       required asset names that could not be read
 */
function evaluateLineage({
  assets = [],
  control = null,
  methodAgrees = true,
  missing = [],
} = {}) {
  // Measured fields (bytes / sha256 / blob) must survive into the report: the
  // blob id IS the evidence, and a report that hides it cannot be audited.
  const rows = (Array.isArray(assets) ? assets : []).map((a) => {
    const row = Object.assign({}, a, {
      name: a && a.name ? a.name : "(unnamed)",
      found: !!(a && a.found),
      reachable: !!(a && a.reachable),
      // Unscored = contextual sibling. Reported, never allowed to move the
      // verdict (mission invariant: sibling artifacts are evidence, not judges).
      scored: !(a && a.scored === false),
    });
    row.status = classifyAsset(row);
    return row;
  });

  const scored = rows.filter((r) => r.scored);

  const unmeasurable = [];
  if (missing.length > 0)
    unmeasurable.push(`required asset(s) not readable: ${missing.join(", ")}`);
  if (scored.length === 0) unmeasurable.push("no scored asset measured");
  if (methodAgrees !== true)
    unmeasurable.push(
      "pure sha1 disagrees with `git hash-object` — hash method untrusted",
    );
  if (!control || control.positiveOk !== true)
    unmeasurable.push(
      "positive control failed: a path known to be committed was not found in history",
    );
  if (!control || control.negativeOk !== true)
    unmeasurable.push(
      "negative control failed: a blob that cannot exist was reported present",
    );

  if (unmeasurable.length > 0) {
    return {
      verdict: "UNMEASURABLE",
      exitCode: EXIT.UNMEASURABLE,
      worst: null,
      rows,
      unmeasurable,
    };
  }

  const worst = scored.reduce((acc, r) => worseOf(acc, r.status), "COMMITTED");
  const verdict = verdictForWorst(worst);
  return { verdict, exitCode: exitFor(verdict), worst, rows, unmeasurable: [] };
}

/** Read a capture directory. Missing files become null, never ''. */
function loadDir(dir) {
  const read = (f) => {
    try {
      return fs.readFileSync(path.join(dir, f));
    } catch (_) {
      return null;
    }
  };
  const files = {};
  for (const f of REQUIRED.concat(OPTIONAL)) files[f] = read(f);
  return {
    dir,
    missing: REQUIRED.filter((f) => files[f] === null),
    files,
  };
}

function makeGit(repo) {
  const run = (args, input) =>
    execFileSync("git", args, {
      cwd: repo,
      input,
      maxBuffer: 1 << 28,
      stdio: ["pipe", "pipe", "pipe"],
    })
      .toString("utf8")
      .trim();

  /** true if the object exists in the object DB (reachable or dangling). */
  const exists = (sha) => {
    try {
      run(["cat-file", "-e", sha]);
      return true;
    } catch (_) {
      return false;
    }
  };

  /** true if some commit reachable from a ref contains exactly this blob. */
  const reachable = (sha) => {
    try {
      const out = run([
        "log",
        "--all",
        "--find-object",
        sha,
        "--format=%H",
        "-n",
        "1",
      ]);
      return out.length > 0;
    } catch (_) {
      // Old git without --find-object: fall back to listing all reachable objects.
      try {
        const out = run(["rev-list", "--all", "--objects"]);
        return out.split("\n").some((line) => line.split(" ")[0] === sha);
      } catch (_e) {
        return null; // unknown, not false
      }
    }
  };

  const hashObject = (bytes) =>
    run(["hash-object", "--stdin", "--no-filters"], bytes);

  return { run, exists, reachable, hashObject };
}

function runControls(git) {
  const control = {
    positiveOk: false,
    negativeOk: false,
    positiveDetail: null,
    negativeDetail: null,
  };

  try {
    const headBlob = git.run(["rev-parse", "HEAD:package.json"]);
    control.positiveDetail = {
      blob: headBlob,
      found: git.exists(headBlob),
      reachable: git.reachable(headBlob),
    };
    control.positiveOk =
      control.positiveDetail.found === true &&
      control.positiveDetail.reachable === true;
  } catch (e) {
    control.positiveDetail = {
      error: String(e && e.message ? e.message : e).slice(0, 200),
    };
  }

  const impossible = crypto.randomBytes(20).toString("hex");
  control.negativeDetail = { blob: impossible, found: git.exists(impossible) };
  control.negativeOk = control.negativeDetail.found === false;

  return control;
}

function measure(repo, dir) {
  const capture = loadDir(dir);
  let git;
  try {
    git = makeGit(repo);
    git.run(["rev-parse", "--git-dir"]);
  } catch (e) {
    return {
      repo,
      dir,
      verdict: "UNMEASURABLE",
      exitCode: EXIT.UNMEASURABLE,
      rows: [],
      unmeasurable: [
        `not a git repository (or git unavailable): ${String(e && e.message ? e.message : e).slice(0, 120)}`,
      ],
      control: null,
      missing: capture.missing,
    };
  }

  const control = runControls(git);

  const assets = [];
  let methodAgrees = true;
  for (const name of REQUIRED.concat(OPTIONAL)) {
    const buf = capture.files[name];
    if (buf === null) continue;
    const sha = gitBlobSha(buf);
    let gitSha = null;
    try {
      gitSha = git.hashObject(buf);
    } catch (_) {
      gitSha = null;
    }
    if (gitSha !== sha) methodAgrees = false;

    const found = git.exists(sha);
    const reach = found ? git.reachable(sha) : false;
    if (reach === null) {
      // Could not evaluate reachability. Treat as unmeasurable, not as absent.
      return {
        repo,
        dir,
        verdict: "UNMEASURABLE",
        exitCode: EXIT.UNMEASURABLE,
        rows: assets,
        unmeasurable: [`reachability of ${name} could not be evaluated`],
        control,
        missing: capture.missing,
      };
    }
    assets.push({
      name,
      bytes: buf.length,
      sha256: crypto
        .createHash("sha256")
        .update(buf)
        .digest("hex")
        .slice(0, 12),
      blob: sha,
      found,
      reachable: reach,
      gitAgrees: gitSha === sha,
      // Only the three the phone runs every session decide the verdict.
      // shell/buildid are context: W198's "siblings report, never score".
      scored: REQUIRED.includes(name),
    });
  }

  const result = evaluateLineage({
    assets,
    control,
    methodAgrees,
    missing: capture.missing,
  });
  return Object.assign(
    { repo, dir, control, missing: capture.missing },
    result,
  );
}

function printReport(r) {
  const lines = [];
  lines.push("live-blob-lineage — does the served content exist in git?");
  lines.push(`repo: ${r.repo}`);
  lines.push(`dir : ${r.dir}`);
  lines.push("");
  lines.push(
    "asset        bytes   sha256        blob          inDB  reachable  scope  status",
  );
  for (const a of r.rows) {
    lines.push(
      [
        a.name.padEnd(12),
        String(a.bytes == null ? "-" : a.bytes).padStart(7),
        String(a.sha256 || "-").padEnd(13),
        String(a.blob || "-").padEnd(13),
        (a.found ? "yes" : "NO").padEnd(5),
        (a.reachable ? "yes" : "NO").padEnd(10),
        (a.scored ? "GATE" : "info").padEnd(6),
        a.status,
      ].join(" "),
    );
  }
  if (r.control) {
    lines.push("");
    lines.push(
      `control positive: ${r.control.positiveOk ? "OK" : "FAILED"} ${JSON.stringify(r.control.positiveDetail)}`,
    );
    lines.push(
      `control negative: ${r.control.negativeOk ? "OK" : "FAILED"} ${JSON.stringify(r.control.negativeDetail)}`,
    );
  }
  if (r.unmeasurable && r.unmeasurable.length > 0) {
    lines.push("");
    for (const u of r.unmeasurable) lines.push(`UNMEASURABLE: ${u}`);
  }
  lines.push("");
  lines.push(`VERDICT ${r.verdict} exit=${r.exitCode}`);
  return lines.join("\n");
}

function main(argv) {
  const args = {
    dir: null,
    repo: process.cwd(),
    json: false,
    allowUncommitted: false,
  };
  for (const a of argv.slice(2)) {
    if (a.startsWith("--dir=")) args.dir = a.slice(6);
    else if (a.startsWith("--repo=")) args.repo = a.slice(7);
    else if (a === "--json") args.json = true;
    else if (a === "--allow-uncommitted") args.allowUncommitted = true;
    else if (a === "--help" || a === "-h") {
      console.log(
        "usage: live-blob-lineage.js --dir=<live capture> [--repo=<git repo>] [--json] [--allow-uncommitted]",
      );
      return 0;
    }
  }
  if (!args.dir) {
    console.error("live-blob-lineage: --dir=<live capture> is required");
    return EXIT.UNMEASURABLE;
  }

  const result = measure(path.resolve(args.repo), path.resolve(args.dir));
  const withFlag = Object.assign({}, result, {
    exitCode: exitFor(result.verdict, {
      allowUncommitted: args.allowUncommitted,
    }),
  });

  if (args.json) console.log(JSON.stringify(withFlag, null, 2));
  else console.log(printReport(withFlag));
  return withFlag.exitCode;
}

module.exports = {
  REQUIRED,
  OPTIONAL,
  EXIT,
  SEVERITY,
  gitBlobSha,
  classifyAsset,
  worseOf,
  verdictForWorst,
  exitFor,
  evaluateLineage,
  loadDir,
  measure,
};

if (require.main === module) process.exit(main(process.argv));
