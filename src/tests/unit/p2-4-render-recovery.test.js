"use strict";
/**
 * [P2-4 2026-11-07] Bounded render recovery ladder (cdp-render-recovery.js)
 * Covers: rung walk with verify gating, exhaustion stop, honest-unverified
 * mode (no probe), kill switch, JSON probe specs (selector/urlContains/text),
 * fail-open never-throw contract.
 */
const path = require("path");
const RENDER = path.resolve(__dirname, "../../tools/cdp-render.js");
const RECOVERY = path.resolve(__dirname, "../../tools/cdp-render-recovery.js");
const STATE = path.resolve(__dirname, "../../tools/cdp-state.js");

const cdpRender = require(RENDER);
const recovery = require(RECOVERY);
const cdpState = require(STATE);

function stubRender(fns) {
  const orig = { w: cdpRender.waitSettled, f: cdpRender.freshNav };
  if (fns.waitSettled) cdpRender.waitSettled = fns.waitSettled;
  if (fns.freshNav) cdpRender.freshNav = fns.freshNav;
  return () => {
    cdpRender.waitSettled = orig.w;
    cdpRender.freshNav = orig.f;
  };
}

test("R1: settle rung + passing verify → recovered at rung 1, single rung walked", async () => {
  const restore = stubRender({
    waitSettled: async () => ({ ok: true, settled: true }),
    freshNav: async () => {
      throw new Error("must not reach rung 2");
    },
  });
  try {
    const r = await recovery.recover({ why: "r1", verify: async () => true });
    expect(r.ok).toBe(true);
    expect(r.recovered).toBe(true);
    expect(r.rung).toBe(1);
    expect(r.attempts).toBe(1);
  } finally {
    restore();
  }
});

test("R2: settle verify fails → fresh_nav rung 2 verifies → recovered, rung:2", async () => {
  let freshNavCalls = 0;
  const restore = stubRender({
    waitSettled: async () => ({ ok: true, settled: true }),
    freshNav: async () => {
      freshNavCalls++;
      return { ok: true, freshNav: true, passes: 2 };
    },
  });
  let probe = 0;
  try {
    const r = await recovery.recover({
      why: "r2",
      verifyRetries: 0, // exactly ONE probe per rung → deterministic walk
      verify: async () => ++probe >= 2, // fails on rung 1, passes on rung 2
    });
    expect(r.ok).toBe(true);
    expect(r.recovered).toBe(true);
    expect(r.rung).toBe(2);
    expect(r.attempts).toBe(2);
    expect(freshNavCalls).toBe(1);
    expect(r.rungs[0].verify).toBe(false);
    expect(r.rungs[1].verify).toBe(true);
  } finally {
    restore();
  }
});

test("R3: verify fails on every rung → exhausted, ok:false, actionable hint, no 3rd rung", async () => {
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  try {
    const r = await recovery.recover({ why: "r3", verify: async () => false });
    expect(r.ok).toBe(false);
    expect(r.recovered).toBe(false);
    expect(r.exhausted).toBe(true);
    expect(r.attempts).toBe(2);
    expect(String(r.hint)).toMatch(/STOP retrying|change strategy/i);
  } finally {
    restore();
  }
});

test("R4: no verify probe → honest unverified, never claims recovered", async () => {
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  try {
    const r = await recovery.recover({ why: "r4" });
    expect(r.ok).toBe(true);
    expect(r.recovered).toBe(false);
    expect(r.unverified).toBe(true);
    expect(r.reason).toBe("no-verify-probe-given");
  } finally {
    restore();
  }
});

test("R5: kill switch YOY_DISABLE_RENDER_RECOVERY=1 → no-op, nothing runs", async () => {
  const restore = stubRender({
    waitSettled: async () => {
      throw new Error("must not run");
    },
    freshNav: async () => {
      throw new Error("must not run");
    },
  });
  const prev = process.env.YOY_DISABLE_RENDER_RECOVERY;
  process.env.YOY_DISABLE_RENDER_RECOVERY = "1";
  try {
    const r = await recovery.recover({ why: "r5", verify: async () => true });
    expect(r.ok).toBe(false);
    expect(r.killSwitch).toBe(true);
    expect(r.recovered).toBe(false);
  } finally {
    restore();
    if (prev === undefined) delete process.env.YOY_DISABLE_RENDER_RECOVERY;
    else process.env.YOY_DISABLE_RENDER_RECOVERY = prev;
  }
});

test("R6: JSON probe spec {selector} resolves via cdpRuntime evaluate", async () => {
  const origRt = cdpState.get("_cdpRuntime");
  let expr = "";
  cdpState.set("_cdpRuntime", {
    evaluate: async (p) => {
      expr = p.expression;
      return { result: { value: true } };
    },
  });
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  try {
    const r = await recovery.recover({
      why: "r6",
      verify: { selector: "#save-btn" },
    });
    expect(r.ok).toBe(true);
    expect(r.recovered).toBe(true);
    expect(expr).toContain("querySelector");
    expect(expr).toContain('"#save-btn"');
  } finally {
    restore();
    cdpState.set("_cdpRuntime", origRt);
  }
});

test("R7: JSON probe spec {urlContains} checks location.href", async () => {
  const origRt = cdpState.get("_cdpRuntime");
  cdpState.set("_cdpRuntime", {
    evaluate: async (p) => {
      const val = p.expression.includes("location.href") ? "https://app.example.com/dashboard" : true;
      return { result: { value: val } };
    },
  });
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  try {
    const hit = await recovery.recover({ verify: { urlContains: "example.com/dashboard" } });
    expect(hit.recovered).toBe(true);
    const miss = await recovery.recover({ verify: { urlContains: "other.com" } });
    expect(miss.exhausted).toBe(true);
  } finally {
    restore();
    cdpState.set("_cdpRuntime", origRt);
  }
});

test("R8: rung action throws → swallowed, ladder continues to next rung (never-throw)", async () => {
  const restore = stubRender({
    waitSettled: async () => {
      throw new Error("boom-settle");
    },
    freshNav: async () => ({ ok: true }),
  });
  try {
    const r = await recovery.recover({ verify: async () => true });
    expect(r.ok).toBe(true);
    expect(r.recovered).toBe(true);
    expect(r.rungs[0].ok).toBe(false);
    expect(r.rungs[1].ok).toBe(true);
  } finally {
    restore();
  }
});

test("R9: verify fn throwing → treated as false (fail-open), ladder continues", async () => {
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  try {
    const r = await recovery.recover({
      verify: async () => {
        throw new Error("probe-boom");
      },
    });
    expect(r.exhausted).toBe(true);
    expect(r.ok).toBe(false);
  } finally {
    restore();
  }
});

test("R10: unknown spec object → null resolver → unverified mode (honest)", async () => {
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  try {
    const r = await recovery.recover({ verify: { bogus: "shape" } });
    expect(r.unverified).toBe(true);
    expect(r.recovered).toBe(false);
  } finally {
    restore();
  }
});
