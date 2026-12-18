/**
 * ame-status.js — one honest answer to "is AME actually going to do anything tonight?"
 *
 * WHY (2026-11-22 AME review F6): AME/NightShift only runs when a mission is ARMED, and arming is a human confirmation
 * (offer → confirm → armed, gated by pro-feature-gate.js). Nothing surfaced that state, so "AME is broken" and "AME is
 * not armed" looked identical from outside — and the 28-day store proved the cost: 37 missions sat "active" while
 * nothing executed, and the only reason anyone could give was a guess.
 *
 * This module answers four questions without reading source:
 *   installed  — is the NightShift wiring present at all
 *   armed      — is there an active mission id (the thing that makes a run possible)
 *   reason     — why not, in the words the runtime would use ("not-armed")
 *   missions   — how many missions are live vs abandoned vs complete
 *
 * It reads state; it never arms anything. Arming stays a human decision.
 *
 * Usage: node src/runtime/ame/ame-status.js --data-dir <agentDataDir>
 */
const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");

/** Mission dirs to probe: canonical workspace/missions first, pre-zone data-dir root as legacy. */
function missionDirs(dataDir) {
  const ws = getPath("workspace", dataDir);
  return [getPath("workspaceMissions", dataDir), path.join(path.dirname(ws), "missions")];
}

/** Read nightshift-state.json tolerantly; absence means "never armed", not "error". */
function readNightshiftState(dataDir) {
  const ws = getPath("workspace", dataDir); // canonical writer location (runtime-wiring.js)
  const candidates = [path.join(ws, "nightshift-state.json"), path.join(path.dirname(ws), "nightshift-state.json")];
  for (const f of candidates) {
    try {
      return { file: f, state: JSON.parse(fs.readFileSync(f, "utf8")) };
    } catch {
      /* try next */
    }
  }
  return { file: null, state: null };
}

/** Count missions by status in the first mission dir that exists. */
function countMissions(dataDir) {
  const counts = { active: 0, complete: 0, abandoned: 0, other: 0, dir: null };
  for (const dir of missionDirs(dataDir)) {
    if (!fs.existsSync(dir)) continue;
    counts.dir = dir;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, e.name, "mission.json"), "utf8"));
        const s = String(m.status || "").toLowerCase();
        if (s === "active") counts.active++;
        else if (s === "complete") counts.complete++;
        else if (s === "abandoned") counts.abandoned++;
        else counts.other++;
      } catch {
        counts.other++;
      }
    }
    break;
  }
  return counts;
}

/**
 * @param {object} opts { dataDir }
 * @returns {{installed:boolean, armed:boolean, reason:string, since:string|null, missions:object, stateFile:string|null}}
 */
function ameStatus(opts = {}) {
  const dataDir = opts.dataDir;
  if (!dataDir) {
    return { installed: false, armed: false, reason: "no-data-dir", since: null, missions: null, stateFile: null };
  }
  const { file, state } = readNightshiftState(dataDir);
  const missions = countMissions(dataDir);

  if (!state) {
    return {
      installed: false,
      armed: false,
      reason: "nightshift never initialised (no state file) — AME has not run here",
      since: null,
      missions,
      stateFile: null,
    };
  }

  const activeId = state.activeMissionId || null;
  return {
    installed: true,
    armed: !!activeId,
    reason: activeId ? "armed" : "not-armed (no confirmed mission; arming is a human action)",
    since: state.armedAt || state.updatedAt || null,
    missions,
    stateFile: file,
  };
}

/** One line, the way it should appear in an agent's own status. */
function formatStatus(s) {
  if (!s) return "AME: unknown";
  const m = s.missions || {};
  return (
    `AME armed: ${s.armed ? "YES" : "no"} · ${s.reason} · ` +
    `missions active ${m.active || 0} / abandoned ${m.abandoned || 0} / complete ${m.complete || 0}`
  );
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--data-dir");
  const dataDir = i >= 0 ? argv[i + 1] : process.env.YOY_DATA_DIR;
  const s = ameStatus({ dataDir });
  if (argv.includes("--json")) console.log(JSON.stringify(s, null, 1));
  else console.log(formatStatus(s));
}

module.exports = { ameStatus, formatStatus, readNightshiftState, countMissions };
