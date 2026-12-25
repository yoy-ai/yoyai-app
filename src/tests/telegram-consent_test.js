/**
 * telegram-consent_test.js — W37 one-tap consent
 *
 * Verifies the whole tap-authorisation loop WITHOUT touching the network:
 *   prompt -> pending id -> inline keyboard -> tap -> grant -> hasGrant() == true
 *
 * Isolation: YOY_CONSENT_GRANTS_PATH is redirected to a temp dir BEFORE the
 * module is required, so real grants on this machine are never read or written.
 *
 * Run: node src/tests/telegram-consent_test.js
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

// ── Isolation first — must happen before require() ──────────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-consent-test-"));
process.env.YOY_CONSENT_GRANTS_PATH = path.join(TMP, "grants.json");
// Card labels read config.personality.langPrimary — keep that sandboxed too.
process.env.YOY_DATA_DIR = path.join(TMP, "data");

const consent = require("../chatroom/telegram-consent");

const CLONE = consent.SCOPES.BROWSER_PROFILE_CLONE;
const PROFILE = consent.SCOPES.BROWSER_REAL_PROFILE;
const OWNER = "12345";

let pass = 0;
let fail = 0;
const failures = [];

/** Single owner for failure bookkeeping — ok() and okAsync() both report here. */
function reportFailure(name, e) {
  fail++;
  failures.push(name + " :: " + e.message);
  console.log("  \u2717 " + name + " \u2014 " + e.message);
}

function ok(name, fn) {
  try {
    fn();
    pass++;
    console.log("  \u2713 " + name);
  } catch (e) {
    reportFailure(name, e);
  }
}

async function okAsync(name, fn) {
  try {
    await fn();
    pass++;
    console.log("  \u2713 " + name);
  } catch (e) {
    reportFailure(name, e);
  }
}

function freshGrants() {
  fs.rmSync(process.env.YOY_CONSENT_GRANTS_PATH, { force: true });
  consent._resetPending();
}

/** Fake Telegram sender capturing what would be sent. */
function fakeSender(behaviour) {
  const s = {
    sent: [],
    async sendWithKeyboard(text, keyboard) {
      s.sent.push({ text, keyboard });
      if (behaviour === "fail") return { ok: false, error: "telegram down" };
      return { ok: true };
    },
  };
  return s;
}

// Single owner for the raw callback_query envelope: handleCallbackQuery
// authorises on message.chat.id, so that path is spelled here exactly once.
function callback(data, { id = "cbq", chatId = OWNER, messageId = 99 } = {}) {
  return { id, data, message: { chat: { id: chatId }, message_id: messageId } };
}

function tap(action, id, chatId = OWNER) {
  const tag = action === "approve" ? "a" : action === "deny" ? "d" : "noop";
  const data = tag === "noop" ? "yoyc:noop" : "yoyc:" + tag + ":" + id;
  return callback(data, { id: "cbq-" + Math.random().toString(16).slice(2), chatId });
}

// ONE owner for the pending fixture: reset the grant store, then mint one live
// CLONE/OWNER prompt. Ten tests spelled this reset+mint pair by hand, so a
// drifted copy could assert against a stale store and still stay green.
function armPending(extra = {}) {
  freshGrants();
  return consent.createPending({ scope: CLONE, chatId: OWNER, ...extra });
}

// ONE owner for the callback-query options object: handleCallbackQuery
// authorises on expectedChatId, so that spelling lives here once.
function deliver(data, expectedChatId = OWNER) {
  return consent.handleCallbackQuery(data, { expectedChatId });
}

async function main() {
  console.log("\n=== W37 ONE-TAP CONSENT ===\n");

  // ── 1. Keyboard shape + 64-byte callback limit ───────────────────────────
  console.log("[1] Inline keyboard");
  ok("grants path is redirected to temp (isolation)", () => {
    assert.strictEqual(consent.grantsPath(), process.env.YOY_CONSENT_GRANTS_PATH);
    assert.ok(consent.grantsPath().startsWith(TMP));
  });

  ok("keyboard has Approve + Deny in one row", () => {
    const kb = consent.buildConsentKeyboard("deadbeefdeadbeef");
    assert.strictEqual(kb.inline_keyboard.length, 1);
    assert.strictEqual(kb.inline_keyboard[0].length, 2);
    assert.ok(kb.inline_keyboard[0][0].text.includes("Approve"));
    assert.ok(kb.inline_keyboard[0][1].text.includes("Deny"));
  });

  ok("callback_data stays within Telegram's 64-BYTE limit", () => {
    const { id } = armPending();
    const kb = consent.buildConsentKeyboard(id);
    for (const btn of kb.inline_keyboard[0]) {
      const bytes = Buffer.byteLength(btn.callback_data, "utf8");
      assert.ok(bytes <= 64, "callback_data is " + bytes + " bytes: " + btn.callback_data);
    }
    assert.strictEqual(id.length, 16, "id must be 16 hex chars");
  });

  ok("real pending id produces a parseable approve callback", () => {
    const { id } = armPending();
    const parsed = consent.parseCallbackData("yoyc:a:" + id);
    assert.strictEqual(parsed.action, "approve");
    assert.strictEqual(parsed.id, id);
  });

  // ── 2. Callback parsing ─────────────────────────────────────────────────
  console.log("\n[2] Callback parsing");
  ok("approve / deny / noop tags parse", () => {
    assert.strictEqual(consent.parseCallbackData("yoyc:a:abc").action, "approve");
    assert.strictEqual(consent.parseCallbackData("yoyc:d:abc").action, "deny");
    assert.strictEqual(consent.parseCallbackData("yoyc:noop").action, "noop");
  });

  ok("foreign / malformed payloads are rejected", () => {
    assert.strictEqual(consent.parseCallbackData(""), null);
    assert.strictEqual(consent.parseCallbackData(null), null);
    assert.strictEqual(consent.parseCallbackData("other:browser:x"), null);
    assert.strictEqual(consent.parseCallbackData("yoyc:"), null);
    assert.strictEqual(consent.parseCallbackData("yoyc:x:abc"), null);
  });

  // ── 3. Pending lifecycle ────────────────────────────────────────────────
  console.log("\n[3] Pending lifecycle");
  ok("create -> get returns the same entry", () => {
    const { id } = armPending({ question: "Q?" });
    const p = consent.getPending(id);
    assert.ok(p);
    assert.strictEqual(p.scope, CLONE);
    assert.strictEqual(p.status, "pending");
  });

  ok("unknown id returns null (no phantom approval)", () => {
    assert.strictEqual(consent.getPending("does-not-exist"), null);
  });

  ok("resolve approve marks status approved", () => {
    const { id } = armPending();
    const r = consent.resolvePending(id, true);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(consent.getPending(id).status, "approved");
  });

  ok("double-resolve is rejected (no replay)", () => {
    const { id } = armPending();
    consent.resolvePending(id, true);
    const second = consent.resolvePending(id, true);
    assert.strictEqual(second.ok, false);
    assert.strictEqual(second.code, "CONSENT_ALREADY_RESOLVED");
  });

  ok("expired pending is rejected", () => {
    const { id } = armPending({ ttlMs: -1 });
    assert.strictEqual(consent.getPending(id).status, "expired");
    const r = consent.resolvePending(id, true);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, "CONSENT_EXPIRED");
  });

  // ── 4. Grant store ──────────────────────────────────────────────────────
  console.log("\n[4] Grant store");
  freshGrants();
  ok("no grant initially", () => {
    assert.strictEqual(consent.hasGrant(CLONE), false);
  });

  ok("grantConsent -> hasGrant true", () => {
    const g = consent.grantConsent(CLONE, { grantedBy: OWNER });
    assert.strictEqual(g.ok, true);
    assert.strictEqual(consent.hasGrant(CLONE), true);
  });

  ok("grant is scoped (clone grant does NOT unlock real-profile)", () => {
    assert.strictEqual(consent.hasGrant(CLONE), true);
    assert.strictEqual(consent.hasGrant(PROFILE), false);
  });

  ok("grant persists to disk (survives restart)", () => {
    const raw = JSON.parse(fs.readFileSync(process.env.YOY_CONSENT_GRANTS_PATH, "utf8"));
    assert.ok(raw[CLONE], "grant must be on disk");
    assert.ok(raw[CLONE].expiresAtMs > Date.now());
  });

  ok("expired grant reads as absent", () => {
    consent.grantConsent(PROFILE, { ttlMs: -1 });
    assert.strictEqual(consent.hasGrant(PROFILE), false);
  });

  ok("revokeConsent removes it", () => {
    consent.grantConsent("temp-scope", {});
    assert.strictEqual(consent.hasGrant("temp-scope"), true);
    const r = consent.revokeConsent("temp-scope");
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.removed, true);
    assert.strictEqual(consent.hasGrant("temp-scope"), false);
  });

  ok("corrupt grant file degrades to {} (never throws)", () => {
    fs.writeFileSync(process.env.YOY_CONSENT_GRANTS_PATH, "{not json", "utf8");
    assert.deepStrictEqual(consent.readGrants(), {});
    assert.strictEqual(consent.hasGrant(CLONE), false);
  });

  // ── 5. Callback handling (fail-closed) ──────────────────────────────────
  console.log("\n[5] Callback handling");
  ok("approve from correct chat -> grant persisted", () => {
    const { id } = armPending();
    const res = deliver(tap("approve", id));
    assert.strictEqual(res.ok, true, res.error);
    assert.strictEqual(res.action, "approve");
    assert.strictEqual(res.scope, CLONE);
    assert.strictEqual(consent.hasGrant(CLONE), true);
  });

  ok("deny from correct chat -> NO grant", () => {
    const { id } = armPending();
    const res = deliver(tap("deny", id));
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.action, "deny");
    assert.strictEqual(consent.hasGrant(CLONE), false);
  });

  ok("FAIL-CLOSED: approve from a stranger's chat is rejected", () => {
    const { id } = armPending();
    const res = deliver(tap("approve", id, "99999"));
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, "UNAUTHORISED_CALLBACK");
    assert.strictEqual(consent.hasGrant(CLONE), false, "stranger must not create a grant");
  });

  ok("FAIL-CLOSED: empty expectedChatId rejects everything", () => {
    const { id } = armPending();
    const res = deliver(tap("approve", id), "");
    assert.strictEqual(res.ok, false);
    assert.strictEqual(consent.hasGrant(CLONE), false);
  });

  ok("unknown id -> UNKNOWN_CONSENT, no grant", () => {
    freshGrants();
    const res = deliver(tap("approve", "deadbeefdeadbeef"));
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, "UNKNOWN_CONSENT");
  });

  ok("malformed data -> BAD_CALLBACK_DATA, no grant", () => {
    freshGrants();
    const res = deliver(callback("garbage", { id: "x" }));
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.code, "BAD_CALLBACK_DATA");
  });

  ok("noop tap is acknowledged without state change", () => {
    freshGrants();
    const res = deliver(callback("yoyc:noop", { id: "x" }));
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.action, "noop");
  });

  // ── 6. sendConsentPrompt (non-blocking) ─────────────────────────────────
  console.log("\n[6] sendConsentPrompt");
  freshGrants();

  await okAsync("sends exactly one message with a keyboard and returns immediately", async () => {
    const sender = fakeSender();
    const t0 = Date.now();
    const r = await consent.sendConsentPrompt(sender, {
      scope: CLONE,
      question: "May YOY copy your Chrome profile?",
      details: "Your live browser is not modified.",
      chatId: OWNER,
    });
    const elapsed = Date.now() - t0;
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(sender.sent.length, 1);
    assert.ok(sender.sent[0].keyboard.inline_keyboard[0][0].callback_data.startsWith("yoyc:a:"));
    assert.ok(elapsed < 1000, "must not block the poll loop (took " + elapsed + "ms)");
  });

  await okAsync("prompt body names the action and tells the user to tap", async () => {
    const sender = fakeSender();
    await consent.sendConsentPrompt(sender, {
      scope: CLONE,
      question: "May YOY copy your Chrome profile?",
      chatId: OWNER,
    });
    const text = sender.sent[0].text;
    assert.ok(/Permission needed/i.test(text), "missing header");
    assert.ok(/Chrome profile/.test(text), "missing question");
    assert.ok(/Tap a button/i.test(text), "missing tap hint");
  });

  await okAsync("sender failure leaves NO phantom pending approval", async () => {
    freshGrants();
    const sender = fakeSender("fail");
    const r = await consent.sendConsentPrompt(sender, { scope: CLONE, question: "Q?", chatId: OWNER });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(consent.describeConsentState().pendingPrompts, 0);
  });

  await okAsync("missing sender.sendWithKeyboard is rejected, not thrown", async () => {
    const r = await consent.sendConsentPrompt({}, { scope: CLONE, question: "Q?" });
    assert.strictEqual(r.ok, false);
    assert.ok(/sendWithKeyboard/.test(r.error));
  });

  await okAsync("missing scope is rejected, not thrown", async () => {
    const r = await consent.sendConsentPrompt(fakeSender(), { question: "Q?" });
    assert.strictEqual(r.ok, false);
    assert.ok(/scope/.test(r.error));
  });

  // ── 7. END-TO-END: the loop that actually unblocks the login wall ───────
  console.log("\n[7] End-to-end: prompt -> tap -> grant -> tool proceeds");
  freshGrants();

  await okAsync("clone consent loop completes in one tap", async () => {
    const sender = fakeSender();

    // STEP 1 — tool reports CONSENT_REQUIRED; channel renders buttons.
    const prompt = await consent.sendConsentPrompt(sender, {
      scope: CLONE,
      question: "May YOY make a private copy of your Chrome profile?",
      chatId: OWNER,
    });
    assert.strictEqual(prompt.ok, true);
    assert.strictEqual(consent.hasGrant(CLONE), false, "not granted before the tap");

    // STEP 2 — user taps Approve.
    const callbackData = sender.sent[0].keyboard.inline_keyboard[0][0].callback_data;
    const parsed = consent.parseCallbackData(callbackData);
    const res = deliver(callback(callbackData, { id: "cbq-e2e", messageId: 1 }));
    assert.strictEqual(res.ok, true, res.error);
    assert.strictEqual(res.action, "approve");

    // STEP 3 — the tool is re-called; consent is now satisfied.
    assert.strictEqual(consent.hasGrant(CLONE), true, "grant must satisfy the retry");
    assert.strictEqual(parsed.id, prompt.id, "tapped id must match the prompt id");
  });

  await okAsync("a second tap on the SAME prompt is refused (single-use)", async () => {
    const sender = fakeSender();
    const prompt = await consent.sendConsentPrompt(sender, { scope: CLONE, question: "Q?", chatId: OWNER });
    const data = sender.sent[0].keyboard.inline_keyboard[0][0].callback_data;
    const first = deliver(callback(data, { id: "a", messageId: 1 }));
    assert.strictEqual(first.ok, true);
    const second = deliver(callback(data, { id: "b", messageId: 1 }));
    assert.strictEqual(second.ok, false);
    assert.strictEqual(prompt.ok, true);
  });

  // ── 8. Diagnostics ──────────────────────────────────────────────────────
  console.log("\n[8] Diagnostics");
  ok("describeConsentState reports grants without throwing", () => {
    const d = consent.describeConsentState();
    assert.ok(typeof d.path === "string");
    assert.ok(typeof d.activeGrants === "number");
    assert.ok(Array.isArray(d.grants));
    assert.strictEqual(d.scopes.BROWSER_PROFILE_CLONE, CLONE);
  });

  // ── summary ─────────────────────────────────────────────────────────────
  console.log("\n" + "=".repeat(56));
  console.log("RESULT: " + pass + " passed, " + fail + " failed");
  if (fail > 0) {
    console.log("\nFAILURES:");
    for (const f of failures) console.log("  - " + f);
  }
  console.log("=".repeat(56) + "\n");

  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (e) {
    // Best effort, but never silent: a leaked temp dir is how tmpdir fills up.
    console.error("cleanup: " + String(e && e.message).slice(0, 200));
  }

  return fail === 0 ? 0 : 1;
}

// Exit contract — ONE owner. No process.exit(): it truncates piped stdout (the
// failure list) and hangs CI shards. exitCode drains the loop and still fails CI.
function settleExit(code, err) {
  if (err) {
    console.error("HARNESS CRASH:", err);
    code = 1;
  }
  process.exitCode = code;
}

main().then(
  (code) => settleExit(code),
  (err) => settleExit(1, err),
);
