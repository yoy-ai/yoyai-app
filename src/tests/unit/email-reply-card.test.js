"use strict";
/**
 * Behaviour-lock tests for the email reply card (yoye: callback family).
 *
 * Locks the contract that matters to the user:
 *   • a card offers exactly THREE choices (reply / always / skip)
 *   • callback_data stays inside Telegram's 64-byte cap
 *   • the card text is PLAIN TEXT (no markdown) and shows from + subject
 *   • a choice resolves the pending card exactly once
 *   • the choice is written to the user-situation ledger (USAP write side)
 *
 * ROUND TRIP [2026-12-23] — "Reply" used to be a dead end. These now hold:
 *   • Reply drafts a reply, queues it for approval, and NOTHING is sent
 *   • the same card re-renders as a DRAFT card: To / Cc / Subject / body + Send / Discard
 *   • Send is the only path that sends email, and only after the user taps it
 *   • Discard throws the draft away, nothing is sent
 *   • a failed draft puts the three choices back so the button is never dead
 *   • every outcome is written to the USAP ledger
 *
 * handleCallbackQuery is async since the round trip (it awaits the draft).
 */

const path = require("path");
const os = require("os");
const fs = require("fs");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-reply-card-"));
process.env.YOY_DATA_DIR = TMP;

const rc = require("../../email/reply-card");

/** A fake draftEngine + approvalGateway that record every call and never touch the network. */
function makeOwners({ draftFails = false, sendFails = false, queueFull = false } = {}) {
  const calls = { draft: [], submit: [], approve: [], reject: [] };
  const queue = new Map();
  let n = 0;
  return {
    calls,
    queue,
    draftEngine: {
      async draftReply(opts) {
        calls.draft.push(opts);
        if (draftFails) return { success: false, error: "llm down" };
        const id = "draft_t" + ++n;
        return {
          success: true,
          draft: {
            id,
            type: "reply",
            to: opts.originalEmail.from,
            subject: "Re: " + opts.originalEmail.subject,
            body: "Hi there,\n\nThank you for your enquiry. We can help.\n\nBest regards",
            accountId: opts.originalEmail.accountId || null,
          },
        };
      },
    },
    gateway: {
      async submitDraft(draft) {
        calls.submit.push(draft);
        if (queueFull) return { success: false, error: "Draft queue full (max 5)." };
        const draftId = "q_" + draft.id;
        queue.set(draftId, { ...draft, id: draftId, status: "queued" });
        return { success: true, draftId, status: "queued" };
      },
      getDraftById(id) {
        return queue.get(id) || null;
      },
      async approveDraft(id) {
        calls.approve.push(id);
        if (sendFails) return { success: false, error: "smtp refused" };
        const d = queue.get(id);
        if (!d) return { success: false, error: "Draft not found in queue." };
        queue.delete(id);
        return { success: true, messageId: "<sent-1>" };
      },
      async rejectDraft(id) {
        calls.reject.push(id);
        queue.delete(id);
        return { success: true };
      },
    },
  };
}

function readLedger() {
  const file = path.join(TMP, "user-situation-actions.json");
  if (!fs.existsSync(file)) return [];
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

describe("email reply card", () => {
  beforeEach(() => {
    rc._reset();
  });

  test("builds a card with Reply / Not needed (no Always reply)", () => {
    const card = rc.buildEmailCard({
      from: "arman@syd.com.au",
      subject: "PPG Lounge - Remove Hoarding",
      summary: "Need an answer by Friday.",
      suggestion: "Yes - we will remove it Tuesday night.",
    });
    expect(card.pending).toBeTruthy();
    const kb = card.reply_markup.inline_keyboard;
    const flat = kb.reduce((a, r) => a.concat(r), []);
    expect(flat.length).toBe(2);
    expect(flat.map((b) => b.callback_data.split(":")[1]).sort()).toEqual(["r", "s"]);
  });

  test("callback_data stays under Telegram's 64-byte cap", () => {
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "x" });
    const flat = card.reply_markup.inline_keyboard.reduce((a, r) => a.concat(r), []);
    for (const b of flat) {
      expect(Buffer.byteLength(b.callback_data, "utf8")).toBeLessThan(64);
    }
    // the second-stage (draft card) keyboard obeys the same cap
    const draftKb = rc.buildDraftKeyboard(card.pending.id).inline_keyboard[0];
    expect(draftKb.length).toBe(2);
    for (const b of draftKb) {
      expect(Buffer.byteLength(b.callback_data, "utf8")).toBeLessThan(64);
    }
  });

  test("card text is plain text with from and subject, no markdown", () => {
    const card = rc.buildEmailCard({
      from: "arman@syd.com.au",
      subject: "PPG Lounge",
      suggestion: "Yes please.",
    });
    expect(card.text).toContain("arman@syd.com.au");
    expect(card.text).toContain("PPG Lounge");
    expect(card.text).not.toMatch(/\*\*|##|\[.*\]\(.*\)/);
  });

  test("isOurs only claims the yoye: family", () => {
    expect(rc.isOurs("yoye:r:abc")).toBe(true);
    expect(rc.isOurs("yoyc:a:abc")).toBe(false);
    expect(rc.isOurs(undefined)).toBe(false);
  });

  test("parseCallbackData maps each verb to its choice", () => {
    expect(rc.parseCallbackData("yoye:r:abc")).toEqual({ ok: true, action: "reply", id: "abc" });
    // [Boss 2026-12-24] "Always reply" was removed — verb "a" must now be rejected
    expect(rc.parseCallbackData("yoye:a:abc").ok).toBe(false);
    expect(rc.parseCallbackData("yoye:s:abc")).toEqual({ ok: true, action: "skip", id: "abc" });
    expect(rc.parseCallbackData("yoye:y:abc")).toEqual({ ok: true, action: "send", id: "abc" });
    expect(rc.parseCallbackData("yoye:x:abc")).toEqual({ ok: true, action: "discard", id: "abc" });
    expect(rc.parseCallbackData("yoye:noop")).toEqual({ ok: true, action: "noop" });
    expect(rc.parseCallbackData("nope:r:abc").ok).toBe(false);
  });

  test("a choice resolves the card exactly once", async () => {
    rc.setDeps(makeOwners());
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "hi" });
    const id = card.pending.id;

    const first = await rc.handleCallbackQuery({ data: "yoye:r:" + id });
    expect(first.ok).toBe(true);
    expect(first.action).toBe("reply");

    const second = await rc.handleCallbackQuery({ data: "yoye:r:" + id });
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("already-resolved");
  });

  test("an unknown id does not throw and reports not-found", async () => {
    const res = await rc.handleCallbackQuery({ data: "yoye:r:does-not-exist" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-found");
  });

  test("the choice is written to the user-situation ledger", async () => {
    const card = rc.buildEmailCard({
      from: "arman@syd.com.au",
      subject: "PPG Lounge",
      account: "user@example.com",
    });
    await rc.handleCallbackQuery({ data: "yoye:s:" + card.pending.id });

    const ledger = path.join(TMP, "user-situation-actions.json");
    expect(fs.existsSync(ledger)).toBe(true);
    const rows = JSON.parse(fs.readFileSync(ledger, "utf8"));
    expect(Array.isArray(rows)).toBe(true);
    const hit = rows.find((r) => typeof r.summary === "string" && r.summary.includes("PPG Lounge"));
    expect(hit).toBeTruthy();
    expect(hit.type).toBe("email");
  });

  test("describeChoice gives a non-empty toast for every choice", () => {
    expect(rc.describeChoice("reply").length).toBeGreaterThan(0);
    expect(rc.describeChoice("skip").length).toBeGreaterThan(0);
    expect(rc.describeChoice("send").length).toBeGreaterThan(0);
    expect(rc.describeChoice("discard").length).toBeGreaterThan(0);
  });

  test("pending cards expire and are swept on read", () => {
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "old" });
    const file = path.join(TMP, "email-reply-cards.json");
    const rows = JSON.parse(fs.readFileSync(file, "utf8"));
    rows[rows.length - 1].expiresAt = Date.now() - 1000;
    fs.writeFileSync(file, JSON.stringify(rows), "utf8");
    expect(rc.getPending(card.pending.id)).toBeNull();
  });
});

describe("email reply card — the round trip (Reply → draft card → Send)", () => {
  beforeEach(() => {
    rc._reset();
  });

  test("Reply drafts a reply and queues it — NOTHING is sent, and no Send button is pressed", async () => {
    const owners = makeOwners();
    rc.setDeps(owners);
    const card = rc.buildEmailCard({
      from: "arman@syd.com.au",
      subject: "PPG Lounge - Remove Hoarding",
      account: "andy@liteco.com.au",
    });
    const id = card.pending.id;

    const res = await rc.handleCallbackQuery({ data: "yoye:r:" + id });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("reply");
    expect(owners.calls.draft.length).toBe(1);
    expect(owners.calls.submit.length).toBe(1);
    expect(owners.calls.approve.length).toBe(0); // the ONLY thing that sends was never called
    expect(owners.calls.draft[0].originalEmail.accountId).toBe("andy@liteco.com.au"); // per-account routing survives
    expect(rc.getPending(id).draftId).toBe("q_" + owners.calls.submit[0].id); // the queued id, kept for Send
  });

  test("after Reply the SAME card shows the draft: To, Cc, Subject, body + Send / Discard", async () => {
    const owners = makeOwners();
    rc.setDeps(owners);
    const card = rc.buildEmailCard({
      from: "arman@syd.com.au",
      cc: "sam@syd.com.au, site@syd.com.au",
      subject: "PPG Lounge - Remove Hoarding",
    });

    const res = await rc.handleCallbackQuery({ data: "yoye:r:" + card.pending.id });
    expect(res.ok).toBe(true);

    const again = rc.renderCard(card.pending.id);
    expect(again).toBeTruthy();
    expect(again.text).toContain("To: arman@syd.com.au");
    expect(again.text).toContain("Cc: sam@syd.com.au, site@syd.com.au");
    expect(again.text).toContain("Subject: Re: PPG Lounge - Remove Hoarding");
    expect(again.text).toContain("Thank you for your enquiry"); // the real draft body
    expect(again.text).toContain("not sent yet"); // the user is never left guessing

    const buttons = again.reply_markup.inline_keyboard.flat();
    expect(buttons.map((b) => b.callback_data.split(":")[1]).sort()).toEqual(["e", "n", "x", "y"]);
    // label and action must agree — a mislabelled button would send the wrong thing
    const byVerb = Object.fromEntries(buttons.map((b) => [b.callback_data.split(":")[1], b]));
    expect(byVerb.y.text).toMatch(/Send/);
    expect(byVerb.x.text).toMatch(/Discard/);
    expect(byVerb.y.callback_data).toBe("yoye:y:" + card.pending.id);
    expect(byVerb.x.callback_data).toBe("yoye:x:" + card.pending.id);
  });

  test("the three first-stage buttons are gone once the draft card is up", async () => {
    const owners = makeOwners();
    rc.setDeps(owners);
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "quote" });
    await rc.handleCallbackQuery({ data: "yoye:r:" + card.pending.id });

    // re-tapping an old first-stage button must not draft a second time
    const again = await rc.handleCallbackQuery({ data: "yoye:r:" + card.pending.id });
    expect(again.ok).toBe(false);
    expect(again.reason).toBe("already-resolved");
    expect(owners.calls.draft.length).toBe(1);
  });

  test("Send is the only thing that sends — and it sends exactly the queued draft", async () => {
    const owners = makeOwners();
    rc.setDeps(owners);
    const card = rc.buildEmailCard({ from: "arman@syd.com.au", subject: "PPG Lounge" });
    await rc.handleCallbackQuery({ data: "yoye:r:" + card.pending.id });

    const res = await rc.handleCallbackQuery({ data: "yoye:y:" + card.pending.id });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("send");
    expect(owners.calls.approve.length).toBe(1);
    expect(owners.queue.size).toBe(0); // the draft left the queue
    const done = res.card.reply_markup.inline_keyboard.flat();
    expect(done.length).toBe(1);
    expect(done[0].text).toMatch(/Sent/);
    expect(done[0].callback_data).toBe("yoye:noop"); // nothing left that could send again
    expect(res.card.text).toContain("Sent");
  });

  test("Send cannot fire without a draft, and cannot fire twice", async () => {
    const owners = makeOwners();
    rc.setDeps(owners);
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "s" });
    const id = card.pending.id;

    const early = await rc.handleCallbackQuery({ data: "yoye:y:" + id });
    expect(early.ok).toBe(false);
    expect(early.reason).toBe("no-draft");
    expect(owners.calls.approve.length).toBe(0);

    await rc.handleCallbackQuery({ data: "yoye:r:" + id });
    await rc.handleCallbackQuery({ data: "yoye:y:" + id });
    const twice = await rc.handleCallbackQuery({ data: "yoye:y:" + id });
    expect(twice.ok).toBe(false);
    expect(twice.reason).toBe("already-sent"); // the user is told it already went out, not merely "handled"
    expect(owners.calls.approve.length).toBe(1); // one email, not two
  });

  test("Discard throws the draft away and nothing is sent", async () => {
    const owners = makeOwners();
    rc.setDeps(owners);
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "s" });
    await rc.handleCallbackQuery({ data: "yoye:r:" + card.pending.id });

    const res = await rc.handleCallbackQuery({ data: "yoye:x:" + card.pending.id });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("discard");
    expect(owners.calls.reject.length).toBe(1);
    expect(owners.calls.approve.length).toBe(0);
    expect(res.card.text).toContain("Draft discarded");
  });

  test("a failed draft puts the three choices back — the button is never a dead end", async () => {
    const owners = makeOwners({ draftFails: true });
    rc.setDeps(owners);
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "s" });
    const id = card.pending.id;

    const res = await rc.handleCallbackQuery({ data: "yoye:r:" + id });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("draft-failed");
    expect(rc.getPending(id).resolved).toBeNull(); // can be tapped again

    // second try, with the engine back, succeeds
    rc.setDeps(makeOwners());
    const retry = await rc.handleCallbackQuery({ data: "yoye:r:" + id });
    expect(retry.ok).toBe(true);
    expect(retry.card.text).toContain("DRAFT");
  });

  test("a full draft queue is reported as a failure, and the card stays tappable", async () => {
    rc.setDeps(makeOwners({ queueFull: true }));
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "s" });
    const res = await rc.handleCallbackQuery({ data: "yoye:r:" + card.pending.id });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("queue-failed");
    expect(rc.getPending(card.pending.id).draftId).toBeUndefined();
  });

  test("a failed send does not lie: the draft stays queued and can be retried", async () => {
    const owners = makeOwners({ sendFails: true });
    rc.setDeps(owners);
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "s" });
    const id = card.pending.id;
    await rc.handleCallbackQuery({ data: "yoye:r:" + id });

    const res = await rc.handleCallbackQuery({ data: "yoye:y:" + id });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("send-failed");
    expect(rc.getPending(id).sentAt).toBeUndefined(); // NOT marked as sent
    expect(owners.queue.size).toBe(1); // still there to retry
    const again = rc.renderCard(id);
    expect(again.text).toContain("DRAFT"); // still a draft card, Send is still offered
  });

  test("without an email engine nothing is sent and the reason is explicit", async () => {
    rc.setDeps({});
    const card = rc.buildEmailCard({ from: "a@b.com", subject: "s" });
    const res = await rc.handleCallbackQuery({ data: "yoye:r:" + card.pending.id });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no-draft-engine");
    expect(rc.getPending(card.pending.id).resolved).toBeNull();
  });

  test("every round-trip outcome lands in the USAP ledger", async () => {
    const owners = makeOwners();
    rc.setDeps(owners);

    const a = rc.buildEmailCard({ from: "a@b.com", subject: "send-me" });
    await rc.handleCallbackQuery({ data: "yoye:r:" + a.pending.id });
    await rc.handleCallbackQuery({ data: "yoye:y:" + a.pending.id });

    const b = rc.buildEmailCard({ from: "b@b.com", subject: "drop-me" });
    await rc.handleCallbackQuery({ data: "yoye:r:" + b.pending.id });
    await rc.handleCallbackQuery({ data: "yoye:x:" + b.pending.id });

    const rows = readLedger().filter((r) => r.type === "email");
    const texts = rows.map((r) => r.summary).join("\n");
    expect(texts).toContain("send-me");
    expect(texts).toContain("drop-me");
    // draft → send, and draft → discard: one row per decision (4), nothing else
    expect(rows.filter((r) => /send-me/.test(r.summary)).length).toBe(2);
    expect(rows.filter((r) => /drop-me/.test(r.summary)).length).toBe(2);
  });

  test("a long draft body is clipped for Telegram, a short one is shown whole", () => {
    const p = { subject: "s", from: "a@b.com" };
    const long = rc.formatDraftCardText(p, { body: "x".repeat(5000) });
    expect(long.length).toBeLessThan(1700);
    expect(long).toContain("…");
    const short = rc.formatDraftCardText(p, { body: "short body" });
    expect(short).toContain("short body");
    expect(short).not.toContain("…");
  });
});
