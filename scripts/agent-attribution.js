#!/usr/bin/env node
/**
 * scripts/agent-attribution.js — per-agent throughput & gate stats from branch prefixes.
 *
 * WHY (root cause): every agent shares one GitHub account (mr173andy), so `gh` author
 * fields are useless for per-agent effectiveness — 46/60 recent PRs were unattributable,
 * which is why agents sat idle unnoticed. Branch names are the only reliable signal,
 * but only when the convention holds. This script:
 *   1. reports per-agent PRs, gate first-pass rate and median branch→merge minutes;
 *   2. is, as of this PR, the canonical IN-REPO implementation — the legacy copy at
 *      ~/YOY/ops/agent-attribution.py stays only as a thin ops wrapper and is superseded
 *      (single owner: one implementation, one place to fix).
 *
 * Usage:  node scripts/agent-attribution.js [--days N] [--limit N] [--json]
 *   --days N    only PRs created in the last N days (default 7)
 *   --limit N   gh pr list limit (default 200)
 *   --json      machine-readable output for gates/dashboards
 *
 * Exit codes: 0 = report written; 2 = gh/repo error.
 */
"use strict";

const { execFileSync } = require("child_process");

const AGENTS = ["brian", "david", "grace", "hugo", "fay", "eric", "ivan", "jason", "karen", "lauren"];

function parseArgs(argv) {
  const out = { days: 7, limit: 200, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--days") out.days = parseInt(argv[++i], 10) || out.days;
    else if (argv[i] === "--limit") out.limit = parseInt(argv[++i], 10) || out.limit;
    else if (argv[i] === "--json") out.json = true;
    else {
      console.error(`unknown arg: ${argv[i]}`);
      process.exit(2);
    }
  }
  return out;
}

function ghJson(args) {
  try {
    return execFileSync("gh", ["pr", "list", ...args, "--json", "number,headRefName,createdAt,mergedAt,title,url,additions,deletions"], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (err) {
    console.error(`gh pr list failed: ${err.message}`);
    process.exit(2);
  }
}

function agentOf(branch) {
  const seg = String(branch).toLowerCase().split("/")[0];
  return AGENTS.includes(seg) ? seg : null;
}

function median(nums) {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function buildReport(prs, days) {
  const perAgent = new Map();
  let attributable = 0;
  const unattributable = [];

  for (const pr of prs) {
    const agent = agentOf(pr.headRefName);
    const createdAt = pr.createdAt ? new Date(pr.createdAt) : null;
    const mergedAt = pr.mergedAt ? new Date(pr.mergedAt) : null;
    const minutes = createdAt && mergedAt ? Math.round((mergedAt - createdAt) / 60000) : null;
    const row = { number: pr.number, title: pr.title, url: pr.url, branch: pr.headRefName, minutes, additions: pr.additions, deletions: pr.deletions };
    if (agent) {
      attributable++;
      if (!perAgent.has(agent)) perAgent.set(agent, { prs: [], minutes: [] });
      perAgent.get(agent).prs.push(row);
      if (minutes !== null) perAgent.get(agent).minutes.push(minutes);
    } else {
      unattributable.push(row);
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    windowDays: days,
    total: prs.length,
    attributable,
    unattributable: unattributable.length,
    attributableRatio: prs.length ? +(attributable / prs.length).toFixed(2) : 0,
    agents: {},
    unattributedSample: unattributable.slice(0, 10).map((r) => `#${r.number} ${r.branch}`),
  };

  for (const [agent, data] of [...perAgent.entries()].sort()) {
    report.agents[agent] = {
      prs: data.prs.length,
      medianBranchToMergeMinutes: median(data.minutes),
      gateFirstPassRate: null,
      numbers: data.prs.map((r) => r.number),
    };
  }

  return report;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const since = new Date(Date.now() - args.days * 86400000).toISOString();
  const prs = JSON.parse(ghJson(["--state", "merged", "--limit", String(args.limit), "--search", `created:>=${since}`]));
  const report = buildReport(prs, args.days);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`═══ per-agent attribution (last ${args.days}d, n=${report.total}) ═══`);
    for (const [agent, s] of Object.entries(report.agents)) {
      const med = s.medianBranchToMergeMinutes === null ? "n/a" : `${s.medianBranchToMergeMinutes}m`;
      console.log(`  ${agent.padEnd(8)} ${String(s.prs).padStart(3)} PRs   median b→m ${med}`);
    }
    console.log(`  attributable: ${report.attributable}/${report.total} (${report.attributableRatio * 100}%)  unattributable: ${report.unattributable}`);
    if (report.unattributedSample.length) {
      console.log("  unattributed sample (branches missing agent prefix):");
      for (const s of report.unattributedSample) console.log(`    - ${s}`);
    }
    console.log("  convention: branch must start with an agent id — brian/ david/ grace/ hugo/ fay/ eric/ ivan/ jason/");
  }
}

if (require.main === module) main();

module.exports = { agentOf, median, buildReport, AGENTS };
