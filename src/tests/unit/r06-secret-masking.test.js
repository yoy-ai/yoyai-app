// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
/**
 * R06-F001 regression: provider-echoed secrets must never reach UI/logs unmasked.
 * 9/15 incident: "Incorrect API key provided: djEw..." leaked into the chatroom.
 *
 * AME PASS6 FIX (2026-10-18) — why this file changed:
 * This suite used to define its OWN copy of maskSecrets() and assert against
 * that copy. It therefore proved "the test's regexes work", never "production
 * masks secrets". If someone deleted the djEw rule from agent.js the suite
 * stayed green, because the local copy still masked it. The real chain now lives
 * in src/runtime/sdk/secret-masking.js and is imported below, so weakening the
 * production masks turns these tests red.
 */
const { describe, test, expect } = globalThis;
const path = require("path");
const fs = require("fs");
const { maskSecrets } = require("../../runtime/sdk/secret-masking");

describe("R06-F001 secret masking contract (real implementation)", () => {
  test("OpenAI-style echoed key is masked", () => {
    const raw = "sk-projAbCdEf1234567890xyz";
    const out = maskSecrets(`Incorrect API key provided: ${raw}. You can find...`);
    expect(out).not.toContain(raw);
    expect(out).toContain("sk-projAb***"); // prefix kept = 6 chars after sk-
  });

  test("safeStorage ciphertext (djEw...) is masked", () => {
    const raw = "djEwy1cbX2Zm1k9tPq4rStUvWx";
    const out = maskSecrets(`Incorrect API key provided: ${raw}`);
    expect(out).not.toContain(raw);
    expect(out).toContain("djEwy1cb***");
  });

  test("file-keyring blob (yoyfs1...) is masked", () => {
    const raw = "QkVOQ0hBAAAAAAAAAAAA";
    const out = maskSecrets(`auth failed for key yoyfs1|${raw}`);
    expect(out).not.toContain(raw);
    expect(out).toContain("yoyfs1|QkVO***");
  });

  test("Bearer token is masked", () => {
    const raw = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.invalid";
    const out = maskSecrets(`401 Bearer ${raw}`);
    expect(out).not.toContain(raw);
    expect(out).toContain("Bearer ***");
  });

  test("key=value style leak is masked", () => {
    const raw = "ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const out = maskSecrets(`config rejected: api_key = "${raw}"`);
    expect(out).not.toContain(raw);
  });

  test("normal error text passes through unchanged", () => {
    const msg = "429 Insufficient balance, please recharge. code: 1113";
    expect(maskSecrets(msg)).toBe(msg);
  });

  test("non-string input passes through", () => {
    expect(maskSecrets(null)).toBe(null);
    expect(maskSecrets(undefined)).toBe(undefined);
  });
});

describe("R06-F001 wiring guard (agent.js must use the shared module)", () => {
  // __dirname-relative so the guard works no matter what CWD vitest runs from.
  const agentSrc =
    fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent.js"), "utf8") +
    "\n" +
    fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent-run-inner.js"), "utf8"); // [u209 split] union read
  // [C838 re-anchor 2026-11-10] agent-run-inner.js +47L (V6 archive rehydrate
  // block) — union pin re-verified green; no assertion flips needed.
  // Same-change per C771 刀3 guard-drift union rule.

  test("agent.js imports maskSecrets from ./secret-masking", () => {
    expect(agentSrc).toContain('require("./secret-masking")');
  });

  test("agent.js no longer defines a second copy of the mask chain", () => {
    // A local re-implementation would re-introduce drift.
    expect(agentSrc).not.toMatch(/function\s+maskSecrets\s*\(/);
    expect(agentSrc).not.toContain("djEw[A-Za-z0-9+/=]{4})[A-Za-z0-9+/=]+");
  });

  test("every provider-echo leak site routes through maskSecrets", () => {
    // [AME C302 re-pin] §1 Select model extracted to ./select-model-entry.js —
    // the No-provider-available catch now masks there.
    // [AME C334 re-pin] the `case "error"` stream-error sites were extracted
    // VERBATIM to ./stream-error-normalizer.js, so the masking now happens there.
    // Intent unchanged: no provider/stream echo may reach a log unmasked, and there
    // must still be exactly one mask implementation (injected, never re-declared).
    const senSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/stream-error-normalizer.js"), "utf8");
    // [f1470 2026-11-04] RE-PIN: the require moved ONE more seam downstream —
    // agent-run-inner.js now pulls the stream-error sites in through
    // ./stream-timers-consume.js (u264 seam-10), which owns the require.
    // [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L / stream-timers-consume.js +13L
    // (#960-d stall carry-over) — require ownership + union pin re-verified green in
    // the same change per C771 刀3; exactly one mask implementation still holds; no flips.
    // Intent unchanged: exactly ONE module requires ./stream-error-normalizer and
    // that module masks every provider echo.
    // [RE-ANCHOR 2026-12-12 David — hang fix D (provider-request heartbeat)] This guard reads
    // stream-timers-consume.js to assert BEHAVIOUR and text contracts, not to pin its bytes or geometry. Fix D
    // adds a per-request ticket in resilient-fetch, a run-scoped provider-event subscription in
    // stream-timers-consume, and routes two OpenAI factories / the compat branch through
    // resilient-fetch. It changes no line these contracts read; this file stays green on the D tree.
    // guard-drift: behaviour-contract stream-timers-consume.js
    const timersSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/stream-timers-consume.js"), "utf8");
    expect(timersSrc).toContain('require("./stream-error-normalizer")');
    expect(agentSrc).toContain('require("./stream-timers-consume")');
    expect(senSrc).toContain("maskSecrets(errMsg)");
    // [LaneB b21 re-pin] unserialisable-envelope fallback remains observable.
    expect(senSrc).toContain("__laneBStreamErrorStats");
    expect(senSrc).toContain("unserializableStreamErrorCount");
    expect(senSrc).not.toMatch(/function\s+maskSecrets\s*\(/);
    expect(agentSrc).not.toMatch(/console\.error\(`\[SDK:Agent\] Stream error:`/);
    const smeSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/select-model-entry.js"), "utf8");
    expect(smeSrc).toContain("maskSecrets(e.message)");
    expect(smeSrc).not.toMatch(/console\.error\("\[SDK:Agent\] No provider available:", e\.message\)/);
    expect(agentSrc).not.toMatch(/console\.error\("\[SDK:Agent\] No provider available:", e\.message\)/);
  });
});
