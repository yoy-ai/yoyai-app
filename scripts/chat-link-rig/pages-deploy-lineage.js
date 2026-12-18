#!/usr/bin/env node
/**
 * pages-deploy-lineage.js — W200 (the FIFTH deploy gate)
 *
 * WHY THIS EXISTS
 * ---------------
 * Four gates already exist and all of them were green-ish in some configuration:
 *   stamp-provenance  — can the stamp be derived from the bytes?      (W198)
 *   sw-convergence    — can the phone ever converge on the new SW?    (W197)
 *   live-diag-audit   — does the shipped diag card work?              (W196)
 *   live-blob-lineage — were the served bytes ever committed?         (W199)
 *
 * None of them asked the question Cloudflare Pages *itself* answers:
 *
 *     "your deployment record says commit X — do the bytes you served
 *      actually equal the bytes of commit X?"
 *
 * Measured live 2026-10-27 (project yoy-chat, account e8e49705…):
 *   • deployment 4c2611cb  created 2026-10-26T22:51:09Z  source commit 0bc2010
 *   • deployment b3ff069d  created 2026-10-26T22:48:41Z  source commit 0bc2010
 *   • deployment 0c5141c0  created 2026-10-26T22:35:52Z  source commit 0bc2010
 *   • deployment 888e0480  created 2026-10-26T22:33:56Z  source commit 0bc2010
 *   ⇒ SAME recorded commit, TWO different served sw.js:
 *         c508ad224515 (0c5141c0)  vs  182ed32f155e (4c2611cb, = what phones get now)
 *   ⇒ commit 0bc2010's own tree has deploy/chat-web/sw.js = 6,274 B / 77a8722d35b0
 *      while the deployment served 17,097 B / 182ed32f155e.
 *
 * So the Pages "Source" column is the *uploader's git HEAD label*, not the
 * provenance of the uploaded content. A deploy run from a dirty working tree
 * stamps a clean commit hash onto bytes that commit never contained.
 *
 * That is a different failure from W199's ("not in git at all"). Here the
 * deployment is *self-contradictory*: its own metadata is falsifiable by
 * fetching its own immutable snapshot URL — and no git access is needed to
 * prove it (see detectLabelCollisions, the server-side-only proof).
 *
 * TERMINAL VERDICTS (three-valued, worst-wins)
 *   REPRODUCIBLE                  exit 0  every required asset at the recorded
 *                                         source commit equals the served asset
 *   SOURCE_LABEL_NOT_PROVENANCE   exit 1  at least one asset differs (or is
 *                                         absent from that commit), or two
 *                                         deployments under the same label
 *                                         served different bytes
 *   NO_SOURCE_LABEL               exit 1  no commit recorded, so the claim is
 *                                         untestable — not a pass
 *   UNMEASURABLE                  exit 2  controls failed / nothing measured /
 *                                         a hash could not be obtained
 *
 * INVARIANTS (do not relax)
 *   • "not measured" is never a pass. No deployments, failed controls, an
 *     unreadable commit, a fetch error ⇒ exit 2, never 0.
 *   • Controls run every time: positive = a known blob whose sha256 is fixed;
 *     negative = a file that must NOT be readable at the recorded commit.
 *     Either control failing ⇒ UNMEASURABLE, because a method that cannot be
 *     shown to work cannot be believed when it says "identical".
 *   • A collision forces SOURCE_LABEL_NOT_PROVENANCE even if every individual
 *     deployment scored REPRODUCIBLE — the collision is proof that at most one
 *     of them can be the commit's bytes.
 *   • Optional assets (buildid.txt, manifest.json) are reported but never
 *     scored, same rule as W199: siblings report, they do not grade.
 *
 * SCOPE — what this does NOT prove
 *   • It does not prove the served bytes are *correct*, only whether they match
 *     a commit. Correctness is stamp-provenance / conn-diag-gate territory.
 *   • It says nothing about WHO ran the deploy. The uploader shell that produced
 *     the dirty tree no longer exists.
 *   • It trusts Cloudflare's `source` commit field as the claim under test. If
 *     that field is absent we say NO_SOURCE_LABEL rather than guess.
 *   • Single point in time; desktop UA; no iOS device A2HS verification.
 */
"use strict";

const crypto = require("crypto");
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// ── what a deploy of chat-web must contain ──────────────────────────────────
const REQUIRED = ["sw.js", "chat.js", "strings.js", "index.html"];
const OPTIONAL = ["buildid.txt", "manifest.json"];

// index.html is served at the root; GET /index.html answers 308 (W198 F1).
const SERVED_PATH = { "index.html": "/" };

const STATUS = {
  IDENTICAL: "IDENTICAL",
  DIFFERS: "DIFFERS",
  ABSENT_FROM_COMMIT: "ABSENT_FROM_COMMIT",
  UNMEASURABLE: "UNMEASURABLE",
};

const VERDICT = {
  REPRODUCIBLE: "REPRODUCIBLE",
  LABEL_NOT_PROVENANCE: "SOURCE_LABEL_NOT_PROVENANCE",
  NO_SOURCE_LABEL: "NO_SOURCE_LABEL",
  UNMEASURABLE: "UNMEASURABLE",
};

// Keyed by the VERDICT values themselves, not by hand-typed short names.
// W200 self-caught bug: EXIT was written with short keys ("LABEL_NOT_PROVENANCE")
// while VERDICT emits "SOURCE_LABEL_NOT_PROVENANCE", so EXIT[verdict] was
// undefined and every exit code would have been NaN-by-omission.
const EXIT = {
  [VERDICT.REPRODUCIBLE]: 0,
  [VERDICT.LABEL_NOT_PROVENANCE]: 1,
  [VERDICT.NO_SOURCE_LABEL]: 1,
  [VERDICT.UNMEASURABLE]: 2,
};

// Higher = worse. A proven lie outranks an unlabelled deploy: the first is
// positive evidence, the second is merely an absence of evidence.
// Same lesson as EXIT above: key by the VERDICT VALUES, never by hand-typed
// short names. Short keys made SEVERITY["SOURCE_LABEL_NOT_PROVENANCE"]
// undefined, so worst-wins silently kept REPRODUCIBLE — a gate that cannot
// escalate is a gate that cannot fail.
const SEVERITY = {
  [VERDICT.REPRODUCIBLE]: 0,
  [VERDICT.NO_SOURCE_LABEL]: 2,
  [VERDICT.LABEL_NOT_PROVENANCE]: 3,
  [VERDICT.UNMEASURABLE]: 4,
};

const KNOWN_SHA256 = {
  // sha256("hello\n") — fixed forever, feeds the positive control
  HELLO: "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03",
  EMPTY: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
};

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * classifyAsset — compare one asset's served hash with its hash at the
 * recorded source commit. Every measured number is preserved on the result:
 * the W199 regression was that the reducer dropped the blob id and the report
 * printed `bytes undefined` / `sha256 '-'`, i.e. the only evidence vanished.
 */
function classifyAsset(input) {
  const a = input || {};
  const name = a.name || "(unnamed)";
  const out = {
    name,
    required: !!a.required,
    status: STATUS.UNMEASURABLE,
    servedSha: a.servedSha || null,
    committedSha: a.committedSha || null,
    servedBytes: a.servedBytes == null ? null : a.servedBytes,
    committedBytes: a.committedBytes == null ? null : a.committedBytes,
    note: null,
  };

  if (!a.servedSha) {
    out.note = a.servedNote || "served hash unavailable";
    return out;
  }
  if (!a.committedOk) {
    out.note = a.committedNote || "recorded source commit unreadable";
    return out;
  }
  if (!a.committedSha) {
    out.status = STATUS.ABSENT_FROM_COMMIT;
    out.note = "asset does not exist at the recorded source commit";
    return out;
  }
  if (a.servedSha === a.committedSha) {
    out.status = STATUS.IDENTICAL;
    return out;
  }
  out.status = STATUS.DIFFERS;
  out.note = "served bytes are not the bytes of the recorded source commit";
  return out;
}

/**
 * detectLabelCollisions — the proof that needs no git at all.
 *
 * Group immutable deployment snapshots by their recorded source commit. If the
 * same commit label carries two different served hashes for the same asset,
 * then at most one of those snapshots can equal the commit's bytes. The
 * deployment record is therefore not a provenance claim for the others.
 *
 * rows: [{ id, sourceCommit, served: { "sw.js": "<sha256>", … } }]
 */
function detectLabelCollisions(rows) {
  const byCommit = new Map();
  for (const r of rows || []) {
    if (!r || !r.sourceCommit) continue;
    if (!byCommit.has(r.sourceCommit)) byCommit.set(r.sourceCommit, new Map());
    const perAsset = byCommit.get(r.sourceCommit);
    for (const [name, sha] of Object.entries(r.served || {})) {
      if (!sha) continue;
      if (!perAsset.has(name)) perAsset.set(name, new Map());
      const shas = perAsset.get(name);
      if (!shas.has(sha)) shas.set(sha, []);
      shas.get(sha).push(r.id || "(no id)");
    }
  }

  const collisions = [];
  for (const [sourceCommit, perAsset] of byCommit) {
    for (const [asset, shas] of perAsset) {
      if (shas.size < 2) continue;
      collisions.push({
        sourceCommit,
        asset,
        distinct: shas.size,
        hashes: [...shas.keys()].map((h) => String(h).slice(0, 12)),
        deployments: [...shas.values()].flat(),
      });
    }
  }
  return collisions;
}

/** evaluateDeployment — one deployment, assets already classified. */
function evaluateDeployment(d) {
  const dep = d || {};
  const assets = (dep.assets || []).filter((a) => a && a.name);
  const scored = assets.filter((a) => a.required !== false);
  const base = {
    id: dep.id || "(no id)",
    sourceCommit: dep.sourceCommit || null,
    createdAt: dep.createdAt || null,
    assets,
    differ: scored.filter(
      (a) => a.status === STATUS.DIFFERS || a.status === STATUS.ABSENT_FROM_COMMIT
    ).map((a) => a.name),
    unmeasurable: scored.filter((a) => a.status === STATUS.UNMEASURABLE).map((a) => a.name),
    identical: scored.filter((a) => a.status === STATUS.IDENTICAL).map((a) => a.name),
  };

  const controls = dep.controls || {};
  if (controls.ok !== true) {
    return {
      ...base,
      verdict: VERDICT.UNMEASURABLE,
      reason: `controls failed: ${controls.note || "unstated"}`,
    };
  }
  if (!dep.sourceCommit) {
    return { ...base, verdict: VERDICT.NO_SOURCE_LABEL, reason: "no source commit recorded" };
  }
  if (!scored.length) {
    return { ...base, verdict: VERDICT.UNMEASURABLE, reason: "no scored assets" };
  }
  if (base.unmeasurable.length) {
    return {
      ...base,
      verdict: VERDICT.UNMEASURABLE,
      reason: `unmeasurable: ${base.unmeasurable.join(", ")}`,
    };
  }
  if (base.differ.length) {
    return {
      ...base,
      verdict: VERDICT.LABEL_NOT_PROVENANCE,
      reason: `served != commit for: ${base.differ.join(", ")}`,
    };
  }
  return { ...base, verdict: VERDICT.REPRODUCIBLE, reason: "every scored asset matches the commit" };
}

/** evaluateAll — worst-wins over deployments and collisions. */
function evaluateAll(input) {
  const inp = input || {};
  const deployments = (inp.deployments || []).map(evaluateDeployment);
  const collisions = inp.collisions || [];

  const verdicts = deployments.map((d) => d.verdict);
  if (collisions.length) verdicts.push(VERDICT.LABEL_NOT_PROVENANCE);
  // Nothing measured is not a pass, however clean the empty set looks.
  if (!deployments.length) verdicts.push(VERDICT.UNMEASURABLE);

  let verdict = VERDICT.REPRODUCIBLE;
  for (const v of verdicts) {
    if ((SEVERITY[v] || 0) > (SEVERITY[verdict] || 0)) verdict = v;
  }

  return {
    verdict,
    exitCode: EXIT[verdict],
    deployments,
    collisions,
    stats: {
      deployments: deployments.length,
      reproducible: deployments.filter((d) => d.verdict === VERDICT.REPRODUCIBLE).length,
      labelNotProvenance: deployments.filter((d) => d.verdict === VERDICT.LABEL_NOT_PROVENANCE)
        .length,
      noSourceLabel: deployments.filter((d) => d.verdict === VERDICT.NO_SOURCE_LABEL).length,
      unmeasurable: deployments.filter((d) => d.verdict === VERDICT.UNMEASURABLE).length,
      collisions: collisions.length,
    },
  };
}

// ── controls ────────────────────────────────────────────────────────────────
/**
 * makeControls — positive + negative control for the measurement method.
 * positive: our sha256 implementation still reproduces git's published value
 *           for a fixed input, and the repo is readable at all.
 * negative: a path that must not exist at the commit cannot be read.
 */
function makeControls({ repoOk, shaOk, negativeOk, note }) {
  const ok = !!(repoOk && shaOk && negativeOk);
  return {
    ok,
    repoOk: !!repoOk,
    shaOk: !!shaOk,
    negativeOk: !!negativeOk,
    note: note || (ok ? "controls passed" : "positive or negative control failed"),
  };
}

// ── IO half ─────────────────────────────────────────────────────────────────
function git(repo, args) {
  const r = spawnSync("git", args, { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
  return {
    ok: r.status === 0 && !r.error,
    status: r.status,
    stdout: r.stdout ? r.stdout : Buffer.alloc(0),
    stderr: r.stderr ? r.stderr.toString("utf8") : "",
  };
}

function runControls(repo) {
  const gitOk = git(repo, ["rev-parse", "--git-dir"]).ok;
  const shaOk = sha256(Buffer.from("hello\n")) === KNOWN_SHA256.HELLO;
  // negative: a path that cannot exist must not be readable
  const neg = git(repo, ["show", "HEAD:deploy/chat-web/__w200_negative_control__"]);
  return makeControls({ repoOk: gitOk, shaOk, negativeOk: neg.ok === false });
}

function listDeployments(project, limit) {
  const r = spawnSync(
    "npx",
    ["--no-install", "wrangler", "pages", "deployment", "list", "--project-name", project, "--json"],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }
  );
  if (r.status !== 0 || !r.stdout) return { ok: false, note: `wrangler list failed: ${r.status}` };
  try {
    const arr = JSON.parse(r.stdout);
    const rows = (Array.isArray(arr) ? arr : [])
      .filter((d) => String(d.Environment || "").toLowerCase() === "production")
      .slice(0, limit || 6)
      .map((d) => ({
        id: d.Id,
        sourceCommit: d.Source || null,
        createdAt: d.Status || null,
        url: d.Deployment,
      }));
    return { ok: true, rows };
  } catch (e) {
    return { ok: false, note: `wrangler json unreadable: ${e.message}` };
  }
}

async function fetchSha256(url) {
  try {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) return { ok: false, note: `http ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: true, sha: sha256(buf), bytes: buf.length };
  } catch (e) {
    return { ok: false, note: e.message };
  }
}

async function measure(opts) {
  const o = opts || {};
  const repo = o.repo || process.cwd();
  const controls = runControls(repo);

  let rows;
  if (o.rows) {
    rows = o.rows;
  } else {
    const listed = listDeployments(o.project || "yoy-chat", o.limit);
    if (!listed.ok) {
      return evaluateAll({ deployments: [], collisions: [], controls: makeControls({ note: listed.note }) });
    }
    rows = listed.rows;
  }

  const deployments = [];
  const collisionRows = [];
  for (const row of rows) {
    const served = {};
    const assets = [];
    // A recorded commit that does not exist in this repo cannot be tested at
    // all: that is UNMEASURABLE, not "asset absent". Absent-vs-untestable is
    // exactly the distinction W199 had to fix once already.
    const commitExists = row.sourceCommit
      ? git(repo, ["cat-file", "-e", `${row.sourceCommit}^{commit}`]).ok
      : false;

    for (const name of [...REQUIRED, ...OPTIONAL]) {
      const url = `${String(row.url || "").replace(/\/$/, "")}${SERVED_PATH[name] || `/${name}`}`;
      const got = await fetchSha256(url);
      if (got.ok) served[name] = got.sha;

      const inCommit = commitExists
        ? git(repo, ["show", `${row.sourceCommit}:deploy/chat-web/${name}`])
        : { ok: false, status: -1 };
      assets.push(
        classifyAsset({
          name,
          required: REQUIRED.includes(name),
          servedSha: got.ok ? got.sha : null,
          servedBytes: got.ok ? got.bytes : null,
          servedNote: got.ok ? null : got.note,
          // git show answers 128 when the path is absent from an existing
          // commit — that is a real measurement of absence.
          committedOk: commitExists && (inCommit.ok || inCommit.status === 128),
          committedSha: inCommit.ok ? sha256(inCommit.stdout) : null,
          committedBytes: inCommit.ok ? inCommit.stdout.length : null,
          committedNote: !row.sourceCommit
            ? "no source commit"
            : !commitExists
              ? "recorded source commit does not exist in this repo"
              : "asset absent at the recorded commit",
        })
      );
    }
    collisionRows.push({ id: row.id, sourceCommit: row.sourceCommit, served });
    deployments.push({
      id: row.id,
      sourceCommit: row.sourceCommit,
      createdAt: row.createdAt,
      controls,
      assets,
    });
  }

  return evaluateAll({
    deployments,
    collisions: detectLabelCollisions(collisionRows),
    controls,
  });
}

function printReport(r) {
  const L = [];
  L.push("W200 · PAGES DEPLOYMENT LINEAGE GATE");
  L.push("=".repeat(72));
  L.push(`VERDICT: ${r.verdict}   EXIT: ${r.exitCode}`);
  L.push(
    `deployments=${r.stats.deployments} reproducible=${r.stats.reproducible} ` +
      `label_not_provenance=${r.stats.labelNotProvenance} no_label=${r.stats.noSourceLabel} ` +
      `unmeasurable=${r.stats.unmeasurable} collisions=${r.stats.collisions}`
  );
  for (const d of r.deployments) {
    L.push("");
    L.push(`deployment ${String(d.id).slice(0, 8)}  commit=${d.sourceCommit || "-"}  at=${d.createdAt || "-"}`);
    L.push(`  verdict: ${d.verdict} — ${d.reason}`);
    for (const a of d.assets) {
      L.push(
        `    ${(a.required ? "*" : " ") + a.name}`.padEnd(18) +
          `${String(a.status).padEnd(21)}served=${String(a.servedSha || "-").slice(0, 12)}` +
          ` (${a.servedBytes == null ? "-" : a.servedBytes}B)  commit=${String(
            a.committedSha || "-"
          ).slice(0, 12)}${a.committedBytes == null ? "" : ` (${a.committedBytes}B)`}`
      );
    }
  }
  if (r.collisions.length) {
    L.push("");
    L.push("LABEL COLLISIONS (same claimed commit, different served bytes):");
    for (const c of r.collisions) {
      L.push(`  ${c.sourceCommit} ${c.asset}: ${c.distinct} distinct — ${c.hashes.join(" / ")}`);
      L.push(`    deployments: ${c.deployments.join(", ")}`);
    }
  }
  L.push("");
  L.push("(* = scored; optional assets are reported only, same rule as W199)");
  return L.join("\n");
}

function parseArgs(argv) {
  const out = { project: "yoy-chat", limit: 6, json: false, repo: process.cwd(), rowsFile: null };
  for (const a of argv.slice(2)) {
    if (a === "--json") out.json = true;
    else if (a.startsWith("--project=")) out.project = a.slice(10);
    else if (a.startsWith("--limit=")) out.limit = parseInt(a.slice(8), 10) || 6;
    else if (a.startsWith("--repo=")) out.repo = a.slice(7);
    else if (a.startsWith("--rows-file=")) out.rowsFile = a.slice(12);
  }
  return out;
}

async function main(argv) {
  const args = parseArgs(argv);
  try {
    const opts = { project: args.project, limit: args.limit, repo: args.repo };
    if (args.rowsFile) {
      const raw = JSON.parse(fs.readFileSync(args.rowsFile, "utf8"));
      opts.rows = Array.isArray(raw) ? raw : raw.rows || [];
    }
    const result = await measure(opts);
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.log(printReport(result));
    return result.exitCode;
  } catch (e) {
    const failed = {
      verdict: VERDICT.UNMEASURABLE,
      exitCode: EXIT.UNMEASURABLE,
      deployments: [],
      collisions: [],
      error: e.message,
    };
    if (args.json) console.log(JSON.stringify(failed, null, 2));
    else console.log(`W200 GATE UNMEASURABLE — ${e.message}`);
    return EXIT.UNMEASURABLE;
  }
}

module.exports = {
  REQUIRED,
  OPTIONAL,
  SERVED_PATH,
  STATUS,
  VERDICT,
  EXIT,
  SEVERITY,
  KNOWN_SHA256,
  sha256,
  classifyAsset,
  detectLabelCollisions,
  evaluateDeployment,
  evaluateAll,
  makeControls,
  measure,
  printReport,
  parseArgs,
};

if (require.main === module) {
  main(process.argv).then((code) => process.exit(code));
}
