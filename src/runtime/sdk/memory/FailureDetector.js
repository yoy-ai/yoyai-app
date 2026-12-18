/**
 * FailureDetector.js
 * Detects failures and automatically captures them for learning
 * Part of Phase 2: Automatic Triggers
 * Author: Brian Lee
 * Interface fix: Charles Hill — uses real file-based memory + MemoryMetadata (PR #162)
 */

const fs = require("fs");
const path = require("path");

class FailureDetector {
  constructor(dataDir, memoryMetadata = null) {
    this.dataDir = dataDir;
    this.memoryMetadata = memoryMetadata;
  }

  detectFailure(text, context = {}) {
    if (!text) return null;
    // [2026-12-09] The agent's own reply is the OUTCOME of a turn, not evidence
    // that the turn failed. It routinely says "crash", "error" and "fixed" about
    // something it already repaired — and its first 200 chars were then written
    // to disk as a "failure" (43% of a 364-file week). Failures are reported by
    // tool output and runtime signals, never by the reply that summarises them.
    if (context.source === "assistant_reply") return null;
    const failureType = this.identifyFailureType(text);
    if (!failureType) return null;
    return {
      timestamp: new Date().toISOString(),
      type: failureType,
      severity: this.calculateSeverity(text),
      description: text.substring(0, 200),
      // The error text IS the evidence of what broke — carry it so
      // captureFailure()'s evidence gate can verify the record.
      evidence: String(text).slice(0, 600),
      resolution: this.extractResolution(text),
    };
  }

  identifyFailureType(text) {
    // [Multilingual 2026-08-23] EN + Cantonese + Mandarin (+JA/KO core terms).
    // Same pattern as emotional-engine: heuristics for user's core languages,
    // everything else flows through LLM-based paths.
    if (/error|exception|crash|錯誤|出錯|錯咗|死機|閃退|エラー|오류|错误|出错/i.test(text)) return "error";
    if (/timeout|hang|freeze|超時|逾時|卡死|當機|タイムアウト|시간 초과|超时/i.test(text)) return "timeout";
    if (/blocked|stuck|unable|擋住|被擋|無法|唔到|卡住|不能|できません|안 됨|无法|不行/i.test(text)) return "blocker";
    if (/not work|fail|broke|唔得|壞咗|壞了|失效|失敗|失败|실패|壊れた/i.test(text)) return "functionality";
    if (/invalid|incorrect|wrong|唔啱|不對|不对|不正確|不正确/i.test(text)) return "logic";
    return null;
  }

  calculateSeverity(text) {
    if (/critical|fatal|crash|嚴重|致命|死機|クリティカル|치명적|严重/i.test(text)) return "critical";
    if (/error|fail|blocked|錯誤|失敗|出錯|被擋|错误|失败/i.test(text)) return "high";
    if (/warn|issue|problem|警告|問題|有問題|问题/i.test(text)) return "medium";
    return "low";
  }

  extractResolution(text) {
    for (const line of text.split("\n")) {
      if (/fix|solution|resolved|修好|修復|搞掂|解決|修正|解決済み|해결|修复|解决/i.test(line)) return line.trim();
    }
    return null;
  }

  async captureFailure(failure) {
    if (!failure) return false;
    if (failure.severity === "low") return false;
    // [P0 2026-08-23] Substance gate: one-word/one-line descriptions are noise
    if (!failure.description || failure.description.trim().length < 20) return false;
    // [2026-12-09] Evidence gate: "X failed" with nothing behind it is a claim,
    // not a record. Another agent cannot act on it and it cannot be verified.
    // Evidence is the tool output / error text that shows WHAT broke.
    const evidence = failure.evidence;
    const evidenceText = evidence == null ? "" : typeof evidence === "string" ? evidence : JSON.stringify(evidence);
    if (evidenceText.trim().length < 5) return false;
    const key = `failure_${failure.type}_${Date.now()}`;
    const value =
      "# Failure: " +
      failure.type +
      " (" +
      failure.severity +
      ")\n\n" +
      failure.description +
      "\n\n**Evidence:** " +
      evidenceText.slice(0, 600) +
      (failure.resolution ? "\n\n**Resolution:** " + failure.resolution : "");
    await this._writeMemory(key, value, { domain: "lessons", priority: "high", tags: ["failure", failure.type] });
    return true;
  }

  async _writeMemory(key, value, { domain = "personal", priority = "normal", tags = [] } = {}) {
    // [P0 Fix 2026-08-23] Same unification as LessonExtractor: failures belong in
    // dci/learning (DCI file map discovery), never the memories root. Guards:
    // Jest workers stay in tmpDir; missing dataDir never leaks to shared hub.
    const { getDciLearningDir, getDataDir } = require("../../paths");
    let memDir;
    if (process.env.JEST_WORKER_ID || process.env.VITEST || !this.dataDir) {
      memDir = path.join(this.dataDir || getDataDir(), "profile", "memories", "dci", "learning");
    } else {
      memDir = getDciLearningDir(this.dataDir);
    }
    // [2026-11-03 Boss directive] SOURCE-LEVEL ADMISSION GATE.
    // Audit of ~/YOY/internal-docs/learning: 16,090 files, 47.5% under 1KB
    // (conversation fragments, heartbeats, probe records, restart dialogue).
    // Rejecting HERE stops garbage before it costs disk, an embedding call,
    // and LLM context budget — which is why real lessons were being buried.
    // Conservative by design: only positive evidence of noise is rejected.
    const _admit = require("./lesson-admission-gate").admitLesson({ key, value, kind: domain });
    if (!_admit.admit) {
      try {
        const _c = require("./memory-counters").getCounters({ dciDir: path.dirname(memDir) });
        if (_c && _c.inc) {
          _c.inc("lesson_rejected");
          _c.inc("lesson_rejected_" + _admit.reason);
        }
      } catch (_) {
        /* counters are optional */
      }
      return false;
    }
    fs.mkdirSync(memDir, { recursive: true });
    const mdContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    fs.writeFileSync(path.join(memDir, key + ".md"), mdContent, "utf8");
    if (this.memoryMetadata) {
      this.memoryMetadata.recordMemory(key, { value, domain, priority, tags, source: "failure_detector" });
    }
  }
}

module.exports = FailureDetector;
