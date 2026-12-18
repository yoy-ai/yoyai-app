/**
 * AME Wave G13 — User Report Layer
 * ═══════════════════════════════════════════════════════════════════════════
 * The mission engine is invisible by default: it runs in the background and
 * only spoke at the very end (MissionHost._onStop). This module turns raw AME
 * events/state into HUMAN-FACING messages so the user always knows:
 *
 *   1. Proposal   — before a mission runs: what it will do + confirm gate.
 *   2. Heartbeat   — per session: "Session 3 · 5/12 · just finished <unit>".
 *   3. Status      — on demand: "what is the mission doing right now?".
 *   4. Dedup       — if a mission is already running, report status instead
 *                    of spawning a duplicate (stops the user-driven chaos).
 *
 * Pure functions (no I/O, no deps) so they are trivially unit-testable and can
 * be wired anywhere: MissionHost._emit, the scheduler event bus, or the LLM
 * tools. Nothing here touches the engine's control flow — it is presentation.
 */


function _unitTitle(unit) {
  if (!unit) return "unit";
  return unit.title || unit.name || unit.id || "unit";
}

function _counts(units) {
  const c = { total: 0, done: 0, running: 0, pending: 0, parked: 0, blocked: 0, review: 0 };
  for (const u of units || []) {
    c.total++;
    const s = (u && u.status) || "pending";
    if (c[s] !== undefined) c[s]++;
  }
  return c;
}

/** Extract a short, human-readable note from a unit (never throws). */
function _noteOf(unit) {
  if (!unit) return "";
  const r = unit.result;
  if (r == null) return String(unit.note || unit.reason || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (typeof r === "string") return r.replace(/\s+/g, " ").trim().slice(0, 200);
  return String(r.note || r.summary || r.message || "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/**
 * 1) PROPOSAL CARD — shown BEFORE a mission is confirmed/run.
 * @param {object} mission { id, objective, plan|units, status }
 * @returns {string} a user-facing proposal message
 */
function formatProposal(mission = {}) {
  const units = mission.plan && mission.plan.units ? mission.plan.units : mission.units || [];
  const c = _counts(units);
  const id = mission.id || "(new mission)";
  const objective = mission.objective || "(no objective)";
  const lines = [];
  lines.push(`🧭 我建議用 **AME（自主任務引擎）**幫你跟進呢件事：`);
  lines.push(``);
  lines.push(`**目標**：${objective}`);
  lines.push(`**計劃**：${c.total} 個步驟`);
  if (units.length) {
    lines.push(``);
    const preview = units.slice(0, 6).map((u, i) => `  ${i + 1}. ${_unitTitle(u)}`);
    lines.push(...preview);
    if (units.length > 6) lines.push(`  … 仲有 ${units.length - 6} 步`);
  }
  lines.push(``);
  lines.push(`我會**全自動一步步做到完**，中途卡住會自動跳去下一步，最後先同你埋單。`);
  lines.push(`你唔使一路督我 —— 想知進度隨時問「做緊乜」就得。`);
  lines.push(``);
  lines.push(`👉 覆「**搞掂佢**」我就開始；覺得唔使咁複雜覆「**唔使**」就得。（任務 id: ${id}）`);
  return lines.join("\n");
}

/**
 * 2) HEARTBEAT — one line per session so the user sees movement.
 * @param {object} event { missionId, type, session, done, total, unit, counts, decision, reason }
 * @returns {string|null} a compact progress line (or null if not worth showing)
 */
function formatHeartbeat(event = {}) {
  const id = event.missionId || "mission";
  const counts = event.counts || {};
  const done = event.done != null ? event.done : counts.done;
  const total = event.total != null ? event.total : counts.total;
  const session = event.session != null ? event.session : event.sessions;
  const type = event.type || "";

  // Terminal events are handled by formatTerminal — skip here.
  if (type === "stop" || type === "complete" || event.decision) return null;
  // Only surface GENUINE progress — never fire on lock / boundary / no-op events.
  // Only fire on GENUINE progress: a unit finished or counts advanced.
  // (session-start alone is not progress — a LOCKED mission must stay silent.)
  const _progressed = !!event.unit || (counts && Number(counts.done) > 0);
  if (!_progressed) return null;

  const progress = total ? `${done || 0}/${total}` : "…";
  const sess = session ? `Session ${session} · ` : "";
  const what = event.unit ? ` · 啱啱搞掂「${_unitTitle(event.unit)}」${_noteOf(event.unit) ? `：${_noteOf(event.unit)}` : ""}` : "";
  const parked = counts.parked ? ` · ${counts.parked} 個卡住已 park` : "";
  return `🌀 ${id} — ${sess}${progress}${what}${parked}`;
}

/**
 * 3) STATUS — on demand: "what is the mission doing right now?"
 * @param {object} status { id, objective, status, units, cursor, lastAction }
 * @returns {string}
 */
function formatStatus(status = {}) {
  if (!status || (!status.id && !status.units)) {
    return `ℹ️ 而家冇進行緊嘅 AME mission。`;
  }
  const id = status.id || "mission";
  const c = _counts(status.units || []);
  const state = status.status || "active";
  const lines = [];
  lines.push(`📊 **${id}** — 狀態：${state}`);
  if (status.objective) lines.push(`目標：${status.objective}`);
  lines.push(`進度：${c.done}/${c.total} 完成` + (c.parked ? ` · ${c.parked} park` : "") + (c.running ? ` · ${c.running} 執行緊` : ""));
  const next = (status.units || []).find((u) => u && u.status === "running") ||
    (status.units || []).find((u) => u && u.status === "pending");
  if (next) lines.push(`下一步：${_unitTitle(next)}`);
  lines.push(`我一路喺後台推進緊，唔使你督。`);
  return lines.join("\n");
}

/**
 * 4) DEDUP GUARD — is a mission already running for this objective/id?
 * @param {object} host  MissionHost (has isRunning/activeMissions/lastResult)
 * @param {string} missionId
 * @returns {{ duplicate:boolean, message:string }}
 */
function dedupCheck(host, missionId) {
  if (!host || !missionId || typeof host.isRunning !== "function") {
    return { duplicate: false, message: "" };
  }
  if (host.isRunning(missionId)) {
    return {
      duplicate: true,
      message: `⚠️ 呢個 mission（${missionId}）**已經喺度跑緊**，我唔會開多個重複。想知進度？問我「做緊乜」就得。`,
    };
  }
  return { duplicate: false, message: "" };
}

/**
 * Optional: terminal summary line (richer than the old _onStop one-liner).
 * @param {object} summary { missionId, decision, sessions, reason }
 */
function formatTerminal(summary = {}) {
  const id = summary.missionId || "mission";
  const s = summary.sessions || 0;
  const d = String(summary.decision || "").toLowerCase();
  if (d.includes("complete")) return `✅ Mission「${id}」已完成（${s} 個 session）—— 全部步驟搞掂。`;
  if (d.includes("review")) return `🖐 Mission「${id}」有結果等你 review 先再繼續。`;
  if (d.includes("deadend")) return `⚠️ Mission「${id}」淨返嘅步驟被卡住咗（依賴牆）—— 需要你出手。`;
  if (d.includes("budget")) return `⏸ Mission「${id}」去到時間上限，下次開機會自動接力。`;
  if (d.includes("error")) return `❌ Mission「${id}」出錯：${summary.reason || "unknown"}。`;
  return `ℹ️ Mission「${id}」停低咗（${d || "unknown"}）。`;
}

/**
 * 5) UNIT-DONE — a substantive per-unit line: what was done + why/finding.
 * @param {object} unit { title|name|id, status, result|note }
 * @returns {string}
 */
function formatUnitDone(unit = {}) {
  const title = _unitTitle(unit);
  const note = _noteOf(unit);
  const s = unit.status || "done";
  const icon = s === "review" ? "🖐" : s === "parked" ? "⏸" : s === "blocked" ? "⛔" : "✅";
  return note ? `${icon} ${title} — ${note}` : `${icon} ${title}（完成）`;
}

/**
 * 6) PASS SUMMARY — end-of-session recap so the user sees direction, not a tick.
 * @param {object} entry { missionId, session, counts|done|total, summary }
 * @returns {string|null}
 */
function formatPassSummary(entry = {}) {
  const id = entry.missionId || "mission";
  const counts = entry.counts || {};
  const done = entry.done != null ? entry.done : counts.done;
  const total = entry.total != null ? entry.total : counts.total;
  const sess = entry.session != null ? `Session ${entry.session}` : "一個 pass";
  const prog = total ? ` · ${done || 0}/${total}` : "";
  const raw = entry.summary ? String(entry.summary).replace(/\s+/g, " ").trim() : "";
  const summary = raw ? ` — ${raw.length > 240 ? raw.slice(0, 239) + "…" : raw}` : "";
  if (!prog && !summary) return null;
  return `📊 ${id} — ${sess}${prog}${summary}`;
}

module.exports = {
  formatProposal,
  formatHeartbeat,
  formatStatus,
  dedupCheck,
  formatTerminal,
  formatUnitDone,
  formatPassSummary,
};
