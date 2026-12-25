// [guard-drift re-anchor 2026-12-22 — PR #5417] src/ipc/email-handlers.js touched (invalidateSafe() call added after calendar-set-ics-url — one added line; no assertion target in this file moved; suite re-run green).
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/ipc/email-handlers.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [re-anchor 2026-12-20 — Hugo, email digest persist] src/ipc/email-handlers.js touched (persistDigest hand-off line only — no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// [re-anchor 2026-12-19 — Eric, digest calendar hand-off] src/ipc/email-handlers.js touched (calendarIntelligence ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/ipc/email-handlers.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * m-mvf4iq6c P4 — Email Memory tests.
 * Covers: incremental indexing, contact/thread memory build, promise + ask
 * extraction, promise resolution, bot filtering, CJK tokenisation + search,
 * corrupt-state recovery, caps and open-item ordering.
 *
 * READ-ONLY: pure local fixtures under os.tmpdir(), no IMAP, no mail mutation.
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");
const { EmailMemory, tokenize } = require("../../email/email-memory");

const ME = "user@example.com";
const ALICE = "alice@acme.com";

function mkDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mvf4iq6c-p4-"));
}

/** Build an engine bound to a temp archive dir. */
function makeEngine(opts = {}) {
  const dir = opts.dir || mkDir();
  const archive = path.join(dir, "archive");
  fs.mkdirSync(archive, { recursive: true });
  const eng = new EmailMemory({
    getEmailArchiveDir: () => archive,
    getConfig: () => ({ emailMemory: { email: ME }, emailAccounts: [{ email: ME }] }),
    dataDir: archive,
    log: () => {},
  });
  return { eng, dir, archive };
}

function writeEmail(archive, n, email) {
  fs.writeFileSync(path.join(archive, `m${String(n).padStart(3, "0")}.json`), JSON.stringify(email));
}

// [re-pin 2026-11-14] These fixture dates used to be hardcoded calendar dates
// (2026-09-10 / -11 / -12). The engine prunes open asks older than
// DEFAULTS.staleAskDays (60 days), so the shared fixtures silently aged out of
// the live window as wall-clock advanced and the ask assertions failed with no
// product or test-logic change. Anchor them to "now" so the test measures
// extraction + retention, not how long ago this file was written.
const DAY = 86400000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString();

const inbound = {
  threadId: "T1",
  messageId: "<a1@acme.com>",
  from: `Alice Wong <${ALICE}>`,
  to: [ME],
  subject: "Invoice for September",
  date: daysAgo(5),
  body: "Hi Boss, could you please confirm the September invoice total? Also let me know if you need a PDF copy.",
};

const outbound = {
  threadId: "T1",
  messageId: "<a2@example.com>",
  from: `Boss <${ME}>`,
  to: [ALICE],
  subject: "Re: Invoice for September",
  date: daysAgo(4),
  body: "Thanks Alice. I will send the signed PO tomorrow. Confirmed the total is correct.",
};

const resolution = {
  threadId: "T1",
  messageId: "<a3@example.com>",
  from: `Boss <${ME}>`,
  to: [ALICE],
  subject: "Re: Invoice for September",
  date: daysAgo(3),
  body: "Here is the signed PO as promised. Attached the final document.",
};

describe("P4 email-memory tokenize", () => {
  it("splits latin words and CJK runs, drops stopwords", () => {
    const t = tokenize("Please confirm the invoice 確認發票金額");
    expect(t).toContain("confirm");
    expect(t).toContain("invoice");
    expect(t).not.toContain("the");
    expect(t.some((x) => /[\u4e00-\u9fff]/.test(x))).toBe(true);
  });
});

describe("P4 email-memory buildIndex", () => {
  it("builds contact + thread memory and extracts promises and asks", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, inbound);
    writeEmail(archive, 2, outbound);

    const r = await eng.buildIndex();
    expect(r.error).toBeUndefined();
    expect(r.scanned).toBe(2);
    expect(r.added).toBe(2);
    expect(r.contacts).toBe(1);
    expect(r.threads).toBe(1);
    expect(r.saved).toBe(true);

    const c = eng.getContact(ALICE);
    expect(c).toBeTruthy();
    expect(c.messages).toBe(2);
    expect(c.sent).toBe(1);
    expect(c.received).toBe(1);
    expect(c.name).toContain("Alice");

    // Inbound ask captured as an open ask.
    expect(c.openAsks.length).toBeGreaterThan(0);
    expect(
      c.openAsks
        .map((a) => a.text)
        .join(" ")
        .toLowerCase(),
    ).toContain("confirm");
    // Outbound "I will send..." captured as an open promise.
    expect(c.openPromises.length).toBeGreaterThan(0);
    expect(c.openPromises[0].resolved).toBe(false);

    const t = eng.getThread("t:T1");
    expect(t.messages).toBe(2);
    expect(t.subject).toBe("Invoice for September");
    expect(t.participants).toContain(ALICE);
    expect(t.decisions.length).toBeGreaterThan(0);
  });

  it("is incremental — a second run skips already-processed mail", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, inbound);
    writeEmail(archive, 2, outbound);
    const first = await eng.buildIndex();
    expect(first.added).toBe(2);

    const second = await eng.buildIndex();
    expect(second.added).toBe(0);
    expect(second.skipped).toBe(2);
    expect(eng.getContact(ALICE).messages).toBe(2);

    // New mail only → only that one is added.
    writeEmail(archive, 3, resolution);
    const third = await eng.buildIndex();
    expect(third.added).toBe(1);
    expect(eng.getContact(ALICE).messages).toBe(3);
  });

  it("closes a promise when a later outbound mail delivers it", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, outbound); // promise
    writeEmail(archive, 2, resolution); // "Here is the signed PO as promised"
    await eng.buildIndex();
    const c = eng.getContact(ALICE);
    const open = c.openPromises.filter((p) => !p.resolved);
    expect(open.length).toBe(0);
  });

  it("never builds memory for robots / newsletters", async () => {
    const { eng, archive } = makeEngine();
    writeEmail(archive, 1, {
      threadId: "T9",
      messageId: "<bot@x>",
      from: "no-reply@github.com",
      to: [ME],
      subject: "Weekly digest",
      date: "2026-09-10T09:00:00Z",
      body: "please confirm your settings",
    });
    const r = await eng.buildIndex();
    expect(r.added).toBe(0);
    expect(eng.getContact("no-reply@github.com")).toBe(null);
  });

  it("survives a corrupt state file and restarts clean", async () => {
    const { eng, archive } = makeEngine();
    fs.writeFileSync(path.join(archive, "email-memory-state.json"), "{not json");
    writeEmail(archive, 1, inbound);
    const r = await eng.buildIndex();
    expect(r.error).toBeUndefined();
    expect(r.added).toBe(1);
    expect(eng.getContact(ALICE).messages).toBe(1);
  });

  it("does not throw on malformed email JSON", async () => {
    const { eng, archive } = makeEngine();
    fs.writeFileSync(path.join(archive, "bad.json"), "{{{");
    writeEmail(archive, 2, inbound);
    const r = await eng.buildIndex();
    expect(r.added).toBe(1);
    expect(eng.getContact(ALICE).messages).toBe(1);
  });
});

describe("P4 email-memory read API", () => {
  async function seeded() {
    const ctx = makeEngine();
    writeEmail(ctx.archive, 1, inbound);
    writeEmail(ctx.archive, 2, outbound);
    await ctx.eng.buildIndex();
    return ctx;
  }

  it("searchMemory finds by latin keyword and by CJK phrase", async () => {
    const { eng, archive } = await seeded();
    const latin = eng.searchMemory("invoice");
    expect(latin.length).toBeGreaterThan(0);
    expect(latin[0].type === "contact" || latin[0].type === "thread").toBe(true);

    writeEmail(archive, 3, {
      threadId: "T2",
      messageId: "<cn1@x>",
      from: `陳大文 <chan@hk.com>`,
      to: [ME],
      subject: "發票確認",
      date: "2026-09-13T09:00:00Z",
      body: "麻煩你確認今個月嘅發票金額，請提供收據。",
    });
    await eng.buildIndex();
    const cjk = eng.searchMemory("發票");
    expect(cjk.length).toBeGreaterThan(0);
  });

  it("openItems returns newest first and honours limit", async () => {
    const { eng } = await seeded();
    const items = eng.openItems();
    expect(Array.isArray(items)).toBe(true);
    for (let i = 1; i < items.length; i += 1) {
      expect(String(items[i - 1].at || "") >= String(items[i].at || "")).toBe(true);
    }
    expect(eng.openItems({ limit: 1 }).length).toBeLessThanOrEqual(1);
  });

  it("summaryFor returns an LLM-ready block", async () => {
    const { eng } = await seeded();
    const s = eng.summaryFor(ALICE);
    expect(s).toContain(ALICE);
    expect(s.toLowerCase()).toContain("messages:");
    expect(s).toContain("Invoice for September");
  });

  it("stats reports counts; unknown contact returns null", async () => {
    const { eng } = await seeded();
    const st = eng.stats();
    expect(st.contacts).toBe(1);
    expect(st.threads).toBe(1);
    expect(st.processed).toBe(2);
    expect(eng.getContact("nobody@nowhere")).toBe(null);
    expect(eng.summaryFor("nobody@nowhere")).toBe("");
  });

  it("caps stored open lists under a flood of promises", async () => {
    const { eng, archive } = makeEngine();
    for (let i = 0; i < 40; i += 1) {
      writeEmail(archive, i, {
        threadId: `T${i}`,
        messageId: `<p${i}@liteco.com.au>`,
        from: `Boss <${ME}>`,
        to: [ALICE],
        subject: `Promise ${i}`,
        date: `2026-09-${String((i % 28) + 1).padStart(2, "0")}T09:00:00Z`,
        body: `I will send item ${i} tomorrow.`,
      });
    }
    await eng.buildIndex();
    const c = eng.getContact(ALICE);
    expect(c.openPromises.length).toBeLessThanOrEqual(25);
  });
});

describe("P4 email-memory IPC wiring", () => {
  const handlersSrc = fs.readFileSync(path.join(__dirname, "../../ipc/email-handlers.js"), "utf-8");

  it("registers the four memory IPC channels", () => {
    for (const ch of ["email:memory-build", "email:memory-summary", "email:memory-search", "email:memory-open-items"]) {
      expect(handlersSrc).toContain(ch);
    }
  });

  it("instantiates EmailMemory and exposes it on global for tools", () => {
    expect(handlersSrc).toContain("new EmailMemory(");
    expect(handlersSrc).toContain("global.__emailMemory = emailMemory");
  });

  it("class exposes every method the handlers call", () => {
    const eng = new EmailMemory({
      getEmailArchiveDir: () => null,
      getConfig: () => ({}),
      dataDir: os.tmpdir(),
      log: () => {},
    });
    for (const m of ["buildIndex", "summaryFor", "searchMemory", "openItems", "stats", "getContact", "getThread"]) {
      expect(typeof eng[m]).toBe("function");
    }
  });
});

// [guard-drift re-anchor 2026-12-20] src/ipc/email-handlers.js touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.
