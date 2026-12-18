/**
 * consent-guard.js — Safety, consent and audit layer (W5)
 *
 * Mission: PC Automation × Multi-Browser.
 *
 * Guarantees:
 *   - READ actions (navigate/getText/attach/listTabs/screenshot) are always allowed.
 *   - WRITE actions (click/type/executeJS/submit/delete...) require EXPLICIT consent;
 *     without it they return a STRUCTURED REFUSAL (never throw, never silent).
 *   - Every decision is written to an append-only AUDIT ledger (JSONL).
 *   - A kill-switch terminates an active session, observably, fast (<2s).
 */

const fs = require("fs");

const READ_ACTIONS = new Set([
  "navigate",
  "getText",
  "getHTML",
  "screenshot",
  "getPageRepresentation",
  "listTabs",
  "attach",
  "readTabs",
]);

const WRITE_ACTIONS = new Set([
  "click",
  "type",
  "executeJS",
  "submit",
  "fill",
  "delete",
  "download",
  "upload",
]);

function classifyAction(action) {
  if (WRITE_ACTIONS.has(action)) return "write";
  if (READ_ACTIONS.has(action)) return "read";
  return "unknown"; // treated as write (fail-safe)
}

class ConsentGuard {
  /**
   * @param {object} opts { consent:boolean, auditPath:string }
   */
  constructor(opts = {}) {
    this.consent = !!opts.consent;
    this.auditPath = opts.auditPath || null;
    this.sessions = new Map();
    this.records = [];
  }

  /** Pure decision — no throw. */
  check(action) {
    const kind = classifyAction(action);
    if (kind === "read") return { allowed: true, kind };
    if (kind === "write" && this.consent) return { allowed: true, kind };
    return {
      allowed: false,
      kind,
      code: "CONSENT_REQUIRED",
      refusal: {
        ok: false,
        code: "CONSENT_REQUIRED",
        error: `Write action "${action}" blocked — explicit user consent is required before YOY mutates a user session.`,
        nextStep: "Ask the user to approve write access, or run the action in read-only mode.",
      },
    };
  }

  /** Append-only audit; best-effort, never throws. */
  audit(record) {
    const rec = { ts: new Date().toISOString(), ...record };
    this.records.push(rec);
    if (this.auditPath) {
      try {
        fs.appendFileSync(this.auditPath, JSON.stringify(rec) + "\n");
      } catch (_) {
        /* best-effort */
      }
    }
    return rec;
  }

  /** Run an action under the guard. Refusals are structured + audited. */
  async act(action, fn) {
    const decision = this.check(action);
    this.audit({ action, allowed: decision.allowed, kind: decision.kind });
    if (!decision.allowed) return decision.refusal;
    try {
      return await fn();
    } catch (e) {
      return { ok: false, code: "ACTION_ERROR", error: e && e.message ? e.message : String(e) };
    }
  }

  // ── Kill-switch ───────────────────────────────────────────────────────────
  createSession(meta = {}) {
    const id = "sess_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    const session = { id, killed: false, startedAt: Date.now(), meta };
    this.sessions.set(id, session);
    this.audit({ event: "session_start", session: id, meta });
    return session;
  }

  isKilled(id) {
    const s = this.sessions.get(id);
    return s ? s.killed : true; // unknown session = treat as stopped
  }

  killSwitch(id) {
    const s = this.sessions.get(id);
    if (!s) return { ok: false, code: "NO_SESSION", id };
    s.killed = true;
    s.killedAt = Date.now();
    this.audit({ event: "kill_switch", session: id });
    return { ok: true, id, stoppedInMs: s.killedAt - s.startedAt };
  }
}

module.exports = { ConsentGuard, classifyAction };
