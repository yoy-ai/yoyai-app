"use strict";
/**
 * diag-trail — bounded action/error trail used to make bug reports traceable.
 * Tests cover the invariants: bounded, never throws, no secrets leak.
 */
import { describe, it, expect, beforeEach } from "vitest";

const diagTrail = require("../../runtime/diag-trail.js");

describe("diag-trail", () => {
  beforeEach(() => diagTrail.reset());

  it("records an action with tool, args summary, ok, ms, err", () => {
    diagTrail.recordAction({ tool: "email_send", args: { to: "a@b.com" }, ok: false, ms: 12, err: "SMTP 535" });
    const s = diagTrail.snapshot();
    expect(s.actions.length).toBe(1);
    expect(s.actions[0].tool).toBe("email_send");
    expect(s.actions[0].ok).toBe(false);
    expect(s.actions[0].ms).toBe(12);
    expect(s.actions[0].err).toContain("SMTP 535");
    expect(s.actions[0].args).toContain("to=a@b.com");
  });

  it("evicts the oldest action past MAX_ACTIONS (bounded)", () => {
    const max = diagTrail.LIMITS.MAX_ACTIONS;
    for (let i = 0; i < max + 7; i++) diagTrail.recordAction({ tool: "t" + i, ok: true });
    const s = diagTrail.snapshot();
    expect(s.actions.length).toBe(max);
    expect(s.actions[0].tool).toBe("t7"); // first 7 evicted
    expect(s.actions[s.actions.length - 1].tool).toBe("t" + (max + 6));
  });

  it("evicts the oldest error past MAX_ERRORS (bounded)", () => {
    const max = diagTrail.LIMITS.MAX_ERRORS;
    for (let i = 0; i < max + 3; i++) diagTrail.recordError({ scope: "s", message: "m" + i });
    const s = diagTrail.snapshot();
    expect(s.errors.length).toBe(max);
    expect(s.errors[0].message).toBe("m3");
  });

  it("never throws on hostile input", () => {
    const circular = {};
    circular.self = circular;
    expect(() => diagTrail.recordAction()).not.toThrow();
    expect(() => diagTrail.recordAction(null)).not.toThrow();
    expect(() => diagTrail.recordAction({ tool: circular, args: circular, err: circular })).not.toThrow();
    expect(() => diagTrail.recordError(null)).not.toThrow();
    expect(() => diagTrail.summarizeArgs(circular)).not.toThrow();
  });

  it("redacts token-shaped strings (no secret leaks into a report)", () => {
    const r = diagTrail.redact(
      "token=sk-abcdefghijklmnop123456789 and Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6",
      400,
    );
    expect(r).not.toContain("sk-abcdefghijklmnop");
    expect(r).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6");
    expect(r).toContain("[redacted]");
  });

  it("redacts secret-named fields", () => {
    const r = diagTrail.redact('{"password":"hunter2","api_key":"zzz"}', 400);
    expect(r).not.toContain("hunter2");
    expect(r).not.toContain("zzz");
  });

  it("collapses long string args to a size marker instead of dumping the body", () => {
    const big = "x".repeat(5000);
    const s = diagTrail.summarizeArgs({ body: big, to: "a@b.com" });
    expect(s).toContain("body=<5000 chars>");
    expect(s).not.toContain("x".repeat(200));
    expect(s).toContain("to=a@b.com");
  });

  it("summarizeArgs caps the key count", () => {
    const args = {};
    for (let i = 0; i < 20; i++) args["k" + i] = "v";
    const s = diagTrail.summarizeArgs(args);
    expect(s).toContain("more");
  });

  it("snapshot returns a copy (caller cannot mutate the trail)", () => {
    diagTrail.recordAction({ tool: "a", ok: true });
    const s = diagTrail.snapshot();
    s.actions.push({ tool: "injected" });
    expect(diagTrail.snapshot().actions.length).toBe(1);
  });

  it("recordError keeps a short stack head", () => {
    diagTrail.recordError({
      scope: "imap-sync",
      message: "EAUTH",
      code: "535",
      stack: "Error: EAUTH\n    at a (x.js:1:1)\n    at b (y.js:2:2)\n    at c\n    at d\n    at e",
    });
    const e = diagTrail.snapshot().errors[0];
    expect(e.scope).toBe("imap-sync");
    expect(e.code).toBe("535");
    expect(e.stack.split(" | ").length).toBeLessThanOrEqual(4);
  });
});
