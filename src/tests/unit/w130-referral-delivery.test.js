import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const T = require("../../account/referral-transports.js");
const { ReferralNotifier } = require("../../account/referral-notifier.js");

/**
 * W130 — REFERRAL DELIVERY (Launch Bible §6 + §8 workstream 8).
 *
 * The referral loop had every link except the last one:
 *
 *   recordFriendCompletion() -> whether to pay
 *   referral-payout.settle() -> what to pay
 *   referral-notifier       -> writes the finished card to the in-app inbox
 *   channelPlan()           -> "email/telegram: pending_transport", forever
 *
 * `entitlement-gate._getNotifier()` builds the notifier with
 * `transports: this.notifyTransports || {}`, and nothing ever populated that
 * object. So the two outbound channels could never fire, and Bible §6's
 * "YOY notifies A personally" only ever meant "if A happens to open the app".
 * An award fires when the FRIEND completes their first Deep Task — a random
 * moment when the referrer's app is almost certainly closed.
 *
 * This suite pins the delivery half:
 *   1. adapters exist only where credentials exist (readiness stays truthful);
 *   2. a missing credential is a TODO, never a throw, never a fake "ok";
 *   3. a genuine failure REJECTS, because _fanout() records "ok" for a resolved
 *      promise — silence would be a lie (the exact failure the Bible forbids);
 *   4. copy is carried verbatim from the notifier's own formatter — this module
 *      must never invent a price or a day-count (display only);
 *   5. attach() works even when the notifier was already constructed, which is
 *      the ordering trap that would otherwise drop the first award of a run;
 *   6. an end-to-end notifyAward() actually records email as "ok".
 */

const ALL_CREDS = Object.freeze({
  YOY_EMAIL_API_KEY: "re_test_key",
  YOY_EMAIL_FROM: "yoy@yoy.ai",
  YOY_EMAIL_TO: "andy@example.com",
  YOY_TELEGRAM_BOT_TOKEN: "123:abc",
  YOY_TELEGRAM_CHAT_ID: "555",
});

const tmpDirs = [];
function makeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w130-"));
  tmpDirs.push(d);
  return d;
}

function okJson(payload) {
  return { ok: true, status: 200, json: async () => payload };
}
function res(status, ok) {
  return { ok, status, json: async () => ({ ok: false, description: "bad" }) };
}

/** A recording fetch stub. */
function recorder(response) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    return typeof response === "function" ? response(url, options) : response;
  };
  fn.calls = calls;
  return fn;
}

/**
 * Single owner for "this delivery attempt must REJECT with a TransportError
 * carrying this code".
 *
 * Ten call sites hand-copied
 *     await expect(send(msg, {})).rejects.toMatchObject({ code: "…" });
 * and that spelling has two blind spots it structurally cannot see:
 *
 *   1. every extra assertion re-invokes the transport, so the two-line version
 *      at "no recipient" sent the same notification TWICE, and the two leak
 *      tests re-sent it after the code assertion had already run — a delivery
 *      side effect repeated purely to satisfy a second expect();
 *   2. the leak checks lived in `send(...).catch(e => …)`, so the assertion ran
 *      only on that SECOND call and only if it rejected: a shape that silently
 *      asserts nothing whenever the send resolves. PROBED, honestly: with
 *      `_redact` mutated to leak the key, the old spelling and this one both go
 *      RED on the same two tests — so this is a latent hazard made structural,
 *      not an open hole that was already losing leaks.
 *
 * One invocation, one rejection; the rejection is returned so a caller can add
 * message assertions without sending again.
 */
async function expectRejects(call, code) {
  let err = null;
  try {
    await call();
  } catch (e) {
    err = e;
  }
  if (!err) throw new Error(`expected a "${code}" rejection, but the call RESOLVED`);
  expect(err).toBeInstanceOf(T.TransportError);
  expect(err.code).toBe(code);
  return err;
}

afterEach(() => {
  while (tmpDirs.length) {
    try {
      fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
    } catch (err) {
      // A leaked tmp dir is normal on a busy CI shard; an EACCES/EBUSY that
      // leaves real files behind is not. One bounded line keeps the evidence.
      console.warn("[w130-referral-delivery] teardown rm failed:", err && err.message);
    }
  }
});

/* ================================================================== *
 * 1. composeMessage — display only
 * ================================================================== */

describe("W130 composeMessage (display only)", () => {
  it("carries the formatter's title/body/ctaLabel verbatim", () => {
    const msg = T.composeMessage({
      title: "推薦成功 +14 日",
      body: "你朋友完成咗第一個 Deep Task，你同佢都多咗 14 日全功能。",
      ctaLabel: "再推薦多個朋友",
    });
    expect(msg.subject).toBe("推薦成功 +14 日");
    expect(msg.text).toBe("你朋友完成咗第一個 Deep Task，你同佢都多咗 14 日全功能。\n\n再推薦多個朋友");
  });

  it("falls back to the title when the body is missing", () => {
    const msg = T.composeMessage({ title: "推薦成功 +14 日" });
    expect(msg.text).toBe("推薦成功 +14 日");
  });

  it("never returns an empty message (Bible §5 — never go quiet)", () => {
    for (const bad of [{}, null, undefined, { title: "", body: "", ctaLabel: "" }]) {
      const msg = T.composeMessage(bad);
      expect(msg.subject.length).toBeGreaterThan(0);
      expect(msg.text.length).toBeGreaterThan(0);
    }
  });

  it("adds no money and no day-count of its own", () => {
    // Source copy is deliberately number-free; the output must stay number-free.
    const msg = T.composeMessage({ title: "Referral successful", body: "Your reward is in." });
    expect(msg.subject).not.toMatch(/\d/);
    expect(msg.text).not.toMatch(/\d/);
  });

  it("clamps an oversized subject and body", () => {
    const msg = T.composeMessage({ title: "x".repeat(500), body: "y".repeat(9000) });
    expect(msg.subject.length).toBeLessThanOrEqual(T.SUBJECT_MAX_CHARS);
    expect(msg.text.length).toBeLessThanOrEqual(T.TELEGRAM_MAX_CHARS);
  });
});

/* ================================================================== *
 * 2. readiness — mirrors channelPlan, never lies
 * ================================================================== */

describe("W130 readiness predicates", () => {
  it("email needs both the key and the from address", () => {
    expect(T.canSendEmail({})).toBe(false);
    expect(T.canSendEmail({ YOY_EMAIL_API_KEY: "k" })).toBe(false);
    expect(T.canSendEmail({ YOY_EMAIL_FROM: "f@x" })).toBe(false);
    expect(T.canSendEmail({ YOY_EMAIL_API_KEY: "k", YOY_EMAIL_FROM: "f@x" })).toBe(true);
  });

  it("telegram needs both the token and the chat id", () => {
    expect(T.canSendTelegram({})).toBe(false);
    expect(T.canSendTelegram({ YOY_TELEGRAM_BOT_TOKEN: "t" })).toBe(false);
    expect(T.canSendTelegram({ YOY_TELEGRAM_CHAT_ID: "c" })).toBe(false);
    expect(T.canSendTelegram({ YOY_TELEGRAM_BOT_TOKEN: "t", YOY_TELEGRAM_CHAT_ID: "c" })).toBe(true);
  });

  it("ignores whitespace-only credentials", () => {
    expect(T.canSendEmail({ YOY_EMAIL_API_KEY: "   ", YOY_EMAIL_FROM: "f@x" })).toBe(false);
  });

  it("lists exactly the missing keys", () => {
    const r = T.describeReadiness({ env: { YOY_EMAIL_API_KEY: "k" } });
    expect(r.email.ready).toBe(false);
    expect(r.email.missing).toEqual(["YOY_EMAIL_FROM"]);
    expect(r.telegram.missing).toEqual(["YOY_TELEGRAM_BOT_TOKEN", "YOY_TELEGRAM_CHAT_ID"]);
    expect(r.pending).toEqual(["email", "telegram"]);
  });

  it("reports ready with no missing keys when fully configured", () => {
    const r = T.describeReadiness({ env: ALL_CREDS });
    expect(r.email.ready).toBe(true);
    expect(r.telegram.ready).toBe(true);
    expect(r.pending).toEqual([]);
  });

  it("a missing credential is a TODO, not an error", () => {
    const todos = T.pendingCredentialTodos({ env: {} });
    expect(todos).toHaveLength(2);
    expect(todos.join("\n")).toContain("YOY_EMAIL_API_KEY");
    expect(todos.join("\n")).toContain("YOY_TELEGRAM_BOT_TOKEN");
    // It is guidance, so it must be phrased as actionable wiring work.
    expect(todos.every((t) => t.startsWith("TODO(creds)"))).toBe(true);
  });

  it("produces no TODOs when everything is configured", () => {
    expect(T.pendingCredentialTodos({ env: ALL_CREDS })).toEqual([]);
  });
});

/* ================================================================== *
 * 3. buildTransports — only what can actually send
 * ================================================================== */

describe("W130 buildTransports", () => {
  it("omits every adapter when no credentials exist", () => {
    const built = T.buildTransports({ env: {} });
    expect(Object.keys(built.transports)).toEqual([]);
    expect(built.todos).toHaveLength(2);
  });

  it("includes only email when only email is configured", () => {
    const built = T.buildTransports({
      env: { YOY_EMAIL_API_KEY: "k", YOY_EMAIL_FROM: "f@x" },
    });
    expect(Object.keys(built.transports)).toEqual(["email"]);
    expect(typeof built.transports.email).toBe("function");
    expect(built.transports.telegram).toBeUndefined();
  });

  it("includes only telegram when only telegram is configured", () => {
    const built = T.buildTransports({
      env: { YOY_TELEGRAM_BOT_TOKEN: "t", YOY_TELEGRAM_CHAT_ID: "c" },
    });
    expect(Object.keys(built.transports)).toEqual(["telegram"]);
  });

  it("includes both when both are configured", () => {
    const built = T.buildTransports({ env: ALL_CREDS });
    expect(Object.keys(built.transports).sort()).toEqual(["email", "telegram"]);
    expect(built.todos).toEqual([]);
  });
});

/* ================================================================== *
 * 4. email adapter
 * ================================================================== */

describe("W130 email transport", () => {
  const msg = { title: "推薦成功 +14 日", body: "你同佢都多咗 14 日。", ctaLabel: "再推薦" };

  it("posts the finished card with a bearer token", async () => {
    const fetchImpl = recorder(res(200, true));
    const send = T.createEmailTransport({ env: ALL_CREDS, fetchImpl });
    const out = await send(msg, {});

    expect(out).toMatchObject({ ok: true, via: "api", to: "andy@example.com" });
    expect(fetchImpl.calls).toHaveLength(1);

    const { url, options } = fetchImpl.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(options.method).toBe("POST");
    expect(options.headers.Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(options.body);
    expect(body.from).toBe("yoy@yoy.ai");
    expect(body.to).toEqual(["andy@example.com"]);
    expect(body.subject).toBe("推薦成功 +14 日");
    expect(body.text).toContain("你同佢都多咗 14 日。");
  });

  it("prefers ctx.email (the real account address) over the env default", async () => {
    const fetchImpl = recorder(res(200, true));
    const send = T.createEmailTransport({ env: ALL_CREDS, fetchImpl });
    const out = await send(msg, { email: "real@user.com" });
    expect(out.to).toBe("real@user.com");
    expect(JSON.parse(fetchImpl.calls[0].options.body).to).toEqual(["real@user.com"]);
  });

  it("REJECTS rather than resolving when there is no recipient", async () => {
    const send = T.createEmailTransport({
      env: { YOY_EMAIL_API_KEY: "k", YOY_EMAIL_FROM: "f@x" },
      fetchImpl: recorder(res(200, true)),
    });
    await expectRejects(() => send(msg, {}), "no_recipient");
  });

  it("REJECTS on a non-2xx answer (a resolved promise would be recorded as ok)", async () => {
    const send = T.createEmailTransport({
      env: ALL_CREDS,
      fetchImpl: recorder(res(422, false)),
    });
    await expectRejects(() => send(msg, {}), "api_rejected");
  });

  it("REJECTS on a network throw without leaking the API key", async () => {
    const send = T.createEmailTransport({
      env: ALL_CREDS,
      fetchImpl: async () => {
        throw new Error("connect ECONNREFUSED re_test_key");
      },
    });
    const err = await expectRejects(() => send(msg, {}), "network_error");
    expect(err.message).not.toContain("re_test_key");
  });

  it("REJECTS when the credential is absent", async () => {
    const send = T.createEmailTransport({ env: {}, fetchImpl: recorder(res(200, true)) });
    await expectRejects(() => send(msg, {}), "no_credentials");
  });

  it("sends over SMTP when a host is configured", async () => {
    const sent = [];
    const mailerFactory = (opts) => ({
      sendMail: async (m) => {
        sent.push({ opts, m });
        return { accepted: [m.to] };
      },
    });
    const send = T.createEmailTransport({
      env: { ...ALL_CREDS, YOY_SMTP_HOST: "smtp.example.com", YOY_SMTP_PORT: "465" },
      mailerFactory,
    });
    const out = await send(msg, {});
    expect(out).toMatchObject({ ok: true, via: "smtp" });
    expect(sent).toHaveLength(1);
    expect(sent[0].opts.host).toBe("smtp.example.com");
    expect(sent[0].m.subject).toBe("推薦成功 +14 日");
  });

  it("REJECTS instead of pretending when SMTP is configured but no mailer was injected", async () => {
    const send = T.createEmailTransport({
      env: { ...ALL_CREDS, YOY_SMTP_HOST: "smtp.example.com" },
    });
    await expectRejects(() => send(msg, {}), "no_mailer");
  });
});

/* ================================================================== *
 * 5. telegram adapter
 * ================================================================== */

describe("W130 telegram transport", () => {
  const msg = { title: "推薦成功 +14 日", body: "你朋友完成咗第一個 Deep Task。" };

  it("posts chat_id + text to the Bot API", async () => {
    const fetchImpl = recorder(okJson({ ok: true }));
    const send = T.createTelegramTransport({ env: ALL_CREDS, fetchImpl });
    const out = await send(msg, {});

    expect(out).toMatchObject({ ok: true, via: "telegram", chatId: "555" });
    const { url, options } = fetchImpl.calls[0];
    expect(url).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    const body = JSON.parse(options.body);
    expect(body.chat_id).toBe("555");
    expect(body.text).toContain("你朋友完成咗第一個 Deep Task。");
    expect(body.disable_web_page_preview).toBe(true);
  });

  it("lets ctx.chatId override the env default", async () => {
    const fetchImpl = recorder(okJson({ ok: true }));
    const send = T.createTelegramTransport({ env: ALL_CREDS, fetchImpl });
    const out = await send(msg, { chatId: "999" });
    expect(out.chatId).toBe("999");
    expect(JSON.parse(fetchImpl.calls[0].options.body).chat_id).toBe("999");
  });

  it("REJECTS when the Bot API answers 200 with {ok:false}", async () => {
    // The subtle one: a 200 status alone is not a delivery.
    const send = T.createTelegramTransport({
      env: ALL_CREDS,
      fetchImpl: recorder(okJson({ ok: false, description: "chat not found" })),
    });
    await expectRejects(() => send(msg, {}), "api_rejected");
  });

  it("REJECTS on a non-2xx answer", async () => {
    const send = T.createTelegramTransport({
      env: ALL_CREDS,
      fetchImpl: recorder(res(403, false)),
    });
    await expectRejects(() => send(msg, {}), "api_rejected");
  });

  it("REJECTS when the chat id is missing", async () => {
    const send = T.createTelegramTransport({
      env: { YOY_TELEGRAM_BOT_TOKEN: "t" },
      fetchImpl: recorder(okJson({ ok: true })),
    });
    await expectRejects(() => send(msg, {}), "no_recipient");
  });

  it("REJECTS when the token is missing", async () => {
    const send = T.createTelegramTransport({
      env: { YOY_TELEGRAM_CHAT_ID: "c" },
      fetchImpl: recorder(okJson({ ok: true })),
    });
    await expectRejects(() => send(msg, {}), "no_credentials");
  });

  it("never leaks the bot token in a network error", async () => {
    const send = T.createTelegramTransport({
      env: ALL_CREDS,
      fetchImpl: async () => {
        throw new Error("request to bot123:abc failed");
      },
    });
    const err = await expectRejects(() => send(msg, {}), "network_error");
    expect(err.message).not.toContain("123:abc");
  });
});

/* ================================================================== *
 * 6. attach — the wiring that was missing entirely
 * ================================================================== */

describe("W130 attachReferralTransports", () => {
  it("injects adapters onto the gate", () => {
    const gate = {};
    const r = T.attachReferralTransports(gate, { env: ALL_CREDS });

    expect(r.ok).toBe(true);
    expect(r.attached).toBe(true);
    expect(r.transports.sort()).toEqual(["email", "telegram"]);
    expect(typeof gate.notifyTransports.email).toBe("function");
    expect(typeof gate.notifyTransports.telegram).toBe("function");
  });

  it("is idempotent — a second attach never stacks adapters", () => {
    const gate = {};
    T.attachReferralTransports(gate, { env: ALL_CREDS });
    const first = gate.notifyTransports.email;

    const second = T.attachReferralTransports(gate, { env: ALL_CREDS });
    expect(second.attached).toBe(false);
    expect(second.reason).toBe("already_attached");
    expect(gate.notifyTransports.email).toBe(first);
  });

  it("attaches nothing and reports TODOs when no credentials exist", () => {
    const gate = {};
    const r = T.attachReferralTransports(gate, { env: {} });

    expect(r.ok).toBe(true);
    expect(r.attached).toBe(false);
    expect(r.reason).toBe("no_transports_configured");
    expect(r.todos).toHaveLength(2);
    // The gate must be left exactly as it was.
    expect(gate.notifyTransports).toBeUndefined();
  });

  it("also patches a notifier that was ALREADY constructed", () => {
    // The ordering trap: _getNotifier() caches transports at construction, so
    // without this the first award of a run would still be in-app only.
    const liveNotifier = { transports: {} };
    const gate = { notifyTransports: {}, _notifier: liveNotifier };

    T.attachReferralTransports(gate, { env: ALL_CREDS });

    expect(typeof liveNotifier.transports.email).toBe("function");
    expect(typeof liveNotifier.transports.telegram).toBe("function");
  });

  it("does not resurrect notifications that were explicitly disabled", () => {
    const gate = { notifyTransports: {}, _notifier: null };
    T.attachReferralTransports(gate, { env: ALL_CREDS });
    expect(gate._notifier).toBeNull();
  });

  it("keeps an adapter injected by someone else", () => {
    const custom = async () => ({ ok: true });
    const gate = { notifyTransports: { custom } };
    T.attachReferralTransports(gate, { env: ALL_CREDS });
    expect(gate.notifyTransports.custom).toBe(custom);
  });

  it("detach restores the pre-attach shape", () => {
    const gate = {};
    const r = T.attachReferralTransports(gate, { env: ALL_CREDS });
    expect(r.detach()).toBe(true);
    expect(gate.notifyTransports).toBeUndefined();

    // and can be attached again afterwards
    expect(T.attachReferralTransports(gate, { env: ALL_CREDS }).attached).toBe(true);
  });

  it("never throws on a broken gate", () => {
    for (const bad of [null, undefined, 0, "gate"]) {
      const r = T.attachReferralTransports(bad, { env: ALL_CREDS });
      expect(r.ok).toBe(false);
      expect(r.reason).toBe("gate_unavailable");
      expect(typeof r.detach).toBe("function");
    }
  });
});

/* ================================================================== *
 * 7. end-to-end with the REAL notifier
 * ================================================================== */

describe("W130 end-to-end referral award delivery", () => {
  function notifierWith(transports, env) {
    return new ReferralNotifier({ dir: makeDir(), transports, env, randomFn: () => Buffer.alloc(8, 1) });
  }

  const completion = { friendCode: "A7X9", totalAwards: 1 };
  const settlement = { settled: true, kind: "days", days: 14 };

  it("channelPlan reports email live only once an adapter AND creds exist", () => {
    const pending = notifierWith({}, ALL_CREDS);
    expect(pending.channelPlan().ready).toEqual(["in_app"]);
    expect(pending.channelPlan().pending).toEqual(["email", "telegram"]);

    const built = T.buildTransports({ env: ALL_CREDS });
    const live = notifierWith(built.transports, ALL_CREDS);
    const plan = live.channelPlan();
    expect(plan.ready.sort()).toEqual(["email", "in_app", "telegram"]);
    expect(plan.pending).toEqual([]);
  });

  it("an award ACTUALLY leaves the app over email", async () => {
    const built = T.buildTransports({ env: ALL_CREDS, fetchImpl: recorder(res(200, true)) });
    const notifier = notifierWith(built.transports, ALL_CREDS);

    const out = await notifier.notifyAward(completion, settlement, {});

    expect(out.notified).toBe(true);
    expect(out.channels.in_app).toBe("ok");
    expect(out.channels.email).toBe("ok");
  });

  it("records 'failed' — never a fake 'ok' — when delivery throws", async () => {
    const built = T.buildTransports({
      env: ALL_CREDS,
      fetchImpl: async () => {
        throw new Error("down");
      },
    });
    const notifier = notifierWith(built.transports, { ...ALL_CREDS, YOY_TELEGRAM_CHAT_ID: "" });

    const out = await notifier.notifyAward(completion, settlement, {});
    expect(out.channels.email).toBe("failed");
  });

  it("still writes the in-app card when every network channel fails", async () => {
    // The card is persisted BEFORE the network call, so an award is never lost.
    const built = T.buildTransports({
      env: ALL_CREDS,
      fetchImpl: async () => {
        throw new Error("down");
      },
    });
    const notifier = notifierWith(built.transports, ALL_CREDS);

    const out = await notifier.notifyAward(completion, settlement, {});
    expect(out.channels.in_app).toBe("ok");
    expect(notifier.list()).toHaveLength(1);
    expect(notifier.list()[0].title).toContain("14");
  });

  it("sends the notifier's own wording — no price or day-count invented here", async () => {
    const fetchImpl = recorder(res(200, true));
    const built = T.buildTransports({ env: ALL_CREDS, fetchImpl });
    const notifier = notifierWith(built.transports, ALL_CREDS);

    const out = await notifier.notifyAward(completion, settlement, {});
    const body = JSON.parse(fetchImpl.calls[0].options.body);

    expect(body.subject).toBe(out.notification.title);
    expect(body.text).toContain(out.notification.body);
  });

  it("delivers over Telegram when that is the configured channel", async () => {
    const env = { YOY_TELEGRAM_BOT_TOKEN: "123:abc", YOY_TELEGRAM_CHAT_ID: "555" };
    const built = T.buildTransports({ env, fetchImpl: recorder(okJson({ ok: true })) });
    const notifier = notifierWith(built.transports, env);

    const out = await notifier.notifyAward(completion, settlement, {});
    expect(out.channels.telegram).toBe("ok");
    expect(out.channels.email).toBe("pending_transport");
  });
});
