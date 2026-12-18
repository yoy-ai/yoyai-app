/**
 * NightShift — Daybreak Report (morning delivery for the overnight run)
 *
 * Reads the MissionStore ledger for last night's NightShift mission and
 * renders a single compact morning brief: what ran, what's done, what's
 * blocked-on-you, plus evidence (files/commits) where recorded.
 *
 * Pure rendering — takes the store data / scheduler log as injected args,
 * zero IO of its own, so it is trivially testable.
 */

const { UNIT_STATUS, MISSION_STATUS } = require("../ame/mission-store");

/** Short human status for one unit. */
function unitLine(u, evidence) {
  const ev = evidence && evidence[u.id] ? ` · 證據: ${evidence[u.id]}` : "";
  switch (u.status) {
    case UNIT_STATUS.DONE:
      return `✅ ${u.title}${ev}`;
    case UNIT_STATUS.PARKED:
      return `⏸️ ${u.title} — 等你處理${u.note ? `（${u.note}）` : ""}`;
    case UNIT_STATUS.BLOCKED:
      return `⛔ ${u.title} — 阻塞${u.note ? `（${u.note}）` : ""}`;
    case UNIT_STATUS.REVIEW:
      return `🔍 ${u.title} — 等你 review`;
    case UNIT_STATUS.RUNNING:
      return `🔄 ${u.title} — 未完（通宵中止，可以今晚繼續）`;
    case UNIT_STATUS.PENDING:
      return `⬜ ${u.title} — 未開始`;
    default:
      return `• ${u.title}`;
  }
}

/**
 * Build the Daybreak morning brief.
 * @param {object} args
 * @param {object} args.mission      - loaded mission data from MissionStore.load()
 * @param {Array}  [args.sessionLog] - scheduler log[] from run() (sessions, decisions)
 * @param {Date}   [args.now]
 * @param {object} [args.evidence]   - { unitId: "evidence text" }
 * @returns {{ok, text, counts, missionId, decisions}|{ok:false, text}}
 */
function buildDaybreak({ mission, sessionLog = [], now = new Date(), evidence = {} }) {
  if (!mission || !mission.id) {
    return { ok: false, text: "NightShift：尋晚冇開通宵任務。" };
  }

  const units = mission.units || [];
  const counts = {
    done: units.filter((u) => u.status === UNIT_STATUS.DONE).length,
    parked: units.filter((u) => u.status === UNIT_STATUS.PARKED).length,
    blocked: units.filter((u) => u.status === UNIT_STATUS.BLOCKED).length,
    review: units.filter((u) => u.status === UNIT_STATUS.REVIEW).length,
    pending: units.filter((u) => u.status === UNIT_STATUS.PENDING).length,
    running: units.filter((u) => u.status === UNIT_STATUS.RUNNING).length,
    total: units.length,
  };

  const lines = [];
  lines.push(
    `☀️ Daybreak Report — ${now.toLocaleDateString("zh-HK")} ${now.toLocaleTimeString("zh-HK", {
      hour: "2-digit",
      minute: "2-digit",
    })}`,
  );
  lines.push(`任務：${mission.objective || mission.id}`);
  lines.push("");

  if (mission.status === MISSION_STATUS.DRAFT) {
    lines.push("⏸️ 呢個 mission 仲喺 DRAFT（等你批准）— 通宵冇行過任何嘢。");
    return { ok: true, text: lines.join("\n"), counts, missionId: mission.id, decisions: [] };
  }

  const suffix =
    (counts.parked ? ` · ⏸️ ${counts.parked} 等你` : "") +
    (counts.blocked ? ` · ⛔ ${counts.blocked} 阻塞` : "") +
    (counts.review ? ` · 🔍 ${counts.review} 待 review` : "") +
    (counts.pending ? ` · ⬜ ${counts.pending} 未開始` : "");
  lines.push(`進度：✅ ${counts.done}/${counts.total} 完成${suffix}`);
  lines.push("");
  lines.push("逐項：");
  for (const u of units) lines.push(unitLine(u, evidence));

  // Session trail (from scheduler log): one line per session.
  const decisions = sessionLog.map((s) => ({
    session: s.session,
    decision: s.decision,
    reason: s.reason || "",
    summary: s.summary || "",
  }));
  if (decisions.length) {
    lines.push("");
    lines.push("通宵軌跡：");
    for (const d of decisions) {
      const dec = String(d.decision || "");
      const stop = /^(STOP_|stop-)/.test(dec)
        ? ` → ${dec.replace(/^STOP_/, "").replace(/^stop-/, "")}`
        : "";
      lines.push(`• Session ${d.session}${stop}${d.summary ? ` — ${d.summary}` : ""}`);
    }
  }

  lines.push("");
  lines.push("詳細 ledger：");
  lines.push(`  ~/.yoy/missions/${mission.id}/`);

  return { ok: true, text: lines.join("\n"), counts, missionId: mission.id, decisions };
}

module.exports = { buildDaybreak, unitLine };
