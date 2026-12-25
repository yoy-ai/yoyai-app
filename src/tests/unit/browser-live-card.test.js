"use strict";
/**
 * browser-live-card — the chatroom mirror of the backend browser.
 *
 * WHY [Boss directive 2026-12-24]: with the backend headless browser always ON
 * (PR #5526), the user could still not SEE what it was doing — the only window
 * into browser work was their own browser being hijacked mid-task. These tests
 * pin the contract of the card payloads that fix that:
 *   1. buildLiveCard() describes ONE shared browser frame (site/what/outcome)
 *   2. buildLoginAskCard() always says secretHidden:true + offers once | save
 *   3. NO SECRET EVER LEAVES THE MODULE — a caller's secret field never reaches
 *      the card at all (whitelist copy), and a non-string value in a text field
 *      is dropped (never stringified / JSON-embedded)
 *   4. emit* never throws and no-ops without a sender
 *   5. garbage in → minimal card out (never throws)
 *
 * Runner: vitest (globals:true supplies `test`). Converted 2026-12-25 from
 * node:test: the file was green under `node --test` (11/11) but node:test-format
 * files are auto-excluded by vitest.node-test-excludes.js, so this file never ran
 * in the standard suite (runner limbo). Assertions unchanged: node:assert works
 * identically inside vitest.
 */

const path = require("path");
const assert = require("node:assert");

const MOD = path.join(__dirname, "../../runtime/sdk/browser-live-card.js");
const CARD = require(MOD);

test("buildLiveCard: one shared browser frame — site, what, outcome, ts", () => {
  const p = CARD.buildLiveCard({
    site: "news.com.au",
    what: "checking Sydney weather",
    outcome: "ok",
    step: 2,
    ts: 1700000000000,
  });
  assert.equal(p.kind, "browser-live");
  assert.equal(p.site, "news.com.au");
  assert.equal(p.what, "checking Sydney weather");
  assert.equal(p.outcome, "ok");
  assert.equal(p.step, 2);
  assert.equal(p.ts, 1700000000000);
  // one frame, never a tab list
  assert.equal(Object.prototype.hasOwnProperty.call(p, "tabs"), false);
});

test("buildLiveCard: clips long text and defaults a missing ts", () => {
  const p = CARD.buildLiveCard({ site: "x".repeat(500), what: "y".repeat(500) });
  assert.ok(p.site.length <= CARD.MAX_SITE, `site clipped: ${p.site.length}`);
  assert.ok(p.what.length <= CARD.MAX_WHAT, `what clipped: ${p.what.length}`);
  assert.equal(typeof p.ts, "number");
});

test("buildLoginAskCard: secretHidden is ALWAYS true, choices are exactly once|save", () => {
  const p = CARD.buildLoginAskCard({
    site: "my.gov.au",
    account: "andy@example.com",
    toolName: "automate_browser",
    reason: "login wall",
  });
  assert.equal(p.kind, "browser-login-ask");
  assert.equal(p.secretHidden, true);
  assert.deepEqual(p.choices, ["once", "save"]);
  assert.equal(p.site, "my.gov.au");
  assert.equal(p.account, "andy@example.com");
});

test("buildLoginAskCard: secretHidden stays true even if caller passes it false", () => {
  const p = CARD.buildLoginAskCard({ site: "a.com", secretHidden: false, choices: ["always"] });
  assert.equal(p.secretHidden, true);
  assert.deepEqual(p.choices, ["once", "save"]);
});

test("NO SECRET LEAVES: a secret field never reaches the card (whitelist copy)", () => {
  const p = CARD.buildLoginAskCard({
    site: "a.com",
    password: "hunter2",
    token: "abc123",
    nested: { apiKey: "k-1", cookie: "sess=1", safe: "keep" },
  });
  // unknown caller fields are dropped entirely — not merely masked
  assert.equal(p.password, undefined);
  assert.equal(p.token, undefined);
  assert.equal(p.nested, undefined);
  const blob = JSON.stringify(p);
  assert.equal(blob.includes("hunter2"), false, "password must not appear anywhere");
  assert.equal(blob.includes("abc123"), false, "token must not appear anywhere");
  assert.equal(blob.includes("sess=1"), false, "cookie must not appear anywhere");
});

test("NO SECRET LEAVES: an object in a text field is DROPPED, never stringified", () => {
  const p = CARD.buildLiveCard({ site: "a.com", what: { password: "hunter2" } });
  assert.equal(p.what, "", "non-string text field collapses to empty string");
  const blob = JSON.stringify(p);
  assert.equal(blob.includes("hunter2"), false);
  assert.equal(blob.includes("[object Object]"), false, "never stringify an object into the card");
});

test("step/ts stay finite numbers (an object can never sneak in)", () => {
  const p = CARD.buildLiveCard({ site: "a.com", step: { nope: 1 }, ts: "not-a-number" });
  assert.equal(p.step, null);
  assert.equal(typeof p.ts, "number");
});

test("emit helpers: call the sender with the card channel and the payload", () => {
  const sent = [];
  const send = (chan, payload) => sent.push([chan, payload]);
  const live = CARD.emitLiveCard(send, { site: "b.com", what: "reading" });
  const ask = CARD.emitLoginAskCard(send, { site: "b.com", reason: "2FA" });
  assert.equal(sent.length, 2);
  assert.equal(sent[0][0], CARD.CARD_CHANNEL);
  assert.equal(sent[0][1].kind, "browser-live");
  assert.equal(sent[1][1].kind, "browser-login-ask");
  assert.equal(sent[1][1].secretHidden, true);
  assert.equal(live.kind, "browser-live");
  assert.equal(ask.kind, "browser-login-ask");
});

test("emit helpers: no sender → null, never throws", () => {
  assert.equal(CARD.emitLiveCard(null, { site: "a.com" }), null);
  assert.equal(CARD.emitLoginAskCard(undefined, { site: "a.com" }), null);
  assert.equal(
    CARD.emitLiveCard(
      () => {
        throw new Error("boom");
      },
      { site: "a.com" },
    ),
    null,
  );
});

test("garbage in → minimal card out, never throws", () => {
  for (const bad of [null, undefined, 0, "str", [], { site: {} }, { what: 12345 }]) {
    const live = CARD.buildLiveCard(bad);
    const ask = CARD.buildLoginAskCard(bad);
    assert.equal(live.kind, "browser-live");
    assert.equal(ask.kind, "browser-login-ask");
    assert.equal(ask.secretHidden, true);
    assert.deepEqual(ask.choices, ["once", "save"]);
  }
});

test("deeply nested input cannot hang or leak (bounded copy)", () => {
  let deep = { safe: "leaf" };
  for (let i = 0; i < 40; i++) deep = { nested: deep };
  const p = CARD.buildLoginAskCard({ site: "a.com", payload: deep });
  assert.equal(p.kind, "browser-login-ask");
  assert.equal(p.payload, undefined, "deep unknown payload never copied onto the card");
});
