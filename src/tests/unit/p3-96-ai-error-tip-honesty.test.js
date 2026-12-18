/**
 * P3-96 — the "our model can't do tools + reasoning_effort" 400 must not be
 * reported as a user key problem.
 *
 * Boss 2026-11-04: the surfaced text was
 *   "⚠️ I had trouble processing that. Error: ... Function tools with
 *    reasoning_effort are not supported for gpt-5.6-luna ...
 *    Tip: Try again, or check Settings → API to make sure your AI key is working."
 * while the user had not chosen that model and his keys were healthy. The tip sent
 * him to Settings → API for a bug that lives in our provider chain.
 *
 * The cascade side of that bug is pinned by p3-95; this file pins the human-facing
 * surface so the two cannot drift apart again.
 */
const fs = require("fs");
const path = require("path");

// [C652 merge 2026-11-05] the ladder now lives in relay-pm-errorhumanize-family.js
// (byte-verbatim carve); pipeline.js only holds the _pmHumanizeError() delegate call.
const SRC = fs.readFileSync(path.resolve(__dirname, "../../chatroom/relay-pm-errorhumanize-family.js"), "utf8");
const HOST = fs.readFileSync(path.resolve(__dirname, "../../chatroom/relay-pm-pipeline.js"), "utf8");

describe("P3-96 model-incompatibility error surface", () => {
  it("has a dedicated branch for the tools+reasoning_effort 400", () => {
    const idx = SRC.search(/reasoning_effort[^\n]{0,60}not supported/i);
    expect(idx).toBeGreaterThan(-1);
  });

  it("that branch runs BEFORE the generic 'check Settings → API' fallback", () => {
    const branch = SRC.search(/reasoning_effort[^\n]{0,60}not supported/i);
    const generic = SRC.indexOf("make sure your AI key is working");
    expect(generic).toBeGreaterThan(-1);
    expect(branch).toBeLessThan(generic);
  });

  it("tells the user the keys are fine and no switch is needed", () => {
    const branch = SRC.search(/reasoning_effort[^\n]{0,60}not supported/i);
    const window = SRC.slice(branch).split("} else {")[0];
    expect(window).toMatch(/Your API keys are fine/i);
    expect(window).not.toMatch(/Settings → API/);
  });

  it("still keeps the generic fallback for genuinely unknown errors", () => {
    expect(SRC).toMatch(/make sure your AI key is working/);
  });
});
