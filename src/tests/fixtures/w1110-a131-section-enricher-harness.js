#!/usr/bin/env node
"use strict";
/**
 * Hermetic harness for W1110-A131 — drives src/runtime/sdk/section-enricher.js
 * with require.cache-injected fakes for its two lazy deps. No node_modules, no
 * network, no real DCI files touched. Prints one JSON blob on stdout.
 *
 * usage: node <harness> <src-dir>
 */
const path = require("path");
const SRC = process.argv[2];
const REL = path.join(SRC, "runtime/sdk/memory/relationship-engine.js");
const EMO = path.join(SRC, "runtime/sdk/memory/emotional-engine.js");
const MOD = path.join(SRC, "runtime/sdk/section-enricher.js");

const out = { scenarios: {}, unhandled: [], warnTotal: 0 };
process.on("unhandledRejection", (e) => out.unhandled.push(String((e && e.message) || e)));

function inject(p, exp) {
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exp, children: [], paths: [] };
}
const tick = () => new Promise((r) => setImmediate(r));
async function settle() {
  for (let i = 0; i < 6; i += 1) await tick();
}

let warns = [];
const realWarn = console.warn;
console.warn = (...a) => {
  warns.push(a.map((x) => String(x)).join(" "));
};
const drainWarns = () => {
  const w = warns.slice();
  out.warnTotal += w.length;
  warns = [];
  return w;
};

const enricher = require(MOD);
const snap = () => enricher.getSectionEnricherStats();
const delta = (a, b) => ({
  emoMemFailures: b.emoMemFailures - a.emoMemFailures,
  enrichFailures: b.enrichFailures - a.enrichFailures,
});

// Single owner: before-count -> fire -> settle -> drained warns -> delta.
// Was 5 hand-copies; a missed settle()/drain in one shifted a neighbour's counts.
async function observe(fire) {
  const before = snap();
  const ret = fire();
  await settle();
  return { ret, warns: drainWarns(), delta: delta(before, snap()) };
}

// Single owner: absent-call read must mean the same thing for every field.
// Was 7 hand-copies of `calls[0] ? calls[0].<field> : null`.
const firstCall = (calls, read) => (calls.length > 0 ? read(calls[0]) : null);

(async () => {
  // ── S1: emotional-engine load() throws → degraded, still enriches, warns once
  {
    const calls = [];
    inject(EMO, {
      get load() {
        throw new Error("emo-store corrupt");
      },
    });
    inject(REL, {
      load: () => ({ sessionCount: 7 }),
      enrichSections: (ctx, gs) => calls.push({ ctx, gs }),
    });
    const {
      ret,
      warns,
      delta: d,
    } = await observe(() =>
      enricher.fireSectionEnricher({ scm: { generativeService: "GS" }, fullText: "ai answer", text: "user q" }),
    );
    out.scenarios.s1 = {
      returnValue: typeof ret,
      calls: calls.length,
      emotionalMemory: firstCall(calls, (c) => c.ctx.emotionalMemory),
      sessionCount: firstCall(calls, (c) => c.ctx.sessionCount),
      gs: firstCall(calls, (c) => c.gs),
      warns,
      delta: d,
    };
  }

  // ── S2: enrichSections throws → non-fatal, counted, warned once
  {
    inject(EMO, { load: () => ({ memory: [] }) });
    inject(REL, {
      load: () => ({ sessionCount: 3 }),
      enrichSections: () => {
        throw new Error("enricher state unreadable");
      },
    });
    const { warns, delta: d } = await observe(() =>
      enricher.fireSectionEnricher({ scm: {}, fullText: "x", text: "y" }),
    );
    out.scenarios.s2 = { warns, delta: d };
  }

  // ── S3: repeat of S1 failure → counter climbs, NO duplicate warn (log hygiene)
  {
    inject(EMO, {
      get load() {
        throw new Error("emo-store corrupt");
      },
    });
    inject(REL, { load: () => ({ sessionCount: 1 }), enrichSections: () => {} });
    const { warns, delta: d } = await observe(() => {
      enricher.fireSectionEnricher({ scm: {}, fullText: "x", text: "y" });
      enricher.fireSectionEnricher({ scm: {}, fullText: "x", text: "y" });
    });
    out.scenarios.s3 = { warns, delta: d };
  }

  // ── S4: happy path → emotional context forwarded, ZERO warns, counters flat
  {
    const calls = [];
    inject(EMO, { load: () => ({ memory: [{ type: "joy", emotion: "happy" }, { type: "calm" }] }) });
    inject(REL, { load: () => ({ sessionCount: 12 }), enrichSections: (ctx) => calls.push(ctx) });
    const { warns, delta: d } = await observe(() =>
      enricher.fireSectionEnricher({ scm: null, fullText: "answer text", text: "q" }),
    );
    out.scenarios.s4 = {
      emotionalMemory: firstCall(calls, (c) => c.emotionalMemory),
      sessionCount: firstCall(calls, (c) => c.sessionCount),
      aiText: firstCall(calls, (c) => c.aiText),
      userText: firstCall(calls, (c) => c.userText),
      warns,
      delta: d,
    };
  }

  // ── S5: hostile error object (getter throws) must not break the seam
  {
    const hostile = {};
    Object.defineProperty(hostile, "message", {
      get() {
        throw new Error("hostile getter");
      },
    });
    inject(EMO, { load: () => ({ memory: [] }) });
    inject(REL, {
      load: () => ({ sessionCount: 0 }),
      enrichSections: () => {
        throw hostile;
      },
    });
    let threw = null;
    const { warns, delta: d } = await observe(() => {
      try {
        enricher.fireSectionEnricher({ scm: {}, fullText: "x", text: "y" });
      } catch (e) {
        threw = String((e && e.message) || e);
      }
    });
    out.scenarios.s5 = { threw, warns, delta: d };
  }

  console.warn = realWarn;
  out.finalStats = snap();
  process.stdout.write(JSON.stringify(out));
})();
