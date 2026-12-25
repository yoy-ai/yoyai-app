/**
 * [2026-12-24] Gap A — background/PM dispatch must pass the user message to
 * SmartRouter so content-aware tier ranking (complexity-scorer) actually runs
 * there too.
 *
 * Background: relay.js:450 already called resolve(keys, routing, messageData.text),
 * but relay-pm-dispatch.js called resolve(allKeys, routing) with no 3rd argument
 * — so every PM / scheduled / background dispatch was routed blind (tier ranking
 * skipped, reason stayed "priority"). Tier ranking only runs when the 3rd arg is
 * a non-empty string, so the omission was silent.
 *
 * Source-level guard: the repo's PM pipeline function is huge and needs a full
 * relay host to exercise, so we assert the wire rather than boot it.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.resolve(__dirname, "../../chatroom/relay-pm-dispatch.js");

describe("PM dispatch → SmartRouter taskText wire", () => {
  const src = fs.readFileSync(SRC, "utf8");

  it("_pmOrderRoutingKeys accepts a taskText argument", () => {
    expect(src).toMatch(/function _pmOrderRoutingKeys\(relay,\s*allKeys,\s*taskText\)/);
  });

  it("forwards taskText into smartRouter.resolve() as the 3rd argument", () => {
    expect(src).toMatch(/smartRouter\.resolve\(allKeys,\s*routing,\s*taskText\)/);
  });

  it("passes messageData.text at the call site", () => {
    expect(src).toMatch(/_pmOrderRoutingKeys\(this,\s*allKeys,\s*messageData\s*&&\s*messageData\.text\)/);
  });

  it("does not regress to a 2-argument resolve() call", () => {
    expect(src).not.toMatch(/smartRouter\.resolve\(allKeys,\s*routing\)\s*;/);
  });
});
