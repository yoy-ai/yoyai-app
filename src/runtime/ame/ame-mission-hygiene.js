/**
 * ame-mission-hygiene.js — find missions that will never run again and give them a terminal state.
 *
 * WHY (2026-11-22 AME review F1/F2): the mission store contained 40 missions in a 28-day window, 37 of them
 * "active". Thirty of those were named `stub27`…`stub30` — created in one minute by an agent exercising the planner
 * — with five pending units each. From outside, "active" meant running, waiting, and dead at the same time, so every
 * count computed from the store was wrong: 181 "open units" of which 150 were phantom.
 *
 * This is the sweep that makes the state honest. It does NOT delete anything: a mission is marked ABANDONED with a
 * reason and a timestamp, so it stops counting as live work while staying auditable.
 *
 * Two rules, deliberately boring:
 *   1. STUB  — objective/title matches the debris pattern (default /\bstub\d+\b/i) and it has no decided unit.
 *   2. IDLE  — status ACTIVE, no unit activity for N days (default 7), and nothing decided in that window.
 *
 * Usage: node src/runtime/ame/ame-mission-hygiene.js --dir <missionsDir> [--apply] [--days 7]
 * Exit: 0 always (a hygiene pass never fails a build); prints what it would do, or what it did.
 */
const fs = require("fs");
const path = require("path");
const { MissionStore, MISSION_STATUS, UNIT_STATUS } = require("./mission-store");

const DEFAULT_STUB = /\bstub\s*-?\s*\d+\b/i;
const DECIDED = new Set([UNIT_STATUS.DONE, UNIT_STATUS.PARKED, UNIT_STATUS.BLOCKED]);

function classify(mission, opts = {}) {
  const stubRe = opts.stubPattern || DEFAULT_STUB;
  const days = Number(opts.days) > 0 ? Number(opts.days) : 7;
  const status = String(mission.status || "").toLowerCase();

  if (status === MISSION_STATUS.ABANDONED || status === MISSION_STATUS.COMPLETE) return null;

  const units = mission.units || [];
  const decided = units.filter((u) => DECIDED.has(u.status)).length;
  const text = String(mission.objective || mission.title || "");

  if (stubRe.test(text) && decided === 0) {
    return { reason: `stub debris: objective matches ${stubRe} with 0 decided units` };
  }

  const updated = Number(mission.updatedAt || mission.createdAt || 0);
  const ageDays = updated ? (Date.now() - updated) / 86400000 : Infinity;
  if (status === MISSION_STATUS.ACTIVE && ageDays >= days && decided === 0) {
    return { reason: `idle ${Math.floor(ageDays)}d with 0 decided units` };
  }
  return null;
}

/** Sweep a missions directory. Returns { scanned, abandoned: [{id, reason}] }. */
function sweep(missionsDir, opts = {}) {
  const apply = !!opts.apply;
  const out = { scanned: 0, abandoned: [] };
  let entries = [];
  try {
    entries = fs.readdirSync(missionsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(missionsDir, e.name);
    const file = path.join(dir, "mission.json");
    if (!fs.existsSync(file)) continue;
    out.scanned++;
    let mission;
    try {
      mission = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const verdict = classify(mission, opts);
    if (!verdict) continue;
    out.abandoned.push({ id: mission.id || e.name, reason: verdict.reason });
    if (apply) {
      try {
        const store = new MissionStore({ dir });
        store.markAbandoned(verdict.reason);
      } catch (err) {
        out.abandoned[out.abandoned.length - 1].error = err.message;
      }
    }
  }
  return out;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const dirIdx = argv.indexOf("--dir");
  const dir = dirIdx >= 0 ? argv[dirIdx + 1] : null;
  if (!dir) {
    console.log("usage: node ame-mission-hygiene.js --dir <missionsDir> [--apply] [--days 7]");
    process.exit(0);
  }
  const daysIdx = argv.indexOf("--days");
  const result = sweep(dir, {
    apply: argv.includes("--apply"),
    days: daysIdx >= 0 ? Number(argv[daysIdx + 1]) : undefined,
  });
  console.log(`scanned ${result.scanned} mission(s); ${argv.includes("--apply") ? "abandoned" : "would abandon"} ${result.abandoned.length}`);
  for (const a of result.abandoned.slice(0, 20)) console.log(`  ${a.id}: ${a.reason}${a.error ? " [ERROR " + a.error + "]" : ""}`);
}

module.exports = { sweep, classify };
