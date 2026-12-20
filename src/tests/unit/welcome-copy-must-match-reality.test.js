// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// welcome-copy-must-match-reality.test.js — the first sentence a new user reads must be true.
//
// WHY (2026-11-27): the welcome card promised "🎉 No API key needed to get started — YOY works
// right out of the box". The keyless trial relay was removed by Boss directive (2026-11-01) and
// Ollama was removed in May 2026, so a zero-config first message can only produce
// "No AI provider configured". A stranger read a promise, typed, and got an error — the worst
// possible first minute of the product.
//
// This test does not assert the copy's wording (that changes); it asserts the INVARIANT:
// if the codebase has no keyless provider path, no onboarding string may claim one is needed
// or not needed incorrectly. When a keyless path is reintroduced, this test fails and the copy
// must be revisited deliberately.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
// [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
// index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
// hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
// wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
// added or removed. This test's assertions against index.html were re-run green in the same
// change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
// [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
// src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
// This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
// [RE-ANCHOR 2026-12-12 David — hang fix D (provider-request heartbeat)] This guard reads
// providers.js to assert BEHAVIOUR and text contracts, not to pin its bytes or geometry. Fix D
// adds a per-request ticket in resilient-fetch, a run-scoped provider-event subscription in
// stream-timers-consume, and routes two OpenAI factories / the compat branch through
// resilient-fetch. It changes no line these contracts read; this file stays green on the D tree.
// guard-drift: behaviour-contract providers.js
const PROVIDERS = fs.readFileSync(path.join(ROOT, "src/runtime/sdk/providers.js"), "utf8");

const packsDir = path.join(ROOT, "src/renderer/i18n/packs");
const packs = fs
  .readdirSync(packsDir)
  .filter((f) => f.endsWith(".js"))
  .map((f) => ({ file: f, src: fs.readFileSync(path.join(packsDir, f), "utf8") }));

/** True when the app can answer a turn with no API key configured. */
function hasKeylessPath() {
  // The trial relay was removed; a live keyless path would have to be re-added here.
  return /trial\.yoyai\.io/.test(PROVIDERS) && !/REMOVED:[^\n]*trial\.yoyai\.io/.test(PROVIDERS);
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("welcome copy vs provider reality", () => {
  it("documents the current provider reality (no keyless path)", () => {
    expect(hasKeylessPath()).toBe(false);
  });

  it("the inline welcome card does not promise a keyless start", () => {
    const at = HTML.indexOf('data-i18n="chat_welcome_prereq"');
    expect(at).toBeGreaterThan(-1);
    const line = HTML.slice(HTML.lastIndexOf("<strong", at), HTML.indexOf("</strong>", at));
    expect(line).not.toMatch(/No API key needed/i);
    // it must instead point at the real first step
    expect(line).toMatch(/Settings|API Keys|Local AI/i);
  });

  it("no locale pack promises a keyless start", () => {
    const offenders = packs
      .filter((p) => /chat_welcome_prereq:\s*"[^"]*No API key needed/i.test(p.src))
      .map((p) => p.file);
    expect(offenders).toEqual([]);
  });

  it("every pack still defines the prereq key (no locale left blank)", () => {
    const missing = packs.filter((p) => !/chat_welcome_prereq:\s*"/.test(p.src)).map((p) => p.file);
    expect(missing).toEqual([]);
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
