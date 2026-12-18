/**
 * AME Wave G5 — Re-entry injection bridge (DNA → prompt wiring)
 *
 * Resolves the active mission's directory under the profile workspace and
 * returns a ready-to-paste "mission brief" block for the system prompt.
 *
 * Kept separate from agent.js so the wiring stays testable and the prompt
 * assembly stays cache-safe (the block is appended AFTER buildSystemPrompt,
 * exactly like playbook-hints / prefs / health injections).
 *
 * Fail-silent contract: any error → { injection: "", gate } (zero prompt cost).
 */
const path = require("path");

function missionsDirFor(dataDir) {
  const { getPath } = require("../paths");
  return path.join(getPath("workspace", dataDir), "missions");
}

/**
 * Read the handoff note the PREVIOUS session left for the active mission.
 * Read-only on purpose: this bridge only RENDERS the cut context into the
 * prompt, it never consumes/archives the note — consumption belongs to
 * continuation-host.runMission() so a prompt built for a session that never
 * runs cannot silently destroy the evidence.
 * @returns {object|null} readHandoff() descriptor when usable, else null
 */
function readInherited(proto, missionId, opts = {}) {
  try {
    const active = proto.findActiveMission();
    if (!active || !active.store || (missionId && active.id !== missionId)) return null;
    const SB = require("./session-boundary");
    const inherited = SB.readHandoff(active.store, opts.maxAgeMs ? { maxAgeMs: opts.maxAgeMs } : {});
    return inherited && inherited.usable ? inherited : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} dataDir - profile data dir
 * @param {object} [opts]  - { maxAgeMs } forwarded to readHandoff()
 * @returns {{missionId:string|null, injection:string, gate:object, inherited:object|null}}
 */
function getReentryInjection(dataDir, opts = {}) {
  const empty = { missionId: null, injection: "", gate: { gate: "none", escalate: false, units: [] }, inherited: null };
  try {
    if (!dataDir) return empty;
    const { ReentryProtocol } = require("./reentry-protocol");
    const proto = new ReentryProtocol({ missionsDir: missionsDirFor(dataDir) });
    const built = proto.buildActiveInjection();
    if (!built) return empty;

    // W1110-A36: W1110-A35 taught runMission() WHY the previous session was cut,
    // but the prompt path still said only "resume from cursor" — so the model
    // re-did already-journalled work. Only inject when there IS an active
    // mission brief (an orphan handoff for a finished mission is pure prompt
    // cost) and the note is usable (fresh + same mission).
    const inherited = built.injection ? readInherited(proto, built.missionId, opts) : null;
    if (!inherited) return { ...built, inherited: null };

    const block = require("./session-boundary").formatInheritedHandoff(inherited);
    if (!block) return { ...built, inherited: null };

    const injection = [built.injection, block].filter(Boolean).join("\n\n");
    return {
      ...built,
      injection,
      inherited: {
        reason: inherited.note.reason === undefined ? "checkpoint" : inherited.note.reason,
        level: inherited.note.level === undefined ? "soft" : inherited.note.level,
        usage: inherited.note.usage === undefined ? null : inherited.note.usage,
        ageMs: inherited.ageMs,
        path: inherited.path,
      },
    };
  } catch {
    return empty;
  }
}

module.exports = { getReentryInjection, readInherited, missionsDirFor };
