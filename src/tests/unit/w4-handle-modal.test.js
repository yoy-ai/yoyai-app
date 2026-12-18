import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.resolve(__dirname, "../../tools/cdp-browser.js");
const HARN = path.resolve(__dirname, "../../app-control/harness-generator.js");
// [AME C262] orphaned harness-maps.js deleted (38,875B, zero src consumers);
// [AME C319] APP_CAPABILITY_MAP extracted to app-capability-map.js (pure data module).
// All maps assertions verified against the map module before rewire.
const MAPS = path.resolve(__dirname, "../../app-control/app-capability-map.js");
const src =
  fs.readFileSync(SRC, "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-nav.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-registry.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-interact.js"), "utf8"); // [AME C52] head+nav concat
const harn = fs.readFileSync(HARN, "utf8");
const maps = fs.readFileSync(MAPS, "utf8");

describe("W4 handle_modal — first-class modal handler", () => {
  it("W4a: handleModal function exists and is exported from cdp-browser", () => {
    expect(src.includes("async function handleModal(")).toBe(true);
    const m = src.match(/module\.exports = \{[\s\S]*?\};/);
    expect(m).toBeTruthy();
    expect(m[0]).toMatch(/\bhandleModal\b/);
  });

  it("W4b: modal selector mirrors W1 detection exactly (keep in sync)", () => {
    const families = [/\[role=.dialog.\]\[aria-modal=.true.\]/, /dialog\[open\]/, /\.modal\.show/];
    for (const f of families) {
      const hits = src.match(new RegExp(f.source, "g"));
      expect(hits).not.toBeNull();
      expect(hits.length).toBeGreaterThanOrEqual(4); // W1 click + W1 type + W4 detect + W4 click
    }
  });

  it("W4c: handleModal read path reports modal text + action buttons", () => {
    expect(src).toMatch(/modalText/);
    expect(src).toMatch(/modalActions/);
    expect(src).toMatch(/!action \|\| action === .read./);
  });

  it("W4d: handleModal click path requires match param with clear error", () => {
    expect(src).toMatch(/action="click" requires match/);
    expect(src).toMatch(/no-match/);
    expect(src).toMatch(/modal-gone/);
  });

  it("W4e: click path verifies modal is gone after dismissal", () => {
    expect(src).toMatch(/after\.present/);
    expect(src).toMatch(/Modal dismissed successfully/);
    // [W18 update] message evolved to chain-aware wording; the INVARIANT is:
    // when modal still present after click, the envelope must tell the agent
    // to re-inspect rather than blind-retry.
    expect(src).toMatch(/modal is STILL present|Clicked but modal still present/);
    expect(src).toMatch(/nextModalActions/);
  });

  it("W4f: harness exposes handle_modal action for Chrome with description", () => {
    expect(maps).toMatch(/handle_modal:\s*\(\{\s*action\s*=\s*"read"/);
    const meta = maps.match(/handle_modal:\s*\{\s*description:/);
    expect(meta).toBeTruthy();
    expect(maps).toMatch(/never blind-retry clicks/);
  });

  it("W4g: harness handle_modal meta declares both params", () => {
    const i = maps.indexOf("handle_modal: {");
    expect(i).toBeGreaterThan(-1);
    const seg = maps.slice(i, i + 900);
    expect(seg).toMatch(/name:\s*"action"/);
    expect(seg).toMatch(/name:\s*"match"/);
  });

  it("W4h: no-modal case returns ok with proceed message (not an error)", () => {
    expect(src).toMatch(/No visible modal detected — page is clear/);
  });

  it("W4i: Chrome app description mentions handle_modal", () => {
    expect(maps).toMatch(/handle_modal \(dismiss blocking popups\)/);
  });
});
