/**
 * AME Wave G4 — Re-entry Protocol (支柱 4) + Human-Gate
 *
 * Purpose
 * -------
 * A fresh, stateless session must be able to resume a long mission with
 * ZERO cold-start drift. This module takes the durable MissionStore ledger
 * (G1) + its cursor and compiles a compact "mission brief" that can be
 * injected straight into the system prompt (G5 wires it in).
 *
 * It also decides the *human-gate* — when the mission genuinely needs a
 * human decision vs. when it can keep grinding autonomously.
 *
 * Design principle (Boss directive): unresolved work does NOT stop the
 * whole mission. Park it, continue other runnable units, and only bring the
 * human in at the FINAL sweep (or when a unit explicitly awaits review).
 */
const path = require("path");
const fs = require("fs");
const { MissionStore, MISSION_STATUS } = require("./mission-store");

/** Human-gate classification for a resumed mission. */
const GATE = Object.freeze({
  NONE: "none", // keep going autonomously
  AWAITING_REVIEW: "awaiting_review", // a unit result needs human review before continuing
  FINAL_SWEEP: "final_sweep", // nothing runnable left, but parked/blocked items remain → ask human
  COMPLETE: "complete", // everything done, nothing outstanding
});

class ReentryProtocol {
  /**
   * @param {object} opts
   * @param {string} opts.missionsDir - directory holding one subdir per mission
   * @param {Function} [opts.now]     - injectable clock (tests)
   */
  constructor(opts = {}) {
    if (!opts.missionsDir) throw new Error("ReentryProtocol: opts.missionsDir is required");
    this.missionsDir = opts.missionsDir;
    this._now = opts.now || (() => Date.now());
  }

  _store(missionId) {
    const dir = path.join(this.missionsDir, missionId);
    return new MissionStore({ dir, id: missionId, now: this._now });
  }

  /** List mission ids that have a directory on disk. */
  listMissions() {
    try {
      return fs
        .readdirSync(this.missionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      return [];
    }
  }

  /**
   * Find the single active mission (most recently updated if several).
   * Returns { id, store, data } or null.
   */
  findActiveMission() {
    const found = [];
    for (const id of this.listMissions()) {
      const store = this._store(id);
      const data = store.load();
      if (data && data.status === MISSION_STATUS.ACTIVE) found.push({ id, store, data });
    }
    if (found.length === 0) return null;
    found.sort((a, b) => (b.data.updatedAt || 0) - (a.data.updatedAt || 0));
    return found[0];
  }

  /**
   * Classify the human-gate for a given re-entry brief.
   * @param {object} brief - output of MissionStore.buildReentryBrief()
   * @returns {{gate:string, escalate:boolean, units:string[]}}
   */
  static classifyGate(brief) {
    if (!brief) return { gate: GATE.NONE, escalate: false, units: [] };
    const hasRunnable = !!brief.next;
    const review = brief.awaitingReview || [];
    const parked = brief.parked || [];
    const blocked = brief.blocked || [];

    if (hasRunnable) return { gate: GATE.NONE, escalate: false, units: [] };
    if (review.length) return { gate: GATE.AWAITING_REVIEW, escalate: true, units: review };
    if (parked.length || blocked.length) {
      return { gate: GATE.FINAL_SWEEP, escalate: true, units: [...blocked, ...parked] };
    }
    return { gate: GATE.COMPLETE, escalate: false, units: [] };
  }

  /**
   * Format a re-entry brief as prompt-injectable markdown.
   * Empty string when there is nothing to inject (zero prompt cost).
   */
  static formatBrief(brief) {
    if (!brief || !brief.objective) return "";
    const p = brief.progress || {};
    const out = [];
    out.push(`## ACTIVE MISSION — ${brief.id}`);
    out.push(`**Objective:** ${brief.objective}`);
    out.push(`**Status:** ${brief.status} · plan v${brief.planVersion}`);
    if (typeof p.total === "number") {
      out.push(`**Progress:** ${p.done || 0}/${p.total} done · ${p.remaining || 0} remaining`);
    }
    if (brief.current) out.push(`**Now at:** ${brief.current.id} — ${brief.current.title} (${brief.current.status})`);
    if (brief.next) out.push(`**Next runnable:** ${brief.next.id} — ${brief.next.title}`);
    if (brief.parked && brief.parked.length) out.push(`**Parked (revisit later):** ${brief.parked.join(", ")}`);
    if (brief.blocked && brief.blocked.length) out.push(`**Blocked:** ${brief.blocked.join(", ")}`);
    if (brief.awaitingReview && brief.awaitingReview.length) {
      out.push(`**Awaiting your review:** ${brief.awaitingReview.join(", ")}`);
    }
    out.push("");
    out.push(
      "Resume from the cursor above. Do NOT restart completed units. " +
        "Record each unit's outcome to the ledger (cursor advance + journal append) before moving on."
    );
    return out.join("\n");
  }

  /**
   * Build the full re-entry package for a fresh session.
   * @param {string} missionId
   * @returns {{brief:object|null, injection:string, gate:object}}
   */
  build(missionId) {
    const store = this._store(missionId);
    const data = store.load();
    if (!data) return { brief: null, injection: "", gate: { gate: GATE.NONE, escalate: false, units: [] } };
    const brief = store.buildReentryBrief();
    return {
      brief,
      injection: ReentryProtocol.formatBrief(brief),
      gate: ReentryProtocol.classifyGate(brief),
    };
  }

  /** Convenience: build the injection for the current active mission (or ""). */
  buildActiveInjection() {
    const active = this.findActiveMission();
    if (!active) return { missionId: null, injection: "", gate: { gate: GATE.NONE, escalate: false, units: [] } };
    const built = this.build(active.id);
    return { missionId: active.id, injection: built.injection, gate: built.gate };
  }
}

module.exports = { ReentryProtocol, GATE };
