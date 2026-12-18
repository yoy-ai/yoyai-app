#!/usr/bin/env node
/**
 * backfill-lineage.js — 精準 lineage 補血
 *
 * 根因：scripts/backfill-archive.js 只讀 3 個寫死檔名
 *       (desktop.jsonl / telegram.jsonl / yoy-link.jsonl)，
 *       令 dci-corpus 內所有日期分檔（brian_archive_*.jsonl 等）從未入 archive。
 *
 * 本腳本用同一套 converter（corpusRowToMessages / backfillFromCorpus），
 * 但 corpusFiles 由 glob 出嚟 → 可以精準揀邊批檔案補入邊個 agent。
 *
 * Usage:
 *   node backfill-lineage.js --phase dry|run --target eric|fay
 */
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = process.env.YOY_SRC || path.join(os.homedir(), "YOY", "source");
const { backfillFromCorpus } = require(path.join(SRC, "src/runtime/sdk/archive-backfill.js"));

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return dflt;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

const phase = String(arg("phase", "dry"));
const target = String(arg("target", "eric"));
const dryRun = phase !== "run";

function listJsonl(dir, filter) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl") && !f.includes(".bak"))
    .filter((f) => (filter ? filter(f) : true))
    .map((f) => path.join(dir, f))
    .sort();
}

const plans = {
  // Eric ← David ← Brian：自己 corpus 全部日期分檔（含 brian_archive_*）都係佢嘅血緣
  eric: () => ({
    agentDir: path.join(os.homedir(), "YOY", "Eric"),
    label: "Eric (lineage: David←Brian) — ALL own corpus jsonl",
    files: listJsonl(path.join(os.homedir(), "YOY", "Eric", "dci-corpus")),
  }),
  // Fay ← Brian：只補 Brian 原始檔，唔掂 David/Eric 嘅對話
  fay: () => ({
    agentDir: path.join(os.homedir(), "YOY", "Fay"),
    label: "Fay (lineage: Brian) — ONLY brian_archive_*.jsonl from Eric corpus",
    files: listJsonl(
      path.join(os.homedir(), "YOY", "Eric", "dci-corpus"),
      (f) => f.startsWith("brian_archive_")
    ),
  }),
};

const plan = plans[target]();
if (!plan) {
  console.error(`[lineage] unknown target: ${target}`);
  process.exit(1);
}

// 安全：唔准寫入唔存在嘅 agent dir
if (!fs.existsSync(plan.agentDir)) {
  console.error(`[lineage] agent dir missing: ${plan.agentDir}`);
  process.exit(1);
}

const topicsRoot = path.join(plan.agentDir, "topics");
console.log(`[lineage] ${plan.label}`);
console.log(`[lineage] agentDir=${plan.agentDir}`);
console.log(`[lineage] files=${plan.files.length} dryRun=${dryRun}`);

if (plan.files.length === 0) {
  console.error("[lineage] no corpus files matched — abort (nothing written)");
  process.exit(1);
}

const res = backfillFromCorpus({
  topicsRoot,
  topicId: "home",
  corpusFiles: plan.files,
  dryRun,
});

// 只印關鍵數字，避免輸出過長被截斷
const summary = {
  dryRun,
  target,
  files: plan.files.length,
  topicId: res.topicId,
  rows: res.rowsRead !== undefined ? res.rowsRead : res.rows,
  built: res.messagesBuilt !== undefined ? res.messagesBuilt : res.built,
  appended: res.appended,
  dup: res.duplicates !== undefined ? res.duplicates : res.dup,
  total: res.totalAfter !== undefined ? res.totalAfter : res.total,
};
console.log("[lineage] RESULT " + JSON.stringify(summary));
