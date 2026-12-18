#!/usr/bin/env node
/**
 * failure-digest.cjs — [C770 刀2]
 *
 * WHY: failure-log.jsonl + failure-patterns.js are healthy write-only
 * infrastructure (200 rows, self-trimming) — but NOBODY READS THEM. Boss
 * discovers failures by hitting them live. This digest turns the log into a
 * 30-second daily read: top error classes, repeat offenders, new-vs-known.
 *
 * Read-only. Never mutates the log. Zero behaviour change anywhere.
 *
 * Usage: node scripts/failure-digest.cjs [path-to-failure-log.jsonl]
 *        (default: resolves via getPath("failureLog") from src/runtime/paths)
 * Exit 0 always — a digest must never block anything.
 */
"use strict";

const fs = require("fs");
const path = require("path");

function resolveDefaultLog() {
  try {
    const { getPath, getDataDir } = require("../src/runtime/paths.js");
    return getPath("failureLog", getDataDir());
  } catch (_) {
    return null;
  }
}

function main() {
  const file = process.argv[2] || resolveDefaultLog();
  if (!file || !fs.existsSync(file)) {
    console.log("[failure-digest] no failure log found — nothing to digest (this is good news).");
    process.exit(0);
  }

  const rows = fs
    .readFileSync(file, "utf-8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);

  if (rows.length === 0) {
    console.log("[failure-digest] log is empty — no failures recorded.");
    process.exit(0);
  }

  // ── Aggregate ──
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const last24 = rows.filter((r) => now - new Date(r.ts).getTime() < DAY);
  const prev24 = rows.filter((r) => {
    const age = now - new Date(r.ts).getTime();
    return age >= DAY && age < 2 * DAY;
  });

  function classify(err) {
    if (!err) return "(blank error)";
    const e = String(err);
    if (/ANCHOR MISMATCH|pin|verbatim|byte/.test(e)) return "guard-pin drift";
    if (/Command failed|exit code|ENOENT/.test(e)) return "command failure";
    if (/timeout|timed out/i.test(e)) return "timeout";
    if (/ECONNREFUSED|fetch failed|network|401|403/.test(e)) return "network/auth";
    if (/TCC|accessibility|permission/i.test(e)) return "permissions";
    return "other";
  }

  function byKey(list, fn) {
    const m = new Map();
    for (const r of list) {
      const k = fn(r);
      m.set(k, (m.get(k) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }

  const digest = {
    window: { last24h: last24.length, prev24h: prev24.length },
    trend: last24.length - prev24.length,
    byErrorClass: Object.fromEntries(byKey(last24, (r) => classify(r.error))),
    topTools: Object.fromEntries(byKey(last24, (r) => r.tool || "(no tool)").slice(0, 8)),
    newest: last24.slice(-3).map((r) => ({
      ts: r.ts,
      tool: r.tool || "?",
      err: String(r.error || "").slice(0, 140),
    })),
  };

  console.log("═══════════ FAILURE DIGEST (last 24h vs prev) ═══════════");
  console.log(`  rows: ${digest.window.last24h}  (prev 24h: ${digest.window.prev24h}  trend: ${digest.trend >= 0 ? "+" : ""}${digest.trend})`);
  console.log("\n  error classes:");
  for (const [k, v] of Object.entries(digest.byErrorClass)) console.log(`    ${String(v).padStart(4)}  ${k}`);
  console.log("\n  top tools:");
  for (const [k, v] of Object.entries(digest.topTools)) console.log(`    ${String(v).padStart(4)}  ${k}`);
  console.log("\n  newest 3:");
  for (const n of digest.newest) console.log(`    ${n.ts}  ${n.tool}: ${n.err}`);
  console.log("═════════════════════════════════════════════════════════");

  // Machine-readable companion for CI artifact
  const outJson = process.env.FAILURE_DIGEST_OUT;
  if (outJson) {
    fs.writeFileSync(outJson, JSON.stringify(digest, null, 2));
    console.log(`[failure-digest] json written: ${outJson}`);
  }
}

main();
