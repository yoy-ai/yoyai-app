/**
 * NightShift — Production Runtime Wiring (U1, mission m-mvwmqblg)
 *
 * ─────────────────────────────────────────────────────────────────────────
 * BOSS DIRECTIVE (verbatim):「Set ame auto keep pushing the progress please」
 * (2026-11-01 03:43) — keep pushing launch progress autonomously.
 *
 * Wires the NightShift facade (src/runtime/nightshift/index.js) into the
 * live runtime, following the exact AME G11 idiom (non-fatal try/catch
 * attach, see runtime-bridge.js + routine-agent/index.js):
 *
 *   1. installNightShift(routineAgent)  — creates the singleton facade and
 *      exposes trigger API on the agent (nightShiftOffer / decline /
 *      confirm / runAll / daybreak). Never throws.
 *
 *   2. nightShiftChatHook(message)      — fire-and-forget hook called from
 *      chatWithAI entry. Recognises goodnight triggers (T1) and decline /
 *      confirm replies (「通宵開工」/「唔使」). Never throws, never blocks.
 *
 *   3. scanOutstandingWork(projectsDir) — pure outstanding-work scanner for
 *      the T2 idle trigger: reads AME mission ledgers (incomplete units)
 *      + *.md TODO trackers. Returns [{title, semanticKey}].
 *
 * Host supplies (same contract as facade):
 *   - deliver(msg): morning-report sink — routine-agent._notify(msg, 'proactive')
 *     so Daybreak reaches IPC + Telegram (Boss directive 2026-10-26).
 *   - run:          per-unit worker — reuse the agent's _missionRunner so
 *     NightShift missions execute with the same engine as AME missions.
 * ─────────────────────────────────────────────────────────────────────────
 */

const fs = require("fs");
const path = require("path");
const { createNightShift } = require("./index");
const { missionsDirFor } = require("../ame/reentry-inject");

/* ── Goodnight trigger vocabulary (T1) ────────────────────────────────────
 * Kept narrow on purpose: false positives wake the offer pipeline at odd
 * hours. Cantonese + English goodnight phrases only. */
const GOODNIGHT_RE = /(瞓(觉|覺)啦|去瞓(觉|覺)|晚安|good\s?night|gd\s?night|going to (bed|sleep)|off to (bed|sleep))/i;

const CONFIRM_RE = /通宵開工|开夜车|confirm nightshift/i;
const DECLINE_RE = /^唔使(喇|啦)?$|^唔洗(喇|啦)?$|^(no|not tonight)[\s!.]*$/i;

let singleton = null;

/** Single owner for the duplicated "agent exposes method X" guard (chat hook x2). */
const _agentFn = (name) => {
  const a = singleton && singleton._agentRef;
  return a && typeof a[name] === "function" ? a[name].bind(a) : null;
};

function _notifyBounded(agent, msg, tag) {
  try {
    agent._notify(msg, "proactive");
  } catch (e) {
    console.warn("[NightShift-wiring] " + tag + " notify failed (advisory): " + (e && e.message));
  }
}

/**
 * Install NightShift onto the live RoutineAgent (non-fatal).
 * @param {object} agent - RoutineAgent instance (must expose _notify, _dataDir)
 * @param {object} [opts]
 * @param {Function} [opts.scan]    - outstanding-work scanner override
 * @param {string}   [opts.projectsDir] - dir with *.md work ledgers (T2 scan)
 * @param {Function} [opts.preflight] - preflight gate override
 * @returns {object|null} the facade, or null on failure (non-fatal)
 */
function installNightShift(agent, opts = {}) {
  try {
    if (singleton) return singleton;

    const dataDir = opts.dataDir || agent._dataDir || agent._scheduler?._dataDir || null;
    if (!dataDir) {
      console.warn("[NightShift-wiring] no dataDir — install skipped (non-fatal)");
      return null;
    }

    // [yoy/no-hardcoded-data-paths] state lives in the registered workspace root
    const stateFile = path.join(require("../paths").getPath("workspace", dataDir), "nightshift-state.json");
    const scan = opts.scan || (() => scanOutstandingWork(opts.projectsDir));

    singleton = createNightShift({
      missionsRoot: missionsDirFor(dataDir), // workspace/missions (ns- prefix, no AME clash)
      stateFile,
      run: (unit, ctx) => {
        // Lazy worker resolve: agent._missionRunner is set later by
        // setExecutionFn() — resolve at call time, never at install time.
        // No runner yet → unit returns LOCKED (scheduler stops cleanly).
        const f = agent && agent._missionRunner;
        if (typeof f !== "function") {
          return Promise.resolve({
            status: "LOCKED",
            reason: "nightshift-no-runner-at-call-time",
          });
        }
        return f(unit, ctx);
      },
      scan,
      now: opts.now || (() => new Date()),
      deliver: (msg) => _notifyBounded(agent, msg, "deliver"),
      ...(opts.preflight ? { preflight: opts.preflight } : {}),
    });

    // Public trigger API on the agent (scheduler + chatroom + IPC can call).
    agent.nightShiftOffer = (trigger) => singleton.offer({ trigger });
    agent.nightShiftDecline = () => singleton.decline();
    agent.nightShiftConfirm = () => {
      const offer = singleton._lastOffer || null; // see hook below — last offered plan
      if (!offer) return { confirmed: false, reason: "no-pending-offer" };
      const data = singleton.confirm(offer);
      // Drive the chain in background; completion-triggered, capped by scheduler.
      singleton
        .runAll()
        .then(async () => {
          await singleton.daybreak();
        })
        .catch((e) => console.warn("[NightShift-wiring] overnight chain error: " + (e && e.message)));
      return { confirmed: true, missionId: data.id };
    };
    agent.nightShiftDaybreak = () => singleton.daybreak();

    singleton._lastOffer = null;
    const _origOffer = singleton.offer.bind(singleton);
    singleton.offer = async (arg) => {
      const out = await _origOffer(arg);
      if (out && out.offered) singleton._lastOffer = out.plan;
      return out;
    };

    singleton._agentRef = agent;

    console.log("[NightShift-wiring] ✅ NightShift facade installed");
    return singleton;
  } catch (e) {
    console.warn("[NightShift-wiring] install error (non-fatal): " + (e && e.message));
    return null;
  }
}

/**
 * Fire-and-forget chat hook — call at the TOP of chatWithAI with the raw
 * user message. Handles T1 goodnight offer + confirm/decline replies.
 * NEVER throws; NEVER awaits; NEVER adds latency to the chat path.
 * @param {string} message - raw user chat message
 * @returns {void}
 */
function nightShiftChatHook(message) {
  try {
    if (!singleton || typeof message !== "string" || message.length > 500) {
      return;
    }
    const m = message.trim();

    if (CONFIRM_RE.test(m) && singleton._lastOffer) {
      const confirmFn = _agentFn("nightShiftConfirm");
      if (confirmFn) confirmFn();
      return;
    }
    if (DECLINE_RE.test(m)) {
      singleton.decline();
      return;
    }
    if (GOODNIGHT_RE.test(m)) {
      const offer = _agentFn("nightShiftOffer");
      if (offer) {
        offer("T1-goodnight")
          .then((out) => {
            if (out && out.offered && out.message) {
              // Advisory only — the offer still stands (W50: no silent death).
              _notifyBounded(singleton._agentRef, out.message, "t1");
            }
          })
          .catch((e) => console.warn("[NightShift-wiring] T1 offer chain error: " + (e && e.message)));
      }
    }
  } catch (e) {
    // absolute non-fatal guarantee: chat path must never see NightShift errors
    console.warn("[NightShift-wiring] chat hook error (non-fatal): " + (e && e.message));
  }
}

/**
 * Pure outstanding-work scanner for T2 (idle + pending work).
 * Reads: (1) AME mission ledgers with incomplete units; (2) *.md work
 * ledgers in the projects dir. Returns [{title, semanticKey}].
 * @param {string} [projectsDir] - default: workspace/projects under dataDir
 * @returns {Array<{title:string, semanticKey:string}>}
 */
function scanOutstandingWork(projectsDir) {
  const items = [];
  try {
    // 1) AME missions with incomplete units
    const root = projectsDir || null;
    if (root && fs.existsSync(root)) {
      for (const f of fs.readdirSync(root)) {
        if (!f.endsWith(".md")) continue;
        try {
          const txt = fs.readFileSync(path.join(root, f), "utf8");
          // AME ledger units: lines like "### U1 — title ⬜/🔄"
          const units = [...txt.matchAll(/^### (U\d+)[^\n]*?([⬜🔄⏸])\s*$/gmu)];
          for (const [, id, mark] of units) {
            if (mark === "⬜") {
              items.push({
                title: `${f.replace(/\.md$/, "")} ${id}`,
                semanticKey: `ns:${f}:${id}`,
              });
            }
          }
          // TODO trackers: "- [ ] item"
          const todos = txt.match(/^[-*] \[ \] (.+)$/gm) || [];
          for (const t of todos.slice(0, 5)) {
            items.push({
              title: t.replace(/^[-*] \[ \] /, "").slice(0, 80),
              semanticKey: `ns:${f}:todo:${t.slice(0, 40)}`,
            });
          }
        } catch (e) {
          // One unreadable ledger must not blind the whole scan, but a silent
          // skip is exactly how a corrupt ledger goes unnoticed for weeks.
          console.debug("[NightShift-wiring] skipped unreadable ledger " + f + ": " + (e && e.message));
        }
      }
    }
  } catch (e) {
    // Never throw (idle trigger must stay harmless), never vanish either.
    console.warn("[NightShift-wiring] outstanding-work scan failed: " + (e && e.message));
  }
  return items;
}

/** Test/diagnostic hook — returns the live singleton (or null). */
function getNightShiftSingleton() {
  return singleton;
}

/** Test-only: drop the singleton so a fresh install can be tested. */
function _resetForTests() {
  singleton = null;
}

module.exports = {
  installNightShift,
  _resetForTests,
  nightShiftChatHook,
  scanOutstandingWork,
  getNightShiftSingleton,
  _re: { GOODNIGHT_RE, CONFIRM_RE, DECLINE_RE },
};
