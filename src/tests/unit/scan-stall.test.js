/**
 * src/tests/unit/scan-stall.test.js
 *
 * ROW: ops:stall-detector — proves the detector actually SEES things instead of
 * asserting that it can.
 *
 * Charles's acceptance #2: "a fixture HTML page or a jsdom test that renders the
 * approval prompt markup and shows approvalModal:true, plus the same page
 * without it => false. Name the file."
 *   Fixtures: ops/fixtures/stall-approval-modal.html   (modal present  -> true)
 *             ops/fixtures/stall-no-modal.html         (modal absent   -> false,
 *                                                       but contains the real
 *                                                       "Always Allow" settings
 *                                                       sentence, so a naive text
 *                                                       scan would false-positive)
 *
 * Acceptance #3: "lastStamp 65 min old with --max-age 20 => stalled:true, ageMin:65".
 *
 * The fixtures mirror the REAL overlay markup from
 * src/renderer/js/tool-approval-modal.js:174-225 — ids and labels copied, not
 * invented. scanDocument() is the SAME function shipped over CDP to the live
 * renderer (ops/scan-stall.js serialises it with Function.prototype.toString),
 * so this test cannot drift from production behaviour.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../.."); // -> repo root
const OPS = path.join(REPO, "ops");
const scanStall = require(path.join(OPS, "scan-stall.js"));

const readFixture = (name) => new JSDOM(fs.readFileSync(path.join(OPS, "fixtures", name), "utf8")).window.document;

describe("scan-stall — acceptance 2: the detector can SEE an approval modal", () => {
  it("approvalModal is TRUE when the real approval overlay is rendered", () => {
    const doc = readFixture("stall-approval-modal.html");
    const facts = scanStall.scanDocument(doc);

    expect(facts.approvalModal).toBe(true);
    // and the verdict follows the modal, regardless of message freshness
    const v = scanStall.evaluate({ port: 9240, cdp: true, ...facts }, { maxAgeMin: 20, now: new Date() });
    expect(v.stalled).toBe(true);
    expect(v.reason).toMatch(/approval prompt on screen/i);
  });

  it('approvalModal is FALSE on the same page without the modal — even though the settings sentence says "Always Allow"', () => {
    const doc = readFixture("stall-no-modal.html");

    // The trap is real: the page DOES contain the words.
    const bodyText = doc.body.textContent || "";
    expect(bodyText).toContain("Always Allow");

    const facts = scanStall.scanDocument(doc);
    expect(facts.approvalModal).toBe(false);
  });

  it("ignores the overlay when it is display:none (answered/swept modal must not read as stalled)", () => {
    const doc = readFixture("stall-approval-modal.html");
    const overlay = doc.querySelector('[id^="devmode-approval-overlay-"]');
    expect(overlay).toBeTruthy();
    overlay.setAttribute("style", "display:none");

    expect(scanStall.scanDocument(doc).approvalModal).toBe(false);
  });

  it("reads the timestamp from the .message-time child of the LAST assistant message", () => {
    const doc = readFixture("stall-no-modal.html");
    const facts = scanStall.scanDocument(doc);
    expect(facts.assistantCount).toBe(1);
    expect(facts.lastStamp).toBe("01:34 pm");
  });
});

describe("scan-stall — acceptance 3: the age rule", () => {
  it("lastStamp 65 min old with max-age 20 => stalled:true, ageMin:65", () => {
    // now = 2026-11-24 13:40 local; 65 min earlier = 12:35 pm
    const now = new Date(2026, 10, 24, 13, 40, 0, 0);
    const v = scanStall.evaluate(
      { port: 9240, cdp: true, approvalModal: false, lastStamp: "12:35 pm" },
      { maxAgeMin: 20, now },
    );

    expect(v.ageMin).toBe(65);
    expect(v.stalled).toBe(true);
    expect(v.reason).toContain("65 min old");
    expect(v.reason).toContain("max-age 20");
  });

  it("a fresh message is NOT stalled", () => {
    const now = new Date(2026, 10, 24, 13, 40, 0, 0);
    const v = scanStall.evaluate(
      { port: 9240, cdp: true, approvalModal: false, lastStamp: "01:38 pm" },
      { maxAgeMin: 20, now },
    );
    expect(v.ageMin).toBe(2);
    expect(v.stalled).toBe(false);
  });

  it("exactly at the boundary is not stalled (strictly older-than)", () => {
    const now = new Date(2026, 10, 24, 13, 40, 0, 0);
    const v = scanStall.evaluate(
      { port: 9240, cdp: true, approvalModal: false, lastStamp: "01:20 pm" },
      { maxAgeMin: 20, now },
    );
    expect(v.ageMin).toBe(20);
    expect(v.stalled).toBe(false);
  });

  it('no parsable timestamp => no age verdict (not silently "stalled")', () => {
    const now = new Date(2026, 10, 24, 13, 40, 0, 0);
    const v = scanStall.evaluate(
      { port: 9240, cdp: true, approvalModal: false, lastStamp: null },
      { maxAgeMin: 20, now },
    );
    expect(v.ageMin).toBe(null);
    expect(v.stalled).toBe(false);
    expect(v.reason).toMatch(/not applicable/i);
  });
});

describe("scan-stall — clock parsing", () => {
  it("parses 12-hour am/pm correctly", () => {
    const now = new Date(2026, 10, 24, 13, 40, 0, 0);
    expect(scanStall.parseClock("12:05 am", now).getHours()).toBe(0);
    expect(scanStall.parseClock("12:05 pm", now).getHours()).toBe(12);
    expect(scanStall.parseClock("01:34 pm", now).getHours()).toBe(13);
  });

  it("handles day rollover: a 23:50 message read just after midnight is 15 min old, not 23h", () => {
    const now = new Date(2026, 10, 24, 0, 5, 0, 0);
    const v = scanStall.evaluate(
      { port: 9240, cdp: true, approvalModal: false, lastStamp: "11:50 pm" },
      { maxAgeMin: 20, now },
    );
    expect(v.ageMin).toBe(15);
    expect(v.stalled).toBe(false);
  });
});

describe("scan-stall — regression: text that QUOTES the labels is not a modal", () => {
  // Proven live false positive on :9260 — the agent's own chat bubble quoted
  // "Allow Once / This Session / Always Allow" and the old broad body-* text
  // scan called it an approval prompt. Independent read said overlayCount:0.
  it("does NOT flag a chat bubble that quotes the approval button labels", () => {
    const doc = readFixture("stall-chat-text-trap.html");

    // the trap is present: the page really does contain all three labels
    const bodyText = doc.body.textContent || "";
    expect(bodyText).toContain("Allow Once");
    expect(bodyText).toContain("This Session");
    expect(bodyText).toContain("Always Allow");

    expect(scanStall.scanDocument(doc).approvalModal).toBe(false);
  });

  it("does NOT flag a fixed high-z-index toast that is not an approval surface", () => {
    const doc = readFixture("stall-chat-text-trap.html");
    const toast = doc.getElementById("yoy-toast");
    expect(toast).toBeTruthy();
    expect(toast.getAttribute("style")).toContain("z-index:99999");
    expect(scanStall.scanDocument(doc).approvalModal).toBe(false);
  });

  it("still sees a REAL overlay rendered with position:fixed + high z-index", () => {
    const doc = readFixture("stall-chat-text-trap.html");
    const ov = doc.createElement("div");
    ov.id = "devmode-approval-overlay-live-1";
    ov.setAttribute("style", "position:fixed;inset:0;z-index:99999;display:flex;");
    ov.innerHTML = '<button id="devmode-approve-btn">✓ Allow Once</button>';
    doc.body.appendChild(ov);

    expect(scanStall.scanDocument(doc).approvalModal).toBe(true);
  });
});

describe("scan-stall — STDOUT key contract", () => {
  it("emits exactly {port, cdp, approvalModal, lastStamp, ageMin, stalled}", () => {
    const line = scanStall.toLine(
      9240,
      { cdp: true, approvalModal: true, lastStamp: "01:34 pm", ageMin: 6, stalled: true },
      false,
    );
    expect(Object.keys(line).sort()).toEqual(["ageMin", "approvalModal", "cdp", "lastStamp", "port", "stalled"].sort());
    expect(line).toEqual({
      port: 9240,
      cdp: true,
      approvalModal: true,
      lastStamp: "01:34 pm",
      ageMin: 6,
      stalled: true,
    });
  });

  it("a CDP-dead port gets NO verdict by default, and stalled only when opted in", () => {
    const verdict = { cdp: false, approvalModal: false, lastStamp: null, ageMin: null, stalled: true };
    expect(scanStall.toLine(9999, verdict, false).stalled).toBe(false);
    expect(scanStall.toLine(9999, verdict, true).stalled).toBe(true);
  });
});
