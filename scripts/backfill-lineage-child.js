#!/usr/bin/env node
/**
 * backfill-lineage-child.js — 血脈繼承：父 agent → 子 agent
 *
 * Boss 定義嘅血脈（2026-11-09）：
 *   Fay   ← Brian
 *   Eric  ← David ← Brian（更早期）
 *   Grace ← Fay
 *   Hugo  ← Eric
 *
 * 為什麼要另一支腳本（唔用 backfill-archive.js / backfill-lineage.js）：
 *   兩支現有腳本都係「corpus → 自己」，只服務已經有 topics/ 嘅 agent。
 *   Grace / Hugo 喺本機只有 profile + workspace，topics/ 完全唔存在，
 *   而且佢哋嘅歷史唔喺自己 corpus，係喺「父 agent 嘅 archive」。
 *
 * 設計原則（唔可以違反）：
 *   1. 只讀父 archive，只寫子 archive —— 父嘅檔案零改動。
 *   2. append-only：只加，永不改寫或截斷子 agent 任何現有記錄。
 *   3. 逐條 dedup：用 history-projection.recordHash (role|ts|text)，
 *      所以重跑 = appended 0，唔會出現重複血脈（Boss 明確要求）。
 *   4. cutoff：只繼承「子 agent 出生之前」嘅記錄 —— 出生之後係子自己嘅人生。
 *   5. 完整保真：ts / role / type / text 原封不動，時間線誠實，唔改寫歷史。
 *
 * Usage:
 *   node backfill-lineage-child.js --target grace --phase dry
 *   node backfill-lineage-child.js --target grace --phase run
 */

"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = process.env.YOY_SRC || path.join(os.homedir(), "YOY", "source");
const projection = require(path.join(SRC, "src/runtime/sdk/history-projection.js"));

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return dflt;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

const HOME = os.homedir();
const phase = String(arg("phase", "dry"));
const target = String(arg("target", "")).toLowerCase();
const dryRun = phase !== "run";

/** 每個子 agent：父是誰、出生時間（cutoff）。 */
const PLANS = {
  grace: {
    label: "Grace ← Fay",
    child: path.join(HOME, "YOY", "GraceRoy"),
    parent: path.join(HOME, "YOY", "Fay"),
    // GraceRoy 目錄 birth time（實測 stat）
    cutoff: "2026-10-31T18:27:37+11:00",
  },
  hugo: {
    label: "Hugo ← Eric",
    child: path.join(HOME, "YOY", "HugoDay"),
    parent: path.join(HOME, "YOY", "Eric"),
    // HugoDay 目錄 birth time（實測 stat）
    cutoff: "2026-10-11T20:26:16+11:00",
  },
};

const plan = PLANS[target];
if (!plan) {
  console.error(`[child] unknown --target "${target}" (use: ${Object.keys(PLANS).join(" | ")})`);
  process.exit(1);
}
if (!fs.existsSync(plan.child)) {
  console.error(`[child] child dir missing: ${plan.child} — abort (nothing written)`);
  process.exit(1);
}
const parentArchive = path.join(plan.parent, "topics", "home", "archive.jsonl");
if (!fs.existsSync(parentArchive)) {
  console.error(`[child] parent archive missing: ${parentArchive} — abort (nothing written)`);
  process.exit(1);
}

const cutoffTs = new Date(plan.cutoff).getTime();
if (!Number.isFinite(cutoffTs) || cutoffTs <= 0) {
  console.error(`[child] bad cutoff "${plan.cutoff}" — abort (nothing written)`);
  process.exit(1);
}

// ---- 讀父 archive，只留 cutoff 之前 ----
const parentRows = [];
let parentTotal = 0;
let noTs = 0;
const raw = fs.readFileSync(parentArchive, "utf8");
for (const line of raw.split("\n")) {
  if (!line.trim()) continue;
  parentTotal++;
  let r;
  try {
    r = JSON.parse(line);
  } catch (_e) {
    continue;
  }
  const ts = Number(r && r.ts);
  if (!Number.isFinite(ts) || ts <= 0) {
    noTs++;
    continue;
  }
  if (ts >= cutoffTs) continue;
  if (!r.text || !String(r.text).trim()) continue;
  parentRows.push(r);
}
parentRows.sort((a, b) => a.ts - b.ts);

const childTopicsRoot = path.join(plan.child, "topics");
const childArchive = path.join(childTopicsRoot, "home", "archive.jsonl");
const childBefore = fs.existsSync(childArchive)
  ? fs.readFileSync(childArchive, "utf8").split("\n").filter((l) => l.trim()).length
  : 0;

console.log(`[child] ${plan.label}`);
console.log(`[child] child=${plan.child}`);
console.log(`[child] parent=${plan.parent} (archive rows: ${parentTotal}, missing ts: ${noTs})`);
console.log(`[child] cutoff=${new Date(cutoffTs).toISOString()}`);
console.log(`[child] eligible (before cutoff): ${parentRows.length}`);
console.log(`[child] child archive rows before: ${childBefore}`);
console.log(`[child] dryRun=${dryRun}`);

if (parentRows.length === 0) {
  console.error("[child] nothing eligible — abort (nothing written)");
  process.exit(1);
}

if (dryRun) {
  const first = parentRows[0];
  const last = parentRows[parentRows.length - 1];
  const fmt = (r) => `${new Date(r.ts).toISOString()} ${r.role}: ${String(r.text).slice(0, 70).replace(/\n/g, " ")}`;
  console.log(`[child] DRY first: ${fmt(first)}`);
  console.log(`[child] DRY last : ${fmt(last)}`);
  console.log("[child] DRY OK — nothing written");
  process.exit(0);
}

// ---- 真跑 ----
// 只有「真係有新記錄」才備份 —— 重跑（零新增）唔應該再倒一份 15MB 副本出嚟。
const crypto = require("crypto");
const _hash = (r) =>
  crypto.createHash("sha1").update(String(r.role) + "\u0000" + String(r.ts) + "\u0000" + String(r.text)).digest("hex");
let seenChild = new Set();
if (fs.existsSync(childArchive)) {
  for (const line of fs.readFileSync(childArchive, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && o.hash) seenChild.add(o.hash);
    } catch (_e) {
      /* torn tail must not block the run */
    }
  }
}
const willAppend = parentRows.filter((r) => !seenChild.has(_hash(r))).length;
console.log(`[child] new records to append: ${willAppend}`);

if (willAppend === 0) {
  console.log("[child] RESULT " + JSON.stringify({ dryRun: false, target, lineage: plan.label, appended: 0, skippedDup: parentRows.length, ok: true, note: "already inherited — nothing written, no backup taken" }));
  process.exit(0);
}

if (fs.existsSync(childArchive)) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const bak = `${childArchive}.pre-lineage-${stamp}.bak`;
  if (!fs.existsSync(bak)) {
    fs.copyFileSync(childArchive, bak);
    console.log(`[child] backup: ${bak}`);
  }
}

// 確保 topics/meta.json 有 home 條目（唔改寫既有條目）
fs.mkdirSync(path.join(childTopicsRoot, "home"), { recursive: true });
const metaPath = path.join(childTopicsRoot, "meta.json");
let meta = { activeTopicId: "home", topics: [] };
if (fs.existsSync(metaPath)) {
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  } catch (_e) {
    console.error(`[child] meta.json unreadable — abort (nothing written)`);
    process.exit(1);
  }
}
if (!Array.isArray(meta.topics)) meta.topics = [];
let homeEntry = meta.topics.find((t) => t && t.id === "home");
if (!homeEntry) {
  homeEntry = {
    id: "home",
    name: "HOME",
    createdAt: new Date(cutoffTs).toISOString(),
    lastActivity: new Date().toISOString(),
    isHome: true,
    messageCount: 0,
    unreadCount: 0,
    pinned: true,
    _gsState: { sessionSummary: null, sessionContext: null },
    _lineage: plan.label,
  };
  meta.topics.unshift(homeEntry);
  console.log("[child] created topics/meta.json home entry");
} else {
  console.log("[child] home entry already present — left untouched");
}
meta.activeTopicId = meta.activeTopicId || "home";
fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");

// ---- append（dedup 由 appendToArchive 負責）----
const messages = parentRows.map((r) => ({
  role: r.role || "unknown",
  type: r.type || null,
  text: r.text,
  timestamp: r.ts,
}));

const res = projection.appendToArchive(childTopicsRoot, "home", messages);

console.log(
  "[child] RESULT " +
    JSON.stringify({
      dryRun: false,
      target,
      lineage: plan.label,
      eligible: parentRows.length,
      appended: res.appended,
      skippedDup: res.skipped,
      totalAfter: res.total,
      ok: res.ok,
      path: res.path,
      reason: res.reason || null,
    })
);

if (!res.ok) process.exit(1);
