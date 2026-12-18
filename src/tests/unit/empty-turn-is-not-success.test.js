// empty-turn-is-not-success.test.js — a blank answer must never be reported as success.
//
// WHY (Charles, 2026-11-23 00:40, ported from window-sandbox 61cdf9c88): when every provider in the chain failed — most
// commonly because the local lane asked for a model that is not installed and got a 404 — the pipeline returned
// `{ success: true, response: "" }`. The UI drew an empty assistant card, saved it, and the caller had no way to tell a
// silent failure from a real turn. That is what a user experiences as "YOY just stopped answering".
//
// The decision lives in one exported function (emptyTurnVerdict) so it can be pinned here without booting the pipeline.
// On parent there is no such owner at all — the pipeline hardcoded success:true — which is exactly why the bug survived.

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { emptyTurnVerdict } = require("../../chatroom/relay-pm-pipeline.js");

describe("emptyTurnVerdict", () => {
  it("treats an empty string as empty and carries the real cause", () => {
    const v = emptyTurnVerdict("", {
      failovers: [{ provider: "ollama", error: "model 'llama3.3:70b' not found" }],
    });
    expect(v.isEmpty).toBe(true);
    expect(v.error).toMatch(/not found/);
  });

  it("treats whitespace-only as empty", () => {
    expect(emptyTurnVerdict("   \n\t ", {}).isEmpty).toBe(true);
  });

  it("treats a null/undefined response as empty", () => {
    expect(emptyTurnVerdict(null, null).isEmpty).toBe(true);
    expect(emptyTurnVerdict(undefined, undefined).isEmpty).toBe(true);
  });

  it("falls back to the engine-level error when no failover carries one", () => {
    const v = emptyTurnVerdict("", { error: "all providers exhausted" });
    expect(v.isEmpty).toBe(true);
    expect(v.error).toBe("all providers exhausted");
  });

  it("is empty with a null cause when nothing explains it", () => {
    const v = emptyTurnVerdict("", { failovers: [] });
    expect(v.isEmpty).toBe(true);
    expect(v.error).toBeNull();
  });

  it("never flags a real answer, even a one-character one", () => {
    expect(emptyTurnVerdict("ok", {}).isEmpty).toBe(false);
    expect(emptyTurnVerdict("⚠️ something", {}).isEmpty).toBe(false);
  });
});
