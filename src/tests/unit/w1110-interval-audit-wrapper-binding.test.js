/**
 * W1110 guard — audit-interval-leaks FP-5: transparent wrapper binding.
 *
 * HISTORY (why this test exists): for many consecutive AME heartbeat ticks the
 * timer census reported exactly ONE finding — `runtime/routine-agent/smart-monitor.js`
 * L224 `[discarded-handle]`. Read-before-modify proved the code was already
 * correct:
 *
 *     const timer = _armUnref(setInterval(async () => {...}, intervalMs));
 *     _timers.set(monitor.id, timer);          // stored -> released by iteration
 *
 * `_armUnref(t)` is an identity wrapper (`return t`), so `timer` IS the handle.
 * The detector only compared `stmt.init === timerCall`, could not see through the
 * call, and reported the handle as dropped. That single phantom kept the
 * "saturated" narrative alive and hid real work from the pipeline.
 *
 * The fix proves transparency structurally: the wrapper must resolve in the same
 * file AND have a top-level `return <param>` for the argument index used. These
 * tests pin BOTH directions — the false positive dies, and every genuine dropped
 * handle stays reported (anti-neutering).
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

function audit(source, name = "fixture.js") {
  const { auditFile } = require(SCRIPT);
  const tmp = path.join(REPO, `.w1110-fp5-tmp-${process.pid}-${name}`);
  fs.writeFileSync(tmp, source, "utf8");
  try {
    return auditFile(tmp, REPO).findings;
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* temp cleanup only */
    }
  }
}

const IDENTITY_DECL = `
function _armUnref(t) {
  if (t && typeof t.unref === 'function') t.unref();
  return t;
}
`;

describe("W1110 FP-5 — transparent identity wrapper is NOT a discarded handle", () => {
  it("FP-5a: `const timer = _armUnref(setInterval(...))` + Map store is clean", () => {
    const findings = audit(
      `${IDENTITY_DECL}
const _timers = new Map();
function arm(id) {
  const timer = _armUnref(setInterval(() => {}, 60000));
  _timers.set(id, timer);
}
module.exports = { arm };
`,
      "fp5a.js",
    );
    expect(findings).toEqual([]);
  });

  it("FP-5b: arrow-function identity wrapper is also transparent", () => {
    const findings = audit(
      `
const _guard = (t) => { if (t && t.unref) t.unref(); return t; };
const _timers = new Set();
function arm() {
  const h = _guard(setInterval(() => {}, 30000));
  _timers.add(h);
}
module.exports = { arm };
`,
      "fp5b.js",
    );
    expect(findings).toEqual([]);
  });

  it("FP-5c: wrapper result cleared via clearInterval(name) is clean", () => {
    const findings = audit(
      `${IDENTITY_DECL}
let timer = null;
function start() {
  timer = _armUnref(setInterval(() => {}, 60000));
}
function stop() {
  if (timer) clearInterval(timer);
}
module.exports = { start, stop };
`,
      "fp5c.js",
    );
    expect(findings).toEqual([]);
  });

  it("FP-5d: real repo file that triggered this — smart-monitor.js L224 is clean", () => {
    const { auditFile } = require(SCRIPT);
    const target = path.join(REPO, "src", "runtime", "routine-agent", "smart-monitor.js");
    if (!fs.existsSync(target)) return; // file moved: nothing to pin
    const res = auditFile(target, REPO);
    expect(res.findings).toEqual([]);
  });
});

describe("W1110 FP-5 — anti-neutering: real leaks are still reported", () => {
  it("a non-identity wrapper (returns undefined) does NOT hide the handle", () => {
    const findings = audit(
      `
function register(t) { console.log('registered'); return undefined; }
function arm() {
  const handle = register(setInterval(() => {}, 60000));
}
module.exports = { arm };
`,
      "anti1.js",
    );
    expect(findings.map((f) => f.kind)).toContain("discarded-handle");
  });

  it("an UNKNOWN wrapper (not resolvable in this file) does NOT hide the handle", () => {
    const findings = audit(
      `
function arm() {
  const handle = someOtherModule.wrap(setInterval(() => {}, 60000));
}
module.exports = { arm };
`,
      "anti2.js",
    );
    expect(findings.length).toBeGreaterThan(0);
  });

  it("identity wrapper but the bound name is never released IS reported", () => {
    const findings = audit(
      `${IDENTITY_DECL}
function arm() {
  const timer = _armUnref(setInterval(() => {}, 60000));
  console.log(timer);
}
module.exports = { arm };
`,
      "anti3.js",
    );
    expect(findings.map((f) => f.kind)).toContain("never-released");
  });

  it("a `return param` only inside a NESTED function does not count as identity", () => {
    const findings = audit(
      `
function _sneaky(t) {
  const inner = () => { return t; };
  inner();
}
function arm() {
  const handle = _sneaky(setInterval(() => {}, 60000));
}
module.exports = { arm };
`,
      "anti4.js",
    );
    expect(findings.length).toBeGreaterThan(0);
  });

  it("a bare dropped setInterval is still a leak (detector not blind)", () => {
    const findings = audit(
      `
function arm() {
  setInterval(() => {}, 60000);
}
module.exports = { arm };
`,
      "anti5.js",
    );
    expect(findings.map((f) => f.kind)).toContain("discarded-handle");
  });
});
