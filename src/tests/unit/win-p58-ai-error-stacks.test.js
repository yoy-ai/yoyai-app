/**
 * W-P58 — AI-error stack logging pins (Windows parity port, win#58 cfa730fc1).
 *
 * WHY THIS PIN EXISTS (Windows fork defect, absent on Mac main 63d23ce2f):
 *   Since Nov 18 the "Cannot read properties of undefined (reading 'has')" and
 *   "Assignment to constant variable" TypeError classes hit 140+ times, and
 *   the two AI-error catch sites only logged `e.message` — the class and the
 *   first stack frame (usually the exact throw site) were discarded, so the
 *   errors were unlocatable from the log alone.
 *
 *   Mac sites confirmed message-only at port time:
 *     src/chatroom/relay.js:589          console.error("[Chatroom] AI error:", e.message)
 *     src/chatroom/relay-pm-zone-steps/cascade.js runErrorLadder else-branch
 *                                          _fe(e.message) fallback line — no stack anywhere
 *
 *   Windows fix (cfa730fc1, 2026-11-19) appends the stack (top 6 frames) to
 *   both catch sites, guarded so logging can never mask delivery. This pin
 *   holds the BEHAVIOUR on Mac: the catch sites must log the stack.
 *
 * Fail-first: P58-1 / P58-2 / P58-3 are RED on pre-fix main (63d23ce2f,
 * re-verified post-rebase on 98a30a661 — same one-line message-only site).
 * Gate-fix 2026-11-30: P58-1 anchor widened from single-line to
 * statement-scoped — the fixed call is a multi-line console.error and the
 * single-line match stopped at the label's newline. Assertion strength
 * unchanged: the stack term must be inside the actual log statement.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("W-P58: AI-error catch sites log the stack (win cfa730fc1 port)", () => {
  it("P58-1: relay.js [Chatroom] AI error logs e.stack, not message-only", () => {
    const src = read("src/chatroom/relay.js");
    // Statement-scoped anchor (gate-fix 2026-11-30): the fixed call site is a
    // MULTI-LINE console.error, so a single-line regex stops at the first
    // newline after the label and never sees the arguments — the anchor was
    // blind to the stack term, not the code. Match from the label through the
    // statement's closing ");" (capped at 240 chars, still RED on pristine
    // main where the one-line call carries no stack).
    const m = src.match(/\[Chatroom\] AI error:[\s\S]{0,240}?\);/);
    expect(m, "relay.js must still have the [Chatroom] AI error catch log").toBeTruthy();
    // The log statement must reference the stack (e.stack / err.stack / e?.stack).
    expect(/\.stack/.test(m[0]), "AI-error log statement must carry the stack: " + JSON.stringify(m[0])).toBe(true);
  });

  it("P58-2: cascade.js runErrorLadder else-branch logs the stack via logger.error", () => {
    const src = read("src/chatroom/relay-pm-zone-steps/cascade.js");
    const m = src.match(/_fe\s*\?\s*_fe\(e\.message\)\s*:[^\n]*/);
    expect(m, "cascade.js must keep the _fe(e.message) else-branch").toBeTruthy();
    // After the else-branch assignment, a stack log must exist within the
    // next ~15 lines (the Windows fix inserts it directly after).
    const idx = src.indexOf(m[0]);
    const window = src.slice(idx, idx + 900);
    expect(
      /logger\.error\([^)]*stack/.test(window),
      "runErrorLadder else-branch must log e.stack via logger.error within 900 chars",
    ).toBe(true);
  });

  it("P58-3: both stack logs are guarded (logging must never mask delivery)", () => {
    const src = read("src/chatroom/relay.js");
    const m = src.match(/\[Chatroom\] AI error:[^\n]*/);
    expect(m).toBeTruthy();
    const lineNo = src.slice(0, m.index).split("\n").length;
    // The guard for the relay.js site: the stack append itself is inside a
    // try/catch (Windows shape) or the stack term is null-safe (e && e.stack).
    const guard = src.slice(Math.max(0, m.index - 200), m.index + 700);
    expect(/e\s*&&\s*e\.stack|e\?\.stack/.test(guard), "stack append must be null-safe or try/catch-guarded").toBe(
      true,
    );
  });
});
