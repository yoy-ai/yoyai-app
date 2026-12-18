/**
 * NightShift — Facade (intake → offer → confirmed mission → overnight run → daybreak)
 *
 * ─────────────────────────────────────────────────────────────────────────
 * BOSS DIRECTIVE (2026-10-30): "你瞓覺嗰 8 個鐘，變成有產出嘅 8 個鐘。"
 * 瞓前一鍵批准 → AME completion-triggered chain 通宵跑（ scheduler 規矩：
 * 完成一個 session 先 fire 下一個，5s idle，runaway guards）→ 朝早
 * Daybreak Report 交貨。
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Composes the AME engine (store/scheduler) with NightShift intake guards
 * and the Daybreak renderer into one production surface.
 *
 * Runtime wiring is deliberately thin — the host supplies:
 *   - now():     clock (tests inject fixed dates)
 *   - scan():    outstanding-work scanner (returns [{title, semanticKey}])
 *   - deliver(): morning report sink (telegram / app notification)
 *   - run:       per-unit worker (same contract as AME scheduler)
 * NightShift owns: trigger decision → plan → offer → confirm → armed
 * mission → overnight chain → morning report.
 */

const fs = require("fs");
const path = require("path");
const {
  shouldOffer,
  buildNightUnits,
  recordDecline,
  recordOffer,
  nightKey,
} = require("./intake");
const { buildDaybreak } = require("./daybreak");
const { validatePlan, materialise } = require("../ame/mission-planner");
const { MissionStore } = require("../ame/mission-store");
const { MissionScheduler } = require("../ame/mission-scheduler");

/**
 * Create the NightShift controller.
 * @param {object} opts
 * @param {string} opts.missionsRoot - AME missions root dir (one subdir per mission)
 * @param {string} opts.stateFile    - nightshift trigger-state file (JSON)
 * @param {(unit, ctx) => any} opts.run - per-unit worker (AME contract)
 * @param {() => Array}  [opts.scan] - outstanding work provider (defaults [])
 * @param {(msg: string) => any} [opts.deliver] - message sink (telegram etc)
 * @param {() => boolean|Promise<boolean>} [opts.preflight] - T0 self-check
 * @param {() => Date} [opts.now]
 * @param {object} [opts.scheduler]  - passthrough to MissionScheduler (sleep, idleMs,
 *                                     maxSessions, runSession, maxTotalMs…)
 */
function createNightShift(opts = {}) {
  if (!opts.missionsRoot) throw new Error("createNightShift: missionsRoot is required");
  if (!opts.stateFile) throw new Error("createNightShift: stateFile is required");
  if (typeof opts.run !== "function") {
    throw new Error("createNightShift: run worker is required");
  }

  const now = opts.now || (() => new Date());
  const scan = opts.scan || (() => []);
  const deliver = opts.deliver || (() => {});
  const missionDir = (id) => path.join(opts.missionsRoot, id);

  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(opts.stateFile, "utf8"));
  } catch (e) {
    // [P3-128] First run (ENOENT) is normal; a CORRUPT state file is not.
    if (e && e.code !== "ENOENT") {
      console.warn("[NightShift] state file unreadable, starting fresh: " + e.message);
    }
    state = {};
  }

  const persistState = () => {
    try {
      fs.mkdirSync(path.dirname(opts.stateFile), { recursive: true });
      fs.writeFileSync(opts.stateFile, JSON.stringify(state, null, 2));
    } catch (e) {
      /* state file is advisory; never crash the night over it */
      console.warn("[NightShift] state persist failed (advisory): " + e.message);
    }
  };

  let lastRunLog = []; // scheduler log from the most recent runAll()

  return {
    /**
     * Evaluate a trigger; when allowed, build the night plan + offer message.
     * @returns {{offered, reason, plan?, message?, errors?}}
     */
    async offer({ trigger } = {}) {
      const items = scan();
      const preflightOk =
        typeof opts.preflight === "function" ? Boolean(await opts.preflight()) : true;
      const verdict = shouldOffer({
        state,
        now: now(),
        trigger,
        hasPendingWork: items.length > 0,
        preflightOk,
      });
      if (!verdict.offer) return { offered: false, reason: verdict.reason };

      const v = validatePlan(buildNightUnits(items));
      if (!v.ok) return { offered: false, reason: "plan-invalid", errors: v.errors };

      const plan = {
        objective: `NightShift ${nightKey(now())}：${v.units.map((u) => u.title).join("；")}`,
        units: v.units,
        ok: true,
        source: "nightshift",
      };

      const msg = [
        "🌙 NightShift — 今晚通宵清單",
        "",
        ...v.units.map((u, i) => `${i + 1}. ${u.title}`),
        "",
        "覆「通宵開工」即刻開跑，全晚零打擾；朝早 Daybreak Report 交貨。",
        "覆「唔使」就靜音到朝早。",
      ].join("\n");

      state = recordOffer(state, now());
      persistState();
      return { offered: true, reason: verdict.reason, plan, message: msg };
    },

    /** User declined → mute proactive offers until morning. */
    decline() {
      state = recordDecline(state, now());
      persistState();
      return { ...state };
    },

    /**
     * User confirmed → materialise the ACTIVE mission (the overnight chain).
     * @returns {object} mission ledger data (id, status, units…)
     */
    confirm(plan, { confirmed = true } = {}) {
      const id = `ns-${nightKey(now())}-${Date.now().toString(36)}`;
      const dir = missionDir(id);
      fs.mkdirSync(dir, { recursive: true });
      const data = materialise(new MissionStore({ dir }), plan, confirmed);
      if (confirmed) {
        state = { ...state, activeMissionId: data.id };
        persistState();
      }
      return data;
    },

    /**
     * Fire the overnight chain (completion-triggered, capped).
     * Saves the scheduler log for the Daybreak report.
     */
    async runAll() {
      const id = state.activeMissionId;
      if (!id) return { ran: false, reason: "not-armed" };
      const sched = new MissionScheduler({
        dir: missionDir(id),
        run: opts.run,
        ...(opts.scheduler || {}),
      });
      const out = await sched.run();
      lastRunLog = Array.isArray(out.log) ? out.log : [];
      return out;
    },

    /**
     * Morning: render + deliver the Daybreak report, clear armed state.
     * @param {object} [args] - { missionId?, sessionLog? } (defaults: armed
     *                        mission + last runAll() log)
     */
    async daybreak({ missionId, sessionLog } = {}) {
      const id = missionId || state.activeMissionId;
      if (!id) return { ok: false, text: "NightShift：尋晚冇開通宵任務。" };
      const data = new MissionStore({ dir: missionDir(id) }).load();
      const rep = buildDaybreak({
        mission: data,
        sessionLog: Array.isArray(sessionLog) ? sessionLog : lastRunLog,
        now: now(),
      });
      if (state.activeMissionId === id) {
        state = { ...state, activeMissionId: undefined };
        persistState();
      }
      try {
        deliver(rep.text);
      } catch (e) {
        /* delivery failures must never break the report */
        console.warn("[NightShift] daybreak delivery failed: " + (e && e.message));
      }
      return rep;
    },

    /** For tests / runtime introspection. */
    _state: () => ({ ...state }),
    _missionDir: missionDir,
  };
}

module.exports = { createNightShift };
