/**
 * [win-sync w1137b/e] The capability block must state that the attached schema is truth. Without this line the
 * model refuses calls it could make — it cites a stale "unavailable tool" error from earlier in the topic and
 * never attempts the call, so a shipped capability looks broken from the user's seat.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = readFileSync(path.join(ROOT, "src/runtime/sdk/tool-awareness-block.js"), "utf8");

describe("schema-is-truth is stated, not implied", () => {
  it("sits directly under the capabilities heading (where the model reads it)", () => {
    const i = SRC.indexOf("## YOUR CAPABILITIES — CURRENTLY ACTIVE TOOLS");
    expect(i).toBeGreaterThan(-1);
    const after = SRC.slice(i, i + 900);
    expect(after).toMatch(/single source of\s*\n?\s*truth/i);
  });

  it("names the stale-history failure mode explicitly", () => {
    expect(SRC).toMatch(/STALE/);
    expect(SRC).toMatch(/Model tried to call unavailable tool/);
  });

  it("demands an actual attempt in THIS turn before claiming absence", () => {
    expect(SRC).toMatch(/NEVER state that a tool/);
    expect(SRC).toMatch(/attempted that exact call in THIS\s*\n?\s*turn and it failed/);
  });

  it("tells the model what to do instead — call it", () => {
    expect(SRC).toMatch(/the correct action is to call it/);
  });
});
