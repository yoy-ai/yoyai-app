import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// W231 / D5b — "which localStorage writes are actually unguarded?" becomes a
// permanent invariant instead of a one-off audit.
//
// The audit answers three different questions that are easy to confuse:
//   (a) is the write inside a `try` with a catch?           -> guarded
//   (b) if it throws, WHICH statements get skipped?          -> harm
//   (c) is that code on the module-evaluation / boot path?   -> blast radius
// (a) alone is the false green: chat.js can wrap 900 lines in one try and still
// be maimed by a single throw. So every assertion below is paired with a
// deliberately-broken fixture: a test that cannot go red proves nothing.

const REPO = path.resolve(__dirname, "../../..");
const TOOL = path.join(REPO, "scripts/chat-link-rig/ls-write-guard-audit.js");
const LIVE_CHAT = path.join(REPO, "deploy/chat-web/chat.js");

function audit(source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w231-"));
  const file = path.join(dir, "input.js");
  fs.writeFileSync(file, source);
  const out = path.join(dir, "report.json");
  const r = spawnSync(process.execPath, [TOOL, "--file", file, "--out", out, "--quiet"], {
    timeout: 120000,
    cwd: REPO,
    encoding: "utf8",
  });
  const report = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : null;
  return { status: r.status, stderr: r.stderr, report };
}

const siteAt = (report, line) => report.sites.find((s) => s.line === line);

describe("W231 ls-write-guard-audit: the tool has teeth", () => {
  it("flags a bare write inside an IIFE as CRITICAL — this is the W219 shape", () => {
    // `var t = (()=>{ localStorage.setItem(...) })()` runs at module evaluation:
    // a throw aborts the whole script, which is exactly what bricked phones.
    const { status, report } = audit(
      "var devToken = (()=>{\n  localStorage.setItem('yoy-dev-token', 'abc');\n  return 'abc';\n})();\n",
    );
    expect(report).not.toBeNull();
    const s = siteAt(report, 2);
    expect(s).toBeTruthy();
    expect(s.verdict).toBe("BARE_DEFINITE_BOOT");
    expect(s.severity).toBe("CRITICAL");
    expect(status).toBe(1); // non-zero exit so CI/gates can consume it
  });

  it("passes the same write once it is inside a local try/catch", () => {
    const { status, report } = audit(
      "var devToken = (()=>{\n  try { localStorage.setItem('yoy-dev-token', 'abc'); } catch (_) { console.debug('fixture: swallowed write error'); }\n  return 'abc';\n})();\n",
    );
    const s = siteAt(report, 2);
    expect(s.verdict).toBe("GUARDED_LOCAL");
    expect(s.severity).toBe("OK");
    expect(report.summary.critical).toBe(0);
    expect(status).toBe(0);
  });
});

describe('W231 ls-write-guard-audit: "inside a try" is not "harmless"', () => {
  it("marks a write with consequential statements after it as harm even when caught", () => {
    // one wide try: the throw is caught, but connect()/render() never run.
    const src = [
      "function boot() {",
      "  try {",
      "    localStorage.setItem('a', '1');",
      "    connectRelay();",
      "    renderGate();",
      "    registerDevice();",
      "    proceedToChat();",
      "    restoreRoute();",
      "  } catch (e) { console.debug('fixture: swallowed boot error'); }",
      "}",
      "boot();",
    ].join("\n");
    const { report } = audit(src);
    const s = siteAt(report, 3);
    expect(s.tryWithCatch).toBe(true);
    expect(s.stmtsAfter).toBeGreaterThan(3);
    expect(s.skippedRisk).toBeGreaterThan(0);
    expect(s.severity).toBe("MEDIUM");
  });

  it("stays OK when the write is the last statement in a short try", () => {
    const src = [
      "function f() {",
      "  try {",
      "    doThing();",
      "    localStorage.setItem('a', '1');",
      "  } catch (e) { console.debug('fixture: swallowed tail error'); }",
      "}",
      "f();",
    ].join("\n");
    const { report } = audit(src);
    const s = siteAt(report, 4);
    expect(s.stmtsAfter).toBe(0);
    expect(s.severity).toBe("OK");
  });
});

describe("W231 ls-write-guard-audit: helper + key extraction", () => {
  it("recognises a tight safe accessor instead of reporting it as a bare write", () => {
    const src = [
      "function _lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (_) { return false; } }",
      "var ok = _lsSet('a', '1');",
    ].join("\n");
    const { report } = audit(src);
    expect(report.summary.safeHelperNames).toContain("_lsSet");
    const s = siteAt(report, 1);
    // Inside a helper the write is ALSO literally inside a local try, so the
    // verdict taxonomy reports GUARDED_LOCAL; `inSafeHelper` is the flag that
    // says "this is the designated accessor", and both mean severity OK.
    expect(s.inSafeHelper).toBe(true);
    expect(s.verdict).toBe("GUARDED_LOCAL");
    expect(s.severity).toBe("OK");
  });

  it("does NOT label an unrelated try-only function as a safe helper", () => {
    // v1 of this tool matched "any function whose body is one try" and produced
    // 37 bogus helpers — a false green big enough to hide the real answer.
    const src = [
      "function onload() {",
      "  try {",
      "    localStorage.setItem('a', '1');",
      "    doOther();",
      "  } catch (e) { console.debug('fixture: swallowed onload error'); }",
      "}",
    ].join("\n");
    const { report } = audit(src);
    expect(report.summary.safeHelperNames).not.toContain("onload");
    expect(siteAt(report, 3).verdict).toBe("GUARDED_NARROW");
  });

  it("extracts the literal storage key so a report names the key, not just a line", () => {
    const { report } = audit(
      "try { localStorage.removeItem('yoy-invite-exp'); } catch (_) { console.debug('fixture: swallowed remove error'); }\n",
    );
    expect(siteAt(report, 1).keyLiteral).toBe("yoy-invite-exp");
  });
});

describe("W231 ls-write-guard-audit: live chat.js invariant", () => {
  it("live bundle parses and exposes a plausible number of write sites", () => {
    const src = fs.readFileSync(LIVE_CHAT, "utf8");
    const { report } = audit(src);
    expect(report).not.toBeNull();
    expect(report.summary.totalWriteSites).toBeGreaterThan(30);
    expect(report.summary.trulyUnguarded).toBeLessThanOrEqual(report.summary.totalWriteSites);
  });

  it("live bundle has ZERO bare localStorage writes reaching the boot path", () => {
    const src = fs.readFileSync(LIVE_CHAT, "utf8");
    const { report } = audit(src);
    const bad = report.sites.filter((s) => s.verdict.startsWith("BARE_"));
    expect(bad.map((s) => `L${s.line} ${s.verdict} ${s.method}(${s.keyLiteral})`)).toEqual([]);
    expect(report.summary.critical).toBe(0);
  });
});
