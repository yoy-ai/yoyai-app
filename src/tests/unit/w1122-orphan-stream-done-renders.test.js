// [2026-11-30 port of win c3c282495] A stream-done with no assistant bubble must RENDER the
// final text into a fresh bubble. Before this, the renderer warned "text would be lost" and
// returned — and because the stream id was already marked seen, the onNewChat broadcast was
// deduped and the silence watchdog was disarmed as "already rendered". Three guards deadlocked
// and a completed turn rendered NOWHERE: the user stares at a finished turn that shows nothing.
//
// This is a pin, not a style check: the recovery must call the bubble factory WITH the final
// text, and it must return the new bubble so the caller's rawText bookkeeping still runs.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const SRC = path.join(process.cwd(), "src/renderer/js/index-inline-stream-done.js");
const src = fs.readFileSync(SRC, "utf8");

function branch() {
  const start = src.indexOf("if (!_activeBubbleRaw && _finalText) {");
  expect(start, "orphan branch must exist").toBeGreaterThan(-1);
  const end = src.indexOf("} else if (_activeBubbleRaw", start);
  expect(end, "orphan branch must be followed by the typing-indicator guard").toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("orphan stream-done reply (win c3c282495)", () => {
  it("creates a bubble with the final text instead of dropping it", () => {
    const b = branch();
    expect(b).toMatch(/_createAssistantBubble\(/);
    expect(b).toMatch(/_createAssistantBubble\(\s*_finalText\s*\)/);
  });

  it("returns the rescued bubble so rawText bookkeeping still runs downstream", () => {
    const b = branch();
    expect(b).toMatch(/return\s+_liveBubble\(_rescued\)\s*\|\|\s*_rescued/);
  });

  it("hides the typing indicator when it rescues", () => {
    expect(branch()).toMatch(/hideTypingIndicator\(\)/);
  });

  it("never silently drops a non-empty reply when the factory is unavailable", () => {
    const b = branch();
    // the only tolerated no-render path is a LOUD warn that says so
    expect(b).toMatch(/text not rendered/);
  });

  it("guards the recovery so a renderer exception cannot kill the stream-done handler", () => {
    expect(branch()).toMatch(/try\s*\{/);
    expect(branch()).toMatch(/catch\s*\(e\)/);
  });
});
