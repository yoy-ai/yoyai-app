// [re-anchor 2026-12-20 — David, autoloop dead-code removal] src/renderer/js/index-inline-families.js touched (Z1 autoloop rich-card family deleted — 0 autoloop refs left in the file; no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * ui-msg-bubble-width.test.js — regression guard for the "narrow column" bug
 *
 * Boss report (2026-10-27): agent replies occasionally rendered as a very
 * narrow vertical column, and the streaming speaker button jumped to the right
 * edge, making it narrower still. The UI looked broken and unreliable.
 *
 * Root cause chain (all had to be true for the bug to appear):
 *   1. `.messages` is a column flex container.
 *   2. `.message.assistant` had `align-self: flex-start`, meaning NO stretch,
 *      so the row sized to its own max-content.
 *   3. `.message-bubble` has `white-space: pre-wrap`, so max-content is the
 *      LONGEST HARD LINE. Any reply containing newlines (reports, bullet lists,
 *      tables - i.e. most agent replies) collapsed to that line's width.
 *   4. A previous JS fix also set `bubble.style.width = "auto"` INLINE, which
 *      outranks the stylesheet and defeated the CSS repair.
 *
 * These assertions pin the invariants so no future refactor can bring it back.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const CSS = fs.readFileSync(path.join(ROOT, "src/renderer/css/main.css"), "utf8");
const TTS = fs.readFileSync(path.join(ROOT, "src/renderer/js/tts-auto-speak.js"), "utf8");
const FAMILIES = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-inline-families.js"), "utf8");

/** Collapse runs of whitespace so formatting changes do not break the test. */
const norm = (s) => s.replace(/\s+/g, " ");

describe("chat bubble never collapses into a narrow column", () => {
  it("assistant messages stretch to the row instead of shrink-to-fit", () => {
    const blocks = [...CSS.matchAll(/\.message\.assistant\s*\{([^}]*)\}/g)].map((m) => norm(m[1]));

    expect(blocks.length).toBeGreaterThan(0);
    const stretchBlocks = blocks.filter((b) => b.includes("align-self: stretch"));
    expect(stretchBlocks.length).toBeGreaterThan(0);

    const lastBlock = blocks[blocks.length - 1];
    expect(lastBlock).toContain("align-self: stretch");
    expect(lastBlock).not.toContain("align-self: flex-start");
  });

  it("the assistant bubble fills the row with the 90% visual cap", () => {
    const m = CSS.match(/\.message\.assistant\s*>\s*\.message-bubble\s*\{([^}]*)\}/);
    expect(m, "missing .message.assistant > .message-bubble rule").toBeTruthy();
    const body = norm(m[1]);
    expect(body).toContain("width: 100%");
    expect(body).toContain("max-width: 90%");
  });

  it("no inline width/maxWidth is forced onto the bubble at runtime", () => {
    expect(TTS).not.toMatch(/bubble\.style\.width\s*=/);
    expect(TTS).not.toMatch(/bubble\.style\.maxWidth\s*=/);
    expect(TTS).not.toMatch(/bubble\.style\.minWidth\s*=/);
  });

  it("the speaker button gets its own row below the bubble", () => {
    expect(norm(TTS)).toContain("bubble.parentNode.insertBefore(btnRow, bubble.nextSibling)");
    expect(TTS).not.toMatch(/wrap\.appendChild\(bubble\)/);
  });

  it("the streaming render path also attaches the speaker button", () => {
    expect(norm(FAMILIES)).toMatch(/addTTSButton\s*\(\s*div\s*,\s*text\.trim\(\)\s*\)/);
  });
});
