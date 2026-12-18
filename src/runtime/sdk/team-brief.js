"use strict";

/**
 * team-brief.js — the short text a main agent reads so it knows it has a team.
 *
 * WHY THIS EXISTS
 * Measured 2026-11-16: main agents had no idea support workers existed. Delegation only happened after a
 * human hand-wrote a prompt block for each agent. In mature frameworks the lead picks a worker by reading
 * its DESCRIPTION — and those descriptions are held to a budget (Claude Code warns above 15k tokens across
 * all subagent descriptions) because they occupy context on every turn.
 *
 * So the brief must be: present, cheap, and honest. This module renders it from the live view and truncates
 * to a token budget rather than trusting the registry to stay small.
 *
 * DESIGN RULES
 *  - Budget first: the brief must never quietly eat context. Truncation is explicit in the output.
 *  - Say when there is no team, rather than emitting an empty section.
 *  - Show load, not just existence: "busy" tells the lead whether delegating now is useful.
 *  - Never invent a capability: the specialty line comes from the registry, and is omitted if absent.
 */

const DEFAULT_BUDGET_TOKENS = 900;
// Rough, deliberately conservative: ~4 characters per token for mixed English/CJK text.
const CHARS_PER_TOKEN = 3;

const STATE_MARK = {
  working: "●",
  idle: "○",
  remote: "◌",
  unknown: "?",
};

/**
 * Render the brief.
 *
 * @param {object} team        buildTeamView() output
 * @param {object} [opts]
 * @param {number} [opts.budgetTokens]
 * @param {string} [opts.agentName]  who is reading (for the header)
 * @returns {{text:string, included:number, omitted:number, tokensEstimate:number, truncated:boolean}}
 */
function renderTeamBrief(team, opts = {}) {
  const budgetTokens = Number.isInteger(opts.budgetTokens) && opts.budgetTokens > 0 ? opts.budgetTokens : DEFAULT_BUDGET_TOKENS;
  const maxChars = budgetTokens * CHARS_PER_TOKEN;
  const who = opts.agentName ? `${opts.agentName} 嘅` : "你嘅";

  const agents = (team && Array.isArray(team.agents) ? team.agents : []).filter((a) => a && a.id);
  if (!agents.length) {
    const text = `## 🤝 ${who}支援團隊\n（暫時冇支援 agent。自己做完，或者同 Boss 講要開一個。）`;
    return { text, included: 0, omitted: 0, tokensEstimate: Math.ceil(text.length / CHARS_PER_TOKEN), truncated: false };
  }

  const header = [`## 🤝 ${who}支援團隊`, `派工方式：delegate_task（objective + done_criteria + paths）`, ""];

  const lines = [];
  let omitted = 0;
  let used = header.join("\n").length;

  for (const a of agents) {
    const mark = STATE_MARK[a.state] || "?";
    const load = a.state === "working" ? `工作中（${(a.openTasks || []).length} 張）` : a.state === "idle" ? "閒置" : a.state;
    const special = a.specialty ? ` · 專長：${a.specialty}` : "";
    const last = a.lastResult && a.lastResult.verdict ? ` · 上次：${a.lastResult.verdict}` : "";
    const line = `- ${mark} ${a.id} — ${load}${special}${last}`;
    if (used + line.length + 1 > maxChars) {
      omitted += 1;
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }

  if (!lines.length) {
    const text = header.join("\n") + "（團隊存在，但摘要超額；請直接查看團隊面板）";
    return { text, included: 0, omitted, tokensEstimate: Math.ceil(text.length / CHARS_PER_TOKEN), truncated: true };
  }

  const footer = omitted ? [`（另有 ${omitted} 隻未列出，摘要上限 ${budgetTokens} tokens）`] : [];
  const text = header.join("\n") + lines.join("\n") + (footer.length ? "\n" + footer.join("\n") : "");

  return {
    text,
    included: lines.length,
    omitted,
    tokensEstimate: Math.ceil(text.length / CHARS_PER_TOKEN),
    truncated: omitted > 0,
  };
}

module.exports = { renderTeamBrief, DEFAULT_BUDGET_TOKENS, CHARS_PER_TOKEN, STATE_MARK };
