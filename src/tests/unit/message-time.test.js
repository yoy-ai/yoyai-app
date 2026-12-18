// message-time.test.js — P1 debt 2026-11-19 (chat-history timestamp head).
// Covers: (1) mixed timestamp forms render distinct CORRECT labels;
// (2) head label advances to the NEWEST step time, never backwards;
// (3) null-contract fallback to now for 0/NaN/undefined.
// Pure-logic + minimal DOM stub (no jsdom in repo).
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire } from "node:module";

// ── minimal DOM stub: enough for _applyMsgTime/_advanceHeadTime ──
function _el(tag) {
  return {
    tagName: tag,
    className: "",
    textContent: "",
    title: "",
    dataset: {},
    children: [],
    _cls: new Set(),
    get classList() {
      const s = this._cls;
      this.className = [...s].join(" ");
      return {
        add: (c) => {
          s.add(c);
          this.className = [...s].join(" ");
        },
        remove: (c) => {
          s.delete(c);
          this.className = [...s].join(" ");
        },
      };
    },
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    querySelector(sel) {
      // match by className exactly as the real DOM does for ".message-time"
      if (sel === ".message-time") return this.children.find((c) => c.className === "message-time") || null;
      return null;
    },
  };
}
global.document = { createElement: (t) => _el(t) };

// load single owner AFTER stub (it exports functions unconditionally via module)
const _req = createRequire(import.meta.url);
const { _normMsgTs, _fmtMsgTime, _applyMsgTime, _advanceHeadTime } = _req("../../renderer/js/message-time.js");

const TS = {
  // three distinct moments, three distinct labels by construction
  epochNum: 1795011878552, // numeric epoch ms (22:44 local 19/11)
  isoStr: "2026-11-19T12:10:00.000Z", // ISO string form
  zero: 0, // legacy/absent
};

describe("P1 history timestamp labels", () => {
  afterEach(() => vi.restoreAllMocks());
  it("three mixed timestamp forms -> three distinct correct labels", () => {
    // FREEZE the clock. Label 3 legitimately falls back to "now" (_normMsgTs(0) || Date.now()).
    // _fmtMsgTime renders HH:MM only (no date), so an UNFROZEN clock made this test a time-bomb:
    // it went red whenever the runner's wall clock landed on the same HH:MM as TS.epochNum.
    // Proven CI failure 2026-12-12T14:25:36Z — epochNum = 14:25Z, job ran at 14:25Z -> both
    // rendered "02:25 pm", Set size 2 instead of 3 (see run 48982421133).
    // FIXED_NOW is pairwise-distinct from both fixtures in EVERY timezone: the three deltas
    // (21h45m58.552s / 2h15m / 9h03m58.552s) are never multiples of 24h, so HH:MM can never
    // coincide after any whole-hour UTC offset shift.
    const FIXED_NOW = Date.parse("2026-12-01T03:07:00.000Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW);
    const d1 = _el("div"),
      d2 = _el("div"),
      d3 = _el("div");
    const l1 = _applyMsgTime(d1, TS.epochNum);
    const l2 = _applyMsgTime(d2, TS.isoStr);
    const l3 = _applyMsgTime(d3, TS.zero); // falls back to now
    expect(_normMsgTs(TS.epochNum)).toBe(1795011878552);
    expect(_normMsgTs(TS.isoStr)).toBe(Date.parse(TS.isoStr));
    const labels = [l1.textContent, l2.textContent, l3.textContent];
    expect(new Set(labels).size).toBe(3); // DISTINCT
    expect(l1.textContent).toBe(_fmtMsgTime(TS.epochNum)); // CORRECT
    expect(l2.textContent).toBe(_fmtMsgTime(Date.parse(TS.isoStr)));
    expect(Number(l1.dataset.tsMs)).toBe(TS.epochNum); // carries raw ts
    expect(l3.textContent).toBe(_fmtMsgTime(FIXED_NOW)); // fallback = frozen now, CORRECT
    clock.mockRestore();
  });

  it("one multi-step bubble: head label equals NEWEST step time", () => {
    const d = _el("div");
    const first = _applyMsgTime(d, 1795000000000); // step 1: earlier
    expect(first.textContent).toBe(_fmtMsgTime(1795000000000));
    const later = 1795000000000 + 42 * 60 * 1000; // step 2: +42min
    const head = _advanceHeadTime(d, later);
    expect(head.dataset.tsMs).toBe(String(later)); // head = newest
    expect(head.textContent).toBe(_fmtMsgTime(later));
    expect(d.children.length).toBe(1); // advanced in place, not re-added
  });

  it("head never goes backwards on out-of-order arrival", () => {
    const d = _el("div");
    _applyMsgTime(d, 1795000000000 + 3600_000);
    const head = _advanceHeadTime(d, 1795000000000); // older ts arrives late
    expect(head.dataset.tsMs).toBe(String(1795000000000 + 3600_000));
  });

  it("null contract: 0/NaN/undefined -> now, no throw", () => {
    const d = _el("div");
    const before = Date.now();
    const l = _applyMsgTime(d, undefined);
    expect(Number(l.dataset.tsMs)).toBeGreaterThanOrEqual(before);
    expect(_normMsgTs(NaN)).toBe(0);
    expect(_normMsgTs("not-a-date")).toBe(0);
  });
});
