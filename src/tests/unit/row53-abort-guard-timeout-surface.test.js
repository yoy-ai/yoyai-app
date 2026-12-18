/**
 * [Row #53 — attachment turns die silently] fail-first regression lane (David, 2026-11-22).
 *
 * ROOT CAUSE (parent bug): relay-pm-catchfamily._pmCatchAbortGuard's third
 * condition regex-tests the error MESSAGE for /abort|smart.?merge/i. Provider
 * timeouts thrown by AbortSignal.timeout reject with name "TimeoutError" and
 * message "The operation was aborted due to timeout" — the word "abort"
 * matches, so a REAL provider failure is classified as an "expected abort",
 * the catch band returns { success:true, aborted:true }, and NOTHING is
 * broadcast: user message saved, no assistant reply, no error anywhere.
 * Attachment turns are the prime victim (large payload → slow pre-processing
 * → highest chance the turn is still mid-flight when a timeout lands).
 *
 * Contract pinned here:
 *   R1 TimeoutError (provider timeout, message contains "aborted") must NOT
 *      be suppressed — the humanize ladder must surface it. FAILS on parent.
 *   R2 Genuine AbortError (name-based) is still suppressed. Green on both.
 *   R3 User-stop / smart-merge flags still suppress regardless of error shape.
 *      Green on both.
 */
"use strict";

const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { applyPmCatchFamilyMethods } = require(path.join(ROOT, "src/chatroom/relay-pm-catchfamily.js"));

function makeRelay() {
  const proto = {};
  applyPmCatchFamilyMethods(proto);
  const relay = Object.create(proto);
  relay._missionKilled = false;
  relay._missionKilledByTopic = new Set();
  return relay;
}

describe("Row #53 abort-guard misclassification — provider timeout must surface, not vanish", () => {
  it("R1: TimeoutError('aborted due to timeout') is NOT an expected abort (FAILS on parent)", () => {
    const relay = makeRelay();
    const timeoutErr = new Error("The operation was aborted due to timeout");
    timeoutErr.name = "TimeoutError";
    // On parent this returns true → turn silently dies → user sees nothing.
    expect(relay._pmCatchAbortGuard(timeoutErr, "home")).toBe(false);
  });

  it("R1b: fetch-abort timeout variant ('This operation was aborted', TimeoutError) is NOT suppressed either", () => {
    const relay = makeRelay();
    const err = new Error("This operation was aborted");
    err.name = "TimeoutError";
    expect(relay._pmCatchAbortGuard(err, "home")).toBe(false);
  });

  it("R2: genuine AbortError (DOMException-style, name='AbortError') IS still suppressed", () => {
    const relay = makeRelay();
    const abortErr = new Error("This operation was aborted");
    abortErr.name = "AbortError";
    expect(relay._pmCatchAbortGuard(abortErr, "home")).toBe(true);
  });

  it("R3a: _missionKilled flag still suppresses regardless of error shape", () => {
    const relay = makeRelay();
    relay._missionKilled = true;
    const plainErr = new Error("totally unrelated failure");
    expect(relay._pmCatchAbortGuard(plainErr, "home")).toBe(true);
  });

  it("R3b: _missionKilledByTopic still suppresses for the merged topic", () => {
    const relay = makeRelay();
    relay._missionKilledByTopic.add("topic-A");
    const plainErr = new Error("totally unrelated failure");
    expect(relay._pmCatchAbortGuard(plainErr, "topic-A")).toBe(true);
    expect(relay._pmCatchAbortGuard(plainErr, "topic-B")).toBe(false);
  });

  it("R3c: explicit smart-merge marker in message still suppresses (legacy path)", () => {
    const relay = makeRelay();
    const mergeErr = new Error("turn killed by smart-merge");
    expect(relay._pmCatchAbortGuard(mergeErr, "home")).toBe(true);
  });
});
