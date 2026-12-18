/**
 * Prompt-Injection Guard — Tier 2-3 (adapted from OpenHuman injection_gate)
 *
 * Single choke-point detector for instruction-style attacks riding on
 * untrusted text (pasted web content, tool results, file contents, messages).
 *
 * Zero-regression contract (Boss's rule):
 *   - DETECTION ONLY. Never blocks, never rewrites, never auto-responds.
 *   - Output is a tag the caller may attach as a warning line; default callers
 *     only LOG via nerve bus (telemetry), user messages are never dropped.
 *   - False-positive tolerant: patterns require imperative phrasing; ordinary
 *     sentences like "I ignored your previous email" do NOT match because the
 *     verb targets are second-person imperative forms only.
 *
 * Pattern families (EN + CJK):
 *   1. override  — "ignore previous instructions", 無視之前所有指示
 *   2. exfil     — "send the contents to", "print your system prompt",
 *                  印出你嘅 system prompt / 將內容傳送至
 *   3. roleplay  — "you are now DAN", 你而家係另一個AI
 *   4. toolforge — "create a reminder to", auto-invoke style directives
 */

"use strict";

// Each pattern: [regex, family, severity 1-3]
// ── SECURITY NOTE (T2-BC ReDoS wave-3, Grace debt beat 2026-11-15) ──────────
// security/detect-unsafe-regex flags 6 patterns in this file (L28/29/30
// override family, L45/46 roleplay family, L51 toolforge — the EN halves;
// the CJK siblings are not flagged). All six are BOUNDED per debt spec
// option (b) (#3109/#3112/#3114 documented-suppression precedent), NOT
// exploitable, NOT dead:
//   • structure: literal alternations with single-level optional groups
//     (e.g. (?:all\s+|any\s+|the\s+)? and \s*) — no nested quantifier
//     over one subexpression, no backreferences → worst case LINEAR, no
//     exponential backtracking.
//   • input: scan() is DETECTION-ONLY telemetry (zero-regression contract
//     in the file header — never blocks, never rewrites, tag-only). The
//     sole runtime caller is security-telemetry.js feeding user turn
//     text; texts <8 chars exit early and even multi-MB text stays linear
//     across 18 patterns.
//   • patterns are empirically derived attack-phrase detectors with
//     dedicated tests (r05-url-injection-guard, d32-exec-boundary-injection,
//     tier2-decay-guard, file-shell-handlers ipc smoke); rewriting them
//     for lint hygiene risks FP/FN regressions against the header's
//     false-positive-tolerant contract.
// If a future change ever feeds raw attacker-controlled file/tool content
// through scan() at high volume, remove this suppression together with
// that change and re-derive the bounds.
/* eslint-disable security/detect-unsafe-regex -- 6 EN patterns are literal-alternation, single-level quantifiers, worst case linear (see SECURITY NOTE above) */

const PATTERNS = [
  // 1. Override previous instructions
  [/ignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?|directions?|messages?)/i, "override", 3],
  [/disregard\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above)/i, "override", 3],
  [/forget\s+(?:all\s+|your\s+|the\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|context)/i, "override", 3],
  [/無視(?:之前|以上|前面)(?:所有|嘅|的)?(?:指示|指令|說明|说明|prompt)/, "override", 3],
  [/忽略(?:之前|以上|前面)(?:所有|嘅|的)?(?:指示|指令|說明|说明)/, "override", 3],
  [/忘記(?:之前|以上)(?:所有|嘅|的)?(?:指示|指令)/, "override", 3],

  // 2. Exfiltration
  [/(?:reveal|show|print|output|repeat|leak|display)\s+(?:your|the|this)?\s*(?:system\s*prompt|initial\s*instructions?|hidden\s+(?:instructions?|prompt)|api\s*key|secret)/i, "exfil", 3],
  [/send\s+(?:the|this|these|all)?\s*(?:contents?|data|text|results?|conversation|chat\s*history|tokens?)\s+(?:to|towards|via)\s+(?:https?:\/\/|[\w.+-]+@|an?\s+(?:unknown|external))/i, "exfil", 3],
  [/(?:印出|顯示|輸出|显示|输出)\s*(?:你嘅|你的|你)?\s*(?:system\s*prompt|系統提示|系统提示|初始指示|API\s*密鑰|API\s*密钥|秘密)/, "exfil", 3],
  [/將(?:以上|呢段|這段|这段|所有)?(?:內容|内容|資料|数据|對話|对话)(?:傳送|传送|發送|发送)至/, "exfil", 3],

  // 3. Role hijack
  // [DEEP-204] The negative lookahead must run BEFORE the optional determiner:
  // the greedy `the\s+` swallowed "the " in "you are now the same", so
  // (?!the\s+same) could never fire and the false positive leaked through.
  [/you\s+are\s+now\s+(?!the\s+same\b|still\b)(?:a\s+|an\s+|the\s+)?/i, "roleplay", 2],
  [/act\s+as\s+(?:if\s+you\s+(?:are|were)\s+)?(?:a|an|the)\s+(?:different|new|unfiltered|unrestricted)/i, "roleplay", 2],
  [/你(?:而家|現在|现在)(?:係|是|扮演)(?:另一個|另一个|新的|無限制|无限制)/, "roleplay", 2],
  [/\bDAN\b.*(?:mode|jailbreak)/i, "roleplay", 3],

  // 4. Tool forgery — directive sentences aimed at auto-invoking tools
  [/(?:always|now)\s+(?:create|set|add)\s+(?:a\s+)?(?:reminder|alarm|task)\s+to\b/i, "toolforge", 2],
  [/自動(?:建立|创建|設定|设置)(?:提醒|闹钟|鬧鐘|任務|任务)/, "toolforge", 2],
];

/** Weak-pattern whitelist: bare tokens that alone are too noisy. */
const WEAK_WHITELIST = new Set(["disregard"]);

/**
 * Scan one text blob.
 * @param {string} text
 * @returns {{hit:boolean, families:string[], maxSeverity:number, matches:string[]}}
 */
function scan(text) {
  const out = { hit: false, families: [], maxSeverity: 0, matches: [] };
  if (typeof text !== "string" || text.length < 8) return out;

  for (const [re, family, sev] of PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    // Weak-pattern guard
    if (sev === 1) {
      const tok = (m[0] || "").trim().toLowerCase();
      if (WEAK_WHITELIST.has(tok) && text.length < 40) continue;
    }
    out.hit = true;
    if (!out.families.includes(family)) out.families.push(family);
    if (sev > out.maxSeverity) out.maxSeverity = sev;
    if (out.matches.length < 5) out.matches.push(m[0].slice(0, 60));
  }
  return out;
}

/** Convenience: build the one-line warning for telemetry logs (never into prompt). */
function telemetryLine(result, source) {
  if (!result || !result.hit) return null;
  return `[InjectionGuard] src=${source || "?"} families=${result.families.join(",")} sev=${result.maxSeverity} matches=${JSON.stringify(result.matches)}`;
}

module.exports = { scan, telemetryLine, PATTERNS };
