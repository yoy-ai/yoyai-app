"use strict";
// U3 φ1 驗收測試 — vitest port (C918 test-debt-71).
// 2026-11-13 debt beat: vitest's expect() is now the single owner of the verdict.
// The old hand-rolled `pass`/`fail` counter printed FAIL lines but only surfaced
// one of them to the runner (`expect(fail).toBe(0)`), so a classifier regression
// logged a failure and still exited green. Its `.catch` also rebuilt the error
// without `cause`, relabelling an assertion failure as "sweep threw".
import { test, expect } from "vitest";

const d = require("../../tools/popup-dispatcher.js");

const cases = [
  ["banner+undecided", { kind: "cookie_banner", webAction: "none", undecided: true }, "undecided"],
  ["banner actionable", { kind: "cookie_banner", webAction: "reject" }, "actionable"],
  ["os_dialog", { kind: "os_dialog" }, "actionable"],
  ["print_dialog", { kind: "print_dialog" }, "hitl"],
  ["confirm_delete", { kind: "confirm_delete" }, "hitl"],
  ["download safe", { kind: "download", ext: ".pdf" }, "actionable"],
  ["download dangerous", { kind: "download", ext: ".exe" }, "deny"],
  ["oauth", { kind: "oauth" }, "hitl"],
  ["credential win title", { kind: "credential_window", title: "Windows Security" }, "hitl"],
  ["toast", { kind: "toast" }, "actionable"],
  ["web permission", { kind: "permission_prompt", surface: "web" }, "actionable"],
  ["os permission", { kind: "permission_prompt", surface: "os" }, "hitl"],
  ["unknown overlay", { kind: "unknown_overlay" }, "blocker"],
  ["anti_bot", { kind: "anti_bot" }, "deny"],
  ["total unknown", { kind: "weird_thing" }, "undecided"],
];

test.each(cases)("classify: %s", (_name, ev, expected) => {
  expect(d.classify(ev).category).toBe(expected);
});

test("DANGEROUS_EXT_RE denies every executable extension", () => {
  for (const ext of [".exe", ".dmg", ".sh", ".bat", ".msi", ".pkg", ".cmd", ".js", ".vbs", ".scr"]) {
    expect(d.DANGEROUS_EXT_RE.test(ext), ext).toBe(true);
  }
});

test("DANGEROUS_EXT_RE allows safe extensions", () => {
  for (const ext of [".pdf", ".png", ".zip", ".csv"]) {
    expect(d.DANGEROUS_EXT_RE.test(ext), ext).toBe(false);
  }
});

test("HITL_TITLE_RE is reused, not re-declared", () => {
  expect(d.HITL_TITLE_RE.test("Sign in to continue")).toBe(true);
  expect(d.HITL_TITLE_RE.test("Notepad")).toBe(false);
});

test("sweep() is non-blocking (invariant-4)", async () => {
  const r = await d.sweep({ platform: process.platform });
  expect(r.ok).toBe(true);
  expect(typeof r.durationMs).toBe("number");
});
