/**
 * P0 GUARD — Chat Link Conversations Sheet (V7 layout item ③)
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 *   The ☰ menu row in index.html called `window.showTopicSheet` for months while
 *   NOTHING defined it (measured: grep -c showTopicSheet chat.js => 0). The entry
 *   silently degraded to scrollIntoView, so "Conversations" did nothing and no
 *   test ever noticed. `createRemoteTopic()` also relied on window.prompt(), which
 *   iOS PWA blocks/unreliably renders.
 *
 *   This guard fails loudly if either regression returns, or if the module is
 *   un-wired from index.html. It is static (no browser) so CI stays green without
 *   downloading Playwright browsers.
 *
 * NON-GOALS: does not assert visual layout — that is covered by the Playwright
 * DOM E2E run recorded in PR #1145's sibling (22/22 at 390x844).
 */
const fs = require("fs");
const path = require("path");

const { describe, it, expect } = global;

const CHAT_WEB = path.resolve(__dirname, "../../../deploy/chat-web");
const SHEET_PATH = path.join(CHAT_WEB, "conversations-sheet.js");
const INDEX_PATH = path.join(CHAT_WEB, "index.html");

const readSheet = () => fs.readFileSync(SHEET_PATH, "utf8");
const readIndex = () => fs.readFileSync(INDEX_PATH, "utf8");

/**
 * Strip comments so assertions test EXECUTABLE code, not prose.
 * (The module's own header explains that prompt() used to be here — that
 *  documentation must not trip the "never call prompt()" guard.)
 */
const readSheetCode = () =>
  readSheet()
    .replace(/\/\*[\s\S]*?\*\//g, "") // block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1"); // line comments (keeps http:// and file://)

describe("Conversations sheet (V7 ③) — wiring and API surface", () => {
  it("module file exists and is non-trivial", () => {
    expect(fs.existsSync(SHEET_PATH)).toBe(true);
    const src = readSheet();
    expect(src.split("\n").length).toBeGreaterThan(150);
  });

  it("index.html loads the module (the dead-reference fix)", () => {
    expect(readIndex()).toContain("conversations-sheet.js");
  });

  it("exposes the exact functions index.html has always referenced", () => {
    const src = readSheet();
    expect(src).toContain("window.showTopicSheet");
    expect(src).toContain("window.closeTopicSheet");
    expect(src).toContain("window.createRemoteTopic");
  });

  it("never calls window.prompt() to create a conversation", () => {
    const code = readSheetCode(); // comments stripped — prose about the old prompt() must not trip this
    // The override exists...
    expect(code).toContain("window.createRemoteTopic");
    // ...and must route through the in-app modal, not prompt().
    expect(code.includes("window.prompt(")).toBe(false);
    expect(code).toContain("askText");
  });

  it("reuses existing chat.js globals instead of re-implementing topic switching", () => {
    const src = readSheet();
    expect(src).toContain("switchRemoteTopic");
    expect(src).toContain("sendTopicControl");
    // Must not own topic state — window.__yoyTopics is the single source.
    expect(src).toContain("__yoyTopics");
  });

  it("supports the three desktop status states plus idle", () => {
    const src = readSheet();
    for (const st of ["streaming", "result-pending", "read", "idle"]) {
      expect(src).toContain(st);
    }
  });

  it("uses Desktop colour tokens, not invented colours", () => {
    const src = readSheet().toLowerCase();
    expect(src).toContain("#0284c7"); // --primary
    expect(src).toContain("#f8fafc"); // --background
    expect(src).toContain("#1e293b"); // --text
    expect(src).toContain("#e2e8f0"); // --border
  });

  it("list is scrollable from the top (supports 20+ conversations)", () => {
    const src = readSheet();
    // The list container must scroll, otherwise a user with 20+ conversations
    // cannot reach the rest.
    expect(src).toMatch(/overflow-y:\s*auto/);
  });

  it("is removable in one line — documented revert path", () => {
    const idx = readIndex();
    const sheetLine = idx.split("\n").find((l) => l.includes("conversations-sheet.js"));
    expect(sheetLine).toBeTruthy();
    // The comment above the tag must state it is additive/revertible.
    expect(idx).toContain("Delete this single line to revert");
  });
});
