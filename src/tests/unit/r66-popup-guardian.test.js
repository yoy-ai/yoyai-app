// r66 — Popup Guardian guard (BOSS DIRECTIVE 2026-10-19 P1, AME Cycle 64)
// Root cause: Eric/Brian/Grace automation hit this 4x — a click opens a NEW
// window/tab (ads, OAuth popups) and the flow silently derails because the
// page-level CDP singleton never sees browser-level target events.
// Fix: cdp-session.js ensurePopupGuardian() — browser-level Target.targetCreated
// watcher: classify -> garbage auto-close / report-only, triple-shielded.
// This test locks the eight structural elements so a refactor cannot silently
// remove the guardian (C50 lesson: guards follow code).
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const SESSION = path.join(__dirname, "..", "..", "tools", "cdp-session.js");
const STATE = path.join(__dirname, "..", "..", "tools", "cdp-state.js");
const src = fs.readFileSync(SESSION, "utf8");
const stateSrc = fs.readFileSync(STATE, "utf8");

describe("r66 Popup Guardian (P1 BOSS DIRECTIVE 2026-10-19)", () => {
  it("G1: ensurePopupGuardian exported + guardian state key in cdp-state seam", () => {
    expect(src).toContain("async function ensurePopupGuardian");
    const m = require(SESSION);
    expect(typeof m.ensurePopupGuardian).toBe("function");
    expect(stateSrc).toContain("_popupGuardian");
    const st = require(STATE);
    st.reset();
    expect(st.get("_popupGuardian")).toBeNull();
  });

  it("G2: browser-level session (json/version ws url) — NOT the page singleton", () => {
    // Target.* events only arrive on a browser-level session; the guardian must
    // never bind to the page-level client (cdpState.get("_client")).
    expect(src).toContain('"/json/version"');
    expect(src).toContain("webSocketDebuggerUrl");
    // scope: ensurePopupGuardian function body ONLY (disconnect legitimately
    // touches _client for teardown — it must not be part of this assertion)
    const fnStart = src.indexOf("async function ensurePopupGuardian");
    const fnEnd = src.indexOf("async function disconnect");
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = src.slice(fnStart, fnEnd);
    expect(body.indexOf('cdpState.set("_client"')).toBe(-1);
    expect(body.indexOf('cdpState.get("_client")')).toBe(-1);
  });

  it("G3: setDiscoverTargets armed (without it Chrome sends zero targetCreated)", () => {
    expect(src).toContain("Target.setDiscoverTargets({ discover: true })");
    expect(src).toContain("Target.targetCreated");
  });

  it("G4: baseline shield — pre-existing target ids snapshotted before subscribe", () => {
    expect(src).toContain("Target.getTargets");
    expect(src).toContain("baseline.has(ti.targetId)");
  });

  it("G5: active-tab shield — pinned automation tab never closed", () => {
    expect(src).toContain('ti.targetId === cdpState.get("_activeTargetId")');
    expect(src).toContain("active-tab-shielded");
  });

  it("G6: conservative classifier — only high-confidence garbage auto-closes", () => {
    for (const pat of ["doubleclick", "googlesyndication", "taboola", "popunder"]) {
      expect(src).toContain(pat);
    }
    // non-garbage -> report only (left open), garbage -> closeTarget
    expect(src).toContain("-> reported (left open)");
    expect(src).toContain("Target.closeTarget");
  });

  it("G7: classifier rejects false positives (anchored ad-path patterns)", () => {
    const reLine = src.match(
      /\/\(popunder\|popup\[_-\]\?ad\|banner\[_-\]\?ad\|interstitial\[_-\]\?ad\)\(\[\\\/\?#\]\|\$\)\//,
    );
    expect(reLine).not.toBeNull();
    const re = new RegExp("(popunder|popup[_-]?ad|banner[_-]?ad|interstitial[_-]?ad)([/?#]|$)", "i");
    expect(re.test("/advertise-with-us")).toBe(false); // legit marketing page
    expect(re.test("/banner-admin")).toBe(false); // admin path
    expect(re.test("/popup_ad/x")).toBe(true); // real garbage
  });

  it("G8: failure isolation — wiring non-blocking, listener never throws, teardown clears", () => {
    // wiring is non-blocking AND logs (W50 silent-catch ratchet compliant)
    expect(src).toMatch(/ensurePopupGuardian\(\)\.catch\(\(e\) =>/);
    expect(src).toContain("wiring failed (non-fatal)");
    expect(src.match(/catch \(e\) \{\s*\n\s*\/\/ guardian never throws/)).not.toBeNull();
    // disconnect() tears guardian down before client
    const d = src.slice(src.indexOf("async function disconnect"));
    expect(d.indexOf("guardian")).toBeGreaterThan(-1);
    expect(d.indexOf('cdpState.set("_popupGuardian", null)')).toBeGreaterThan(-1);
  });
});
