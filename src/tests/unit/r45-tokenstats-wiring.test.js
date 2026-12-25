// r45 — [AME C40] getTokenStatsSummary wiring guard
// The reader existed since Sep 9 but was never exported (zero consumers).
// C40 wired it: engine-helpers exports -> engine.js facade -> /tokenstats slash.
// Guards: (1) export chain intact (2) slash command present (3) live read works.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "../../..");
const helpersSrc = fs.readFileSync(path.join(SRC, "src/ai/engine-helpers.js"), "utf8");
const engineSrc = fs.readFileSync(path.join(SRC, "src/ai/engine.js"), "utf8");
const slashSrc = fs.readFileSync(path.join(SRC, "src/chatroom/relay-slash-commands.js"), "utf8");
const tableSrc = fs.readFileSync(path.join(SRC, "src/chatroom/relay-slash-command-table.js"), "utf8"); // debt 7.5 re-anchor 2026-11-17; re-anchor 2026-12-20 (help text additions only, tokenstats row untouched)

describe("r45 tokenstats wiring [AME C40]", () => {
  it("G1: engine-helpers exports getTokenStatsSummary", () => {
    const m = helpersSrc.match(/module\.exports = \{[\s\S]*?\}/);
    expect(m).toBeTruthy();
    expect(m[0]).toMatch(/\bgetTokenStatsSummary\b/);
  });

  it("G2: engine.js facade destructure + export", () => {
    expect(engineSrc).toMatch(/\bgetTokenStatsSummary,\n/);
    const m = engineSrc.match(/module\.exports = \{[\s\S]*?\};/);
    expect(m[0]).toMatch(/\bgetTokenStatsSummary\b/);
  });

  it("G3: /tokenstats slash command exists in the slash deck (re-anchored 2026-11-17 debt 7.5: host dispatcher + relay-slash-command-table.js)", () => {
    expect(tableSrc).toContain('name: "tokenstats", match: ["/tokenstats"], handler: "_slashTokenstats"'); // re-anchored 2026-11-17 debt 7.5: table row + verbatim body replace the old host if-line
  });

  it("G4: reader returns object (live, graceful when no data)", () => {
    const { getTokenStatsSummary } = require(path.join(SRC, "src/ai/engine.js"));
    const s = getTokenStatsSummary();
    // null (no dir) or object with providers — both acceptable shapes
    expect(s === null || (typeof s === "object" && "providers" in s)).toBe(true);
  });

  it("G5: _logTokenStats still exported (writer half must never break)", () => {
    expect(helpersSrc.match(/module\.exports = \{[\s\S]*?\}/)[0]).toMatch(/\b_logTokenStats\b/);
  });
});
