/**
 * W59 guard — timer-leak audit must not regress into a false-positive machine.
 *
 * HISTORY (this is why the test exists): the first revision of
 * scripts/audit-interval-leaks.js reported 30 "leaks"; triage proved large parts
 * were legitimate code, and a naive "fix" made it 44. Three concrete
 * false-positive classes were killed against real files in this repo:
 *
 *   FP-1  `const t = setInterval(...); t.unref();` as a SEPARATE statement.
 *         Verified against src/chatroom/nerve-endpoints.js:442 + :459.
 *   FP-2  handle parked in a Map/array and released by iterating it.
 *         Verified against src/runtime/scheduler/index.js:560 (`this._timers.set`).
 *   FP-3  MemberExpression binding `this._typingInterval = setInterval(...)`.
 *         Verified against src/chatroom/discord.js:52, nerve-bus.js:285/290.
 *
 * Each case below is a real leak pattern that MUST still be reported, so the
 * detector cannot be "fixed" by making it blind.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const REPO = path.resolve(__dirname, "..", "..", "..");
const SCRIPT = path.join(REPO, "scripts", "audit-interval-leaks.js");

/** Parse a source string through the real auditFile(). */
function audit(source, name = "fixture.js") {
  const { auditFile } = require(SCRIPT);
  const tmp = path.join(REPO, `.w59-tmp-${process.pid}-${name}`);
  fs.writeFileSync(tmp, source, "utf8");
  try {
    const res = auditFile(tmp, REPO);
    return res.findings;
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* cleanup best-effort */
    }
  }
}

describe("W59 timer-leak audit — false-positive classes stay dead", () => {
  it("FP-1: follow-up `t.unref()` on a separate statement is NOT a leak", () => {
    const src = `
      const voiceCheckInterval = setInterval(() => {}, 60000);
      if (voiceCheckInterval.unref) voiceCheckInterval.unref();
    `;
    expect(audit(src, "fp1.js")).toEqual([]);
  });

  it("FP-2: handle stored in a Map and cleared by iteration is NOT a leak", () => {
    const src = `
      class S {
        constructor() { this._timers = new Map(); }
        arm(task) {
          const handle = setTimeout(() => {}, 86400000);
          this._timers.set(task.id, handle);
        }
        stop() { for (const [, h] of this._timers) clearTimeout(h); }
      }
    `;
    expect(audit(src, "fp2.js")).toEqual([]);
  });

  it("FP-3: MemberExpression binding is NOT reported as a discarded handle", () => {
    const src = `
      class D {
        _startTyping(id) {
          this._stopTyping();
          this._typingInterval = setInterval(() => this.sendTyping(id), 8000);
        }
        _stopTyping() {
          if (this._typingInterval) { clearInterval(this._typingInterval); this._typingInterval = null; }
        }
      }
    `;
    expect(audit(src, "fp3.js")).toEqual([]);
  });

  // FP-4 [W1109-A2 2026-11-09] — killed against src/runtime/scheduler/health-family.js
  // L29/L40: `this._healthInterval = setInterval(...)` followed by a SEPARATE
  // `if (this._healthInterval.unref) this._healthInterval.unref();` statement.
  // The released object is a MemberExpression; before the fix only Identifier
  // objects (`t.unref()`) registered, so the L29 arming was a false
  // "never-released" finding on live production code.
  it("FP-4: member-object `.unref()` on a separate statement releases the property binding", () => {
    const src = `
      class S {
        _startHealthCheck() {
          this._healthInterval = setInterval(() => this._runHealthCheck(), 300000);
          if (this._healthInterval.unref) this._healthInterval.unref();
        }
      }
    `;
    expect(audit(src, "fp4.js")).toEqual([]);
  });

  // FP-5 [W1109 2026-11-09] — killed against src/chatroom/yoy-link-eyevue-methods.js
  // L173: `const _setInterval = deps.setInterval || ((fn, ms) => setInterval(fn, ms))`.
  // The arrow's concise body IS the call — an implicit return, so the handle
  // flows to the caller which binds and releases it (this._eyevuAutoTimer +
  // clearInterval in _eyevuAutoStop). Before the fix the DI-fallback wrapper
  // was misreported as a discarded handle on live production code.
  it("FP-5: arrow concise-body implicit return (DI wrapper) is NOT a discarded handle", () => {
    const src = `
      const _setInterval = deps.setInterval || ((fn, ms) => setInterval(fn, ms));
      class H {
        _start() {
          this._timer = _setInterval(() => this.tick(), 30000);
        }
        _stop() {
          if (this._timer) { clearInterval(this._timer); this._timer = null; }
        }
      }
    `;
    expect(audit(src, "fp5.js")).toEqual([]);
  });

  it("chained .unref() is NOT a leak", () => {
    const src = `const t = setInterval(() => {}, 1000).unref();`;
    expect(audit(src, "chained.js")).toEqual([]);
  });

  it("short dropped setTimeout is NOT a leak", () => {
    const src = `setTimeout(() => {}, 50);`;
    expect(audit(src, "short.js")).toEqual([]);
  });
});

describe("W59 timer-leak audit — real leaks are still caught (anti-neutering)", () => {
  it("a truly discarded setInterval IS reported", () => {
    const findings = audit(`setInterval(() => { doWork(); }, 60000);`, "real1.js");
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("discarded-handle");
    expect(findings[0].fn).toBe("setInterval");
  });

  it("a bound interval that is never released IS reported", () => {
    const findings = audit(`const reaper = setInterval(() => { sweep(); }, 600000);`, "real2.js");
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("never-released");
    expect(findings[0].detail).toContain("reaper");
  });

  it("a discarded LONG setTimeout IS reported", () => {
    const findings = audit(`setTimeout(() => { expire(); }, 300000);`, "real3.js");
    expect(findings).toHaveLength(1);
    expect(findings[0].fn).toBe("setTimeout");
  });

  it("clearing a name makes the bound interval clean (detector is not blind)", () => {
    const src = `
      let h = setInterval(() => {}, 1000);
      clearInterval(h);
    `;
    expect(audit(src, "cleared.js")).toEqual([]);
  });

  // real4 [W1109-A2] — anti-neutering counterpart to FP-4: a member-object
  // binding with NO release anywhere must still be reported. The FP-4 fix
  // widened the unref detector; this proves it did not silence the detector
  // for the bound-member case.
  it("a member-bound interval with NO release IS still reported", () => {
    const findings = audit(
      `
      class S {
        arm() {
          this._leaky = setInterval(() => this.sweep(), 600000);
        }
      }
    `,
      "real4.js",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("never-released");
    expect(findings[0].detail).toContain("_leaky");
  });

  // real5 [W1109] — anti-neutering counterpart to FP-5: an arrow passed as an
  // ARGUMENT whose return value is ignored by the consumer (a Promise executor)
  // still drops the handle and MUST stay reported. This is live production
  // code shape: src/email/gmail-oauth.js L138's 5-min race timeout.
  it("a Promise-executor arrow that drops the timer handle IS still reported", () => {
    const findings = audit(
      `
      const codeResult = await Promise.race([
        codePromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("OAuth timed out")), 300000),
        ),
      ]);
    `,
      "real5.js",
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("discarded-handle");
    expect(findings[0].fn).toBe("setTimeout");
  });
});
