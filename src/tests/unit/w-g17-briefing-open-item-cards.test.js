/**
 * G17 — [Boss 2026-12-24] "Every email in the briefing should have a REAL card,
 * not plain text [A]/[B]/[C]" + "show the BACKGROUND of the email, not just the ask"
 * + "filter out disclaimers / footers".
 *
 * Locks:
 *   1. after a successful briefing an open-item card pass runs (after the enquiry pass,
 *      before the success mark) — so briefing emails are tappable, not typed
 *   2. one card per open item, carrying the thread SUBJECT as the background
 *   3. footer / disclaimer text is never turned into a card
 *   4. already-carded threads are skipped (same watermark as the enquiry watch)
 *   5. at most MAX_OPEN_ITEM_CARDS (5) per briefing
 *   6. fail-open — a throwing email memory never fails the briefing
 */
const path = require("path");
const fs = require("fs");

const MOD = path.join(__dirname, "..", "..", "runtime", "routine-agent", "morning-briefing.js");
const RC_PATH = require.resolve(path.join(__dirname, "..", "..", "email", "reply-card.js"));
const EW_PATH = require.resolve(path.join(__dirname, "..", "..", "email", "enquiry-watch.js"));

function loadFresh() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

function stubCardModule() {
  const sent = [];
  require.cache[RC_PATH] = {
    id: RC_PATH,
    filename: RC_PATH,
    loaded: true,
    exports: {
      buildEmailCard: (o) => ({ text: "CARD " + (o.subject || ""), reply_markup: { inline_keyboard: [] }, _o: o }),
    },
  };
  return sent;
}

function stubWatch({ carded = false, delivered = true } = {}) {
  const state = { delivered: [], marked: [] };
  require.cache[EW_PATH] = {
    id: EW_PATH,
    filename: EW_PATH,
    loaded: true,
    exports: {
      deliverCard: async (card) => {
        if (delivered) state.delivered.push(card);
        return delivered;
      },
      wasCarded: () => carded,
      markCarded: (k) => {
        state.marked.push(k);
        return true;
      },
    },
  };
  return state;
}

describe("w-g17 briefing open-item reply cards", () => {
  const origRc = require.cache[RC_PATH];
  const origEw = require.cache[EW_PATH];
  let mb;

  beforeEach(() => {
    mb = loadFresh();
  });

  afterEach(() => {
    global.__emailMemory = undefined;
    if (origRc) require.cache[RC_PATH] = origRc;
    else delete require.cache[RC_PATH];
    if (origEw) require.cache[EW_PATH] = origEw;
    else delete require.cache[EW_PATH];
  });

  test("source wires the open-item pass after the enquiry pass, before the success mark", () => {
    const src = fs.readFileSync(MOD, "utf8");
    const exec = src.indexOf("const result = await _executionFn({");
    const enquiry = src.indexOf("await _deliverEnquiryCardsForBriefing();");
    const open = src.indexOf("await _deliverOpenItemCardsForBriefing();");
    const mark = src.indexOf("_lastBriefingTime = startedAt;");
    expect(exec).toBeGreaterThan(-1);
    expect(enquiry).toBeGreaterThan(exec);
    expect(open).toBeGreaterThan(enquiry);
    expect(mark).toBeGreaterThan(open);
  });

  test("delivers one tappable card per open item, with the thread subject as background", async () => {
    stubCardModule();
    const w = stubWatch();
    global.__emailMemory = {
      openItems: () => [
        {
          kind: "ask",
          address: "kim@northcroft.au",
          text: "Can you confirm the Ansul extension?",
          at: "2026-12-22T00:00:00Z",
          threadKey: "t1",
          ageDays: 2,
        },
        {
          kind: "promise",
          address: "peter@liteco.com.au",
          text: "I will send the quote today",
          at: "2026-12-23T00:00:00Z",
          threadKey: "t2",
          ageDays: 1,
        },
      ],
      recentThreads: () => [
        { key: "t1", subject: "PPG Lounge — Sydney T2 fit-off" },
        { key: "t2", subject: "Belmont North Woolworths fitout quote" },
      ],
    };
    const out = await mb.deliverOpenItemCards();
    expect(out.delivered).toBe(2);
    expect(w.delivered.length).toBe(2);
    const subjects = w.delivered.map((c) => c._o.subject).sort();
    expect(subjects).toEqual(["Belmont North Woolworths fitout quote", "PPG Lounge — Sydney T2 fit-off"]);
    expect(w.marked.length).toBe(2);
  });

  test("never turns a disclaimer / footer into a card", async () => {
    stubCardModule();
    const w = stubWatch();
    global.__emailMemory = {
      openItems: () => [
        {
          kind: "ask",
          address: "x@y.z",
          text: "Please consider the environment before printing this email.",
          at: "2026-12-22T00:00:00Z",
          threadKey: "t9",
        },
        {
          kind: "ask",
          address: "kim@northcroft.au",
          text: "Real question here",
          at: "2026-12-22T00:00:00Z",
          threadKey: "t1",
        },
      ],
      recentThreads: () => [],
    };
    const out = await mb.deliverOpenItemCards();
    expect(out.delivered).toBe(1);
    expect(w.delivered.length).toBe(1);
    expect(w.delivered[0]._o.from).toBe("kim@northcroft.au");
  });

  test("skips a thread that was already carded (same watermark)", async () => {
    stubCardModule();
    const w = stubWatch({ carded: true });
    global.__emailMemory = {
      openItems: () => [{ kind: "ask", address: "a@b.c", text: "hello?", at: "2026-12-22T00:00:00Z", threadKey: "t1" }],
      recentThreads: () => [],
    };
    const out = await mb.deliverOpenItemCards();
    expect(out.considered).toBe(0);
    expect(out.delivered).toBe(0);
    expect(w.delivered.length).toBe(0);
  });

  test("caps at 5 cards per briefing", async () => {
    stubCardModule();
    stubWatch();
    const items = [];
    for (let i = 0; i < 8; i += 1) {
      items.push({
        kind: "ask",
        address: "p" + i + "@x.com",
        text: "question " + i,
        at: "2026-12-22T00:00:00Z",
        threadKey: "t" + i,
      });
    }
    global.__emailMemory = { openItems: () => items, recentThreads: () => [] };
    const out = await mb.deliverOpenItemCards();
    expect(out.considered).toBe(5);
    expect(out.delivered).toBe(5);
  });

  test("fail-open when the email memory throws", async () => {
    stubCardModule();
    stubWatch();
    global.__emailMemory = {
      openItems: () => {
        throw new Error("boom");
      },
      recentThreads: () => [],
    };
    const out = await mb.deliverOpenItemCards();
    expect(out).toEqual({ considered: 0, delivered: 0, skipped: 0 });
  });
});
