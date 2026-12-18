"use strict";

const fs = require("fs");
const path = require("path");
const { getPath } = require("../../paths");
const crypto = require("crypto");

/**
 * Mask secrets before anything enters the permanent knowledge base.
 * Never let API keys / tokens / passwords become long-term memory.
 */
function _maskSecrets(text) {
  return String(text || "")
    .replace(/(sk|pk|rk)-[a-zA-Z0-9_-]{16,}/g, "$1-[REDACTED]")
    .replace(/\b(?:api[_-]?key|token|password|secret|bearer)\s*[:=]\s*["']?[^\s"']{8,}/gi, (m) => m.split(/[:=]/)[0] + "=[REDACTED]")
    .replace(/\beyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g, "[JWT-REDACTED]");
}

/** Stable fingerprint from the task text — same task re-run = same hash = dedup hit. */
function _fingerprint(taskText) {
  return crypto.createHash("sha256").update(String(taskText || "").trim().toLowerCase()).digest("hex").slice(0, 16);
}

/**
 * [R10-F006 2026-10-11] Does this evidence blob describe a FAILED run?
 * Conservative: only explicit failure signals count, so a genuine success
 * ("13 passed, 0 failed") is never mistaken for a failure.
 */
function _evidenceFailureSignal(text) {
  const t = String(text || "");
  // explicit non-zero exit code
  if (/\bexit[\s_-]?code\s*[:=]?\s*([1-9]\d*)\b/i.test(t)) return true;
  if (/\bexited with (?:code )?([1-9]\d*)\b/i.test(t)) return true;
  // test tally where failures exist and are not outnumbered by passes
  const pf = t.match(/(\d+)\s+failed/i);
  const pp = t.match(/(\d+)\s+passed/i);
  if (pf && Number(pf[1]) > 0) {
    if (!pp) return true;
    if (Number(pf[1]) > Number(pp[1])) return true;
  }
  // hard error markers
  if (/\b(?:command not found|no such file|permission denied|syntax error|build error|compilation failed|cannot find module)\b/i.test(t)) return true;
  if (/^\s*(?:FAIL|FAILED|ERROR|Traceback)\b/m.test(t)) return true;
  return false;
}

/**
 * Stores durable, task-derived outcomes separately from process lessons.
 * Workspace is always the canonical record; writes are append-only and atomic.
 */
// [LaneB §5 2026-11-09 batch 14] Dedup-index persistence observability.
// Corrupt index still resets to fresh (fail-open, knowledge base untouched);
// failed saves still never throw — they just stop being invisible.
const laneBIndexIssues = { loadFailed: 0, saveFailed: 0 };
const laneBIndexWarned = {};
function _laneBIndexWarnOnce(kind, msg) {
  if (laneBIndexWarned[kind]) return;
  laneBIndexWarned[kind] = true;
  console.warn(`[outcome-learning] ${msg} (counter: ${kind})`);
}

class OutcomeLearning {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.knowledgePath = dataDir
      ? path.join(getPath("workspace", dataDir), "KNOWLEDGE.md")
      : null;
    this._index = this._loadIndex();
  }

  /** Persisted dedup index — survives restarts (separate small json). */
  _indexFilePath() {
    return this.knowledgePath ? this.knowledgePath.replace(/\.md$/i, "-index.json") : null;
  }

  _loadIndex() {
    try {
      const idx = this._indexFilePath();
      if (idx && fs.existsSync(idx)) return JSON.parse(fs.readFileSync(idx, "utf8"));
    } catch (_) {
      // [LaneB] corrupt index = start fresh (unchanged), now counted + warned.
      laneBIndexIssues.loadFailed += 1;
      _laneBIndexWarnOnce("loadFailed", "dedup index corrupt/unreadable — starting fresh (dedup resets until next write)");
    }
    return { seen: {} };
  }

  _saveIndex() {
    try {
      const idx = this._indexFilePath();
      if (idx) fs.writeFileSync(idx, JSON.stringify(this._index), "utf8");
    } catch (_) {
      // [LaneB] save failure: in-memory dedup still works this session; a
      // restart loses it. Never throws (unchanged).
      laneBIndexIssues.saveFailed += 1;
      _laneBIndexWarnOnce("saveFailed", "dedup index write failed — dedup state will reset on restart");
    }
  }

  /**
   * Record only meaningful outcomes. Returns false for empty/low-signal input.
   */
  record({ task, result, evidence = [], tags = [] } = {}) {
    if (!this.knowledgePath) return false;
    const taskText = _maskSecrets(String(task || "").trim());
    const resultText = _maskSecrets(String(result || "").trim());
    if (taskText.length < 20 || resultText.length < 80) return false;
    // [R10-F001 2026-10-09] Evidence gate — a "success experience" with zero
    // verifiable evidence is an unverifiable claim. Acceptance contract:
    // "無證據不當成功經驗". Tool-output evidence is what lets a future agent
    // re-verify the outcome; without it the KNOWLEDGE.md entry is hearsay.
    // [R10-F006 2026-10-11] Evidence must be *successful* evidence. The gate
    // previously accepted any 20+ char blob, so a failing run
    // ("FAILED: 13 failed, 0 passed — exit code 1") was recorded as a success
    // experience and promoted into KNOWLEDGE.md for future agents to trust.
    // Acceptance contract: 錯誤結果唔升格成功經驗. Requires >=1 clean item.
    const _cleanEvidence = Array.isArray(evidence)
      ? evidence.filter((item) => {
          if (!item) return false;
          const out = item.output !== undefined ? item.output : item;
          const txt = _evidenceToText(out);
          return txt.trim().length >= 20 && !_evidenceFailureSignal(txt);
        })
      : [];
    if (_cleanEvidence.length === 0) return false;

    // Dedup: same task fingerprint already recorded = skip silently
    const fp = _fingerprint(task);
    if (this._index.seen[fp]) return false;
    this._index.seen[fp] = new Date().toISOString();


// [2026-09-19] Safe serialization — prevents '[object Object]' garbage from
// polluting KNOWLEDGE.md and downstream memory mirroring.
function _evidenceToText(v) {
  try {
    if (v == null) return "";
    if (typeof v === "string") return v;
    if (typeof v === "object") {
      // Prefer the most informative fields when present
      if (typeof v.stdout === "string" && v.stdout.trim()) return v.stdout.trim().slice(0, 500);
      if (typeof v.content === "string" && v.content.trim()) return v.content.trim().slice(0, 500);
      if (typeof v.message === "string" && v.message.trim()) return v.message.trim().slice(0, 500);
      if (typeof v.error === "string" && v.error.trim()) return v.error.trim().slice(0, 500);
      const s = JSON.stringify(v);
      return (s && s !== "{}" && s !== "[]") ? s.slice(0, 500) : "";
    }
    return String(v);
  } catch (_) { return ""; }
}

    const evidenceText = _cleanEvidence
      .slice(0, 6)
      .map((item) => `- ${(item && item.tool) || "evidence"}: ${_maskSecrets(_evidenceToText(item.output !== undefined ? item.output : item).slice(0, 500))}`)
      .join("\n");
    const section = [
      `\n## Outcome — ${new Date().toISOString()}`,
      `- **Task:** ${taskText.slice(0, 600)}`,
      `- **Result:** ${resultText.slice(0, 1600)}`,
      tags.length ? `- **Tags:** ${tags.map((tag) => String(tag).slice(0, 60)).join(", ")}` : "",
      evidenceText ? `- **Evidence:**\n${evidenceText}` : "",
    ].filter(Boolean).join("\n") + "\n";

    try {
      fs.mkdirSync(path.dirname(this.knowledgePath), { recursive: true });
      if (!fs.existsSync(this.knowledgePath)) {
        fs.writeFileSync(this.knowledgePath, "# YOY Knowledge Base\n", "utf8");
      }
      fs.appendFileSync(this.knowledgePath, section, "utf8");
      this._saveIndex();
      return true;
    } catch (_) {
      return false;
    }
  }
}

module.exports = OutcomeLearning;
OutcomeLearning.__getLaneBIndexIssuesForTest = () => ({ counters: { ...laneBIndexIssues }, warned: { ...laneBIndexWarned } });
