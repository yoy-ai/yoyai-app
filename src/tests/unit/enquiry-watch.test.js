"use strict";
/**
 * enquiry-watch — the hourly background watch for new SALES ENQUIRIES.
 *
 * WHY [Boss directive 2026-12-23]: an enquiry must reach the user the moment it
 * lands — with a prepared reply + a 3-choice card — and stay SILENT when there
 * is nothing. These tests pin that contract:
 *   1. classifyThread — a quote/fitout thread is an ENQUIRY; a github/newsletter is NOISE
 *   2. scanOnce — one enquiry thread → exactly ONE card, delivered through the sender
 *   3. water-mark — the same thread is NEVER surfaced twice
 *   4. SILENT — no enquiry threads → the sender is never called
 *   5. lookback — a thread older than 48h is skipped
 *   6. card content — the card shows what the enquiry actually says and who it
 *      went to (read from the archive), and degrades gracefully when it cannot
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "enquiry-watch-"));

// Stub paths.getDataDir → tmp BEFORE requiring the module under test.
const PATHS = require.resolve(path.join(__dirname, "../../runtime/paths.js"));
const baseExports = require(PATHS);
require.cache[PATHS] = {
  id: PATHS,
  filename: PATHS,
  loaded: true,
  exports: Object.assign({}, baseExports, { getDataDir: () => tmp }),
};

const EW = path.join(__dirname, "../../email/enquiry-watch.js");

function freshModule() {
  delete require.cache[EW];
  return require(EW);
}

function makeSender() {
  const calls = [];
  return {
    calls,
    sendWithKeyboard: async (text, keyboard, opts) => {
      calls.push({ text, keyboard, opts });
      return { ok: true };
    },
  };
}

/** An EmailMemory stand-in: recentThreads() gives the thin thread record, threadMessages() the real mail. */
function makeMemory(threads, messagesByKey) {
  const threadCalls = [];
  return {
    threadCalls,
    recentThreads: () => threads,
    threadMessages: (key, opts) => {
      threadCalls.push({ key, opts });
      return messagesByKey[key] || [];
    },
  };
}

describe("enquiry-watch — hourly background watch for sales enquiries", () => {
  beforeEach(() => {
    try {
      fs.readdirSync(tmp).forEach((f) => fs.unlinkSync(path.join(tmp, f)));
    } catch (_) {}
    delete global.__emailMemory;
  });

  it("classifyThread — a quote/fitout enquiry scores as an ENQUIRY", () => {
    const ew = freshModule();
    const r = ew.classifyThread({
      subject: "Fitout quote for new restaurant",
      topics: ["fitout", "quote"],
      participants: ["mahendra@gmail.com"],
    });
    expect(r.enquiry).toBe(true);
    expect(r.noise).toBe(false);
    expect(r.score).toBeGreaterThanOrEqual(2);
  });

  it("classifyThread — a github / newsletter thread is NOISE, never an enquiry", () => {
    const ew = freshModule();
    const g = ew.classifyThread({ subject: "[mr173andy/sandbox] Run failed: Unit Tests" });
    expect(g.enquiry).toBe(false);
    expect(g.noise).toBe(true);
    const n = ew.classifyThread({ subject: "Newsletter: 41% off sale ends tonight" });
    expect(n.enquiry).toBe(false);
  });

  it("scanOnce — one enquiry thread produces exactly ONE card through the sender", async () => {
    const ew = freshModule();
    const sender = makeSender();
    const now = Date.now();
    const res = await ew.scanOnce({
      now,
      sender,
      threads: [
        {
          key: "t:enquiry-1",
          subject: "Enquiry — kitchen fitout quote",
          participants: ["mahendra@gmail.com"],
          lastSeen: new Date(now - 3600 * 1000).toISOString(),
          messages: 1,
          topics: ["fitout", "quote"],
        },
      ],
    });
    expect(res.enquiries).toBe(1);
    expect(res.cards).toBe(1);
    expect(sender.calls.length).toBe(1);
    expect(sender.calls[0].text).toContain("kitchen fitout quote");
    expect(sender.calls[0].keyboard).toBeTruthy();
  });

  it("water-mark — the same thread is NEVER surfaced twice", async () => {
    const ew = freshModule();
    const sender = makeSender();
    const now = Date.now();
    const thread = {
      key: "t:enquiry-2",
      subject: "Quote for shop fitout",
      participants: ["someone@example.com"],
      lastSeen: new Date(now - 600 * 1000).toISOString(),
      messages: 1,
      topics: ["quote"],
    };
    await ew.scanOnce({ now, sender, threads: [thread] });
    const second = await ew.scanOnce({ now: now + 1000, sender, threads: [thread] });
    expect(sender.calls.length).toBe(1);
    expect(second.cards).toBe(0);
  });

  it("SILENT — when there is no enquiry the sender is never called", async () => {
    const ew = freshModule();
    const sender = makeSender();
    const now = Date.now();
    const res = await ew.scanOnce({
      now,
      sender,
      threads: [
        {
          key: "t:noise-1",
          subject: "[mr173andy/sandbox] Run failed: Unit Tests",
          participants: ["notifications@github.com"],
          lastSeen: new Date(now - 60 * 1000).toISOString(),
          messages: 3,
          topics: [],
        },
      ],
    });
    expect(res.cards).toBe(0);
    expect(sender.calls.length).toBe(0);
  });

  it("lookback — a thread older than 48h is skipped", async () => {
    const ew = freshModule();
    const sender = makeSender();
    const now = Date.now();
    const res = await ew.scanOnce({
      now,
      sender,
      threads: [
        {
          key: "t:old-1",
          subject: "Old quote enquiry",
          participants: ["old@example.com"],
          lastSeen: new Date(now - 10 * 86400 * 1000).toISOString(),
          messages: 1,
          topics: ["quote"],
        },
      ],
    });
    expect(res.cards).toBe(0);
    expect(sender.calls.length).toBe(0);
  });

  it("initEnquiryWatch — no timer when disabled; timer when enabled", () => {
    const ew = freshModule();
    ew.initEnquiryWatch({ config: { proactive: { enquiryWatch: { enabled: false } } } });
    expect(ew.getEnquiryWatchStatus().timerRunning).toBe(false);
    ew.initEnquiryWatch({ config: { proactive: { enquiryWatch: { enabled: true, intervalMinutes: 30 } } } });
    const st = ew.getEnquiryWatchStatus();
    expect(st.enabled).toBe(true);
    expect(st.intervalMinutes).toBe(30);
    expect(st.timerRunning).toBe(true);
    ew.stopEnquiryWatch();
    expect(ew.getEnquiryWatchStatus().timerRunning).toBe(false);
  });

  describe("card content — the user sees what was asked without opening the mailbox", () => {
    const now = Date.now();
    const thread = {
      key: "r:enq-9@vendor.com",
      subject: "Quote for shop fitout",
      participants: ["mahendra@vendor.com"],
      lastSeen: new Date(now - 600 * 1000).toISOString(),
      messages: 2,
      topics: ["quote", "fitout"],
      accountIds: ["andy@liteco.com.au"],
    };
    const mail = {
      from: "Mahendra <mahendra@vendor.com>",
      to: "andy@liteco.com.au",
      cc: "pm@vendor.com",
      subject: "Quote for shop fitout",
      messageId: "<enq-9@vendor.com>",
      snippet: "Hi Andy, could you quote the shop fitout at 12 George St? Need it by March.",
    };

    it("the card carries sender, To, Cc, message id and the enquiry's own words", async () => {
      const ew = freshModule();
      const sender = makeSender();
      global.__emailMemory = makeMemory([thread], { [thread.key]: [mail] });

      await ew.scanOnce({ now, sender, threads: [thread] });

      expect(sender.calls.length).toBe(1);
      const text = sender.calls[0].text;
      expect(text).toContain("mahendra@vendor.com");
      expect(text).toContain("Quote for shop fitout");
      expect(text).toContain("could you quote the shop fitout at 12 George St");
      expect(text).not.toMatch(/\*\*|##|\[.*\]\(.*\)/); // still plain text

      // what Reply will actually use
      const rows = JSON.parse(fs.readFileSync(path.join(tmp, "email-reply-cards.json"), "utf8"));
      const p = rows[rows.length - 1];
      expect(p.from).toBe(mail.from);
      expect(p.to).toBe("andy@liteco.com.au");
      expect(p.cc).toBe("pm@vendor.com");
      expect(p.messageId).toBe("<enq-9@vendor.com>");
      expect(p.account).toBe("andy@liteco.com.au");
    });

    it("reads only the newest message, bounded, for the right mailbox", async () => {
      const ew = freshModule();
      const sender = makeSender();
      const mem = makeMemory([thread], {
        [thread.key]: [Object.assign({}, mail, { snippet: "OLD first message" }), mail],
      });
      global.__emailMemory = mem;

      await ew.scanOnce({ now, sender, threads: [thread] });

      expect(mem.threadCalls.length).toBe(1);
      expect(mem.threadCalls[0].key).toBe(thread.key);
      expect(mem.threadCalls[0].opts.limit).toBe(1);
      expect(mem.threadCalls[0].opts.accountId).toBe("andy@liteco.com.au");
      expect(sender.calls[0].text).toContain("12 George St");
      expect(sender.calls[0].text).not.toContain("OLD first message");
    });

    it("degrades to the old card when the archive has nothing (no memory, empty thread, or a throw)", async () => {
      // (a) no email memory at all
      let ew = freshModule();
      let sender = makeSender();
      delete global.__emailMemory;
      let res = await ew.scanOnce({ now, sender, threads: [thread] });
      expect(res.cards).toBe(1);
      expect(sender.calls[0].text).toContain("mahendra@vendor.com");
      expect(sender.calls[0].text).toContain("Quote for shop fitout");
      // The legacy reply card is now 2 choices only (Reply / Not needed) — "Always reply" was dropped 2026-12-24
      expect(sender.calls[0].keyboard.inline_keyboard.flat().length).toBe(2);

      // (b) memory present, but nothing archived for the thread
      ew = freshModule();
      sender = makeSender();
      global.__emailMemory = makeMemory([thread], {});
      res = await ew.scanOnce({
        now: now + 1000,
        sender,
        threads: [Object.assign({}, thread, { key: "r:empty@v.com" })],
      });
      expect(res.cards).toBe(1);
      expect(sender.calls[0].text).toContain("mahendra@vendor.com");

      // (c) threadMessages throws — the card must still go out
      ew = freshModule();
      sender = makeSender();
      global.__emailMemory = {
        recentThreads: () => [],
        threadMessages: () => {
          throw new Error("archive unreadable");
        },
      };
      res = await ew.scanOnce({
        now: now + 2000,
        sender,
        threads: [Object.assign({}, thread, { key: "r:boom@v.com" })],
      });
      expect(res.cards).toBe(1);
      expect(sender.calls.length).toBe(1);
      expect(sender.calls[0].keyboard.inline_keyboard.flat().length).toBe(2);
    });

    it("_latestMessage returns null, never a throw, for a thread with no key", () => {
      const ew = freshModule();
      global.__emailMemory = makeMemory([thread], { [thread.key]: [mail] });
      expect(ew._latestMessage({})).toBeNull();
      expect(ew._latestMessage(null)).toBeNull();
    });

    it("a very long enquiry is clipped on the card", async () => {
      const ew = freshModule();
      const sender = makeSender();
      global.__emailMemory = makeMemory([thread], {
        [thread.key]: [Object.assign({}, mail, { snippet: "Please quote ".repeat(300) })],
      });
      await ew.scanOnce({ now, sender, threads: [thread] });
      expect(sender.calls[0].text.length).toBeLessThan(1400);
    });
  });
});
