"use strict";
/**
 * [W-BRIDGE 2026-10-24] YOY Bridge extension — static contract guards.
 * The extension ships inside extraResources, so a broken manifest or a content
 * script that stopped being injected into ALL frames would fail silently for
 * every user. These asserts are cheap and catch exactly that.
 */
const fs = require("fs");
const path = require("path");

const DIR = path.resolve(__dirname, "../../../resources/extensions/yoy-bridge");
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
const bg = fs.readFileSync(path.join(DIR, "background.js"), "utf8");
const cs = fs.readFileSync(path.join(DIR, "content.js"), "utf8");

test("BR1: MV3 + all_frames:true on <all_urls> (the whole point: cross-origin iframes)", () => {
  expect(manifest.manifest_version).toBe(3);
  const script = (manifest.content_scripts || [])[0];
  expect(script).toBeTruthy();
  expect(script.all_frames).toBe(true);
  expect(script.matches).toContain("<all_urls>");
  expect(script.js).toContain("content.js");
  expect(manifest.host_permissions).toContain("<all_urls>");
});

test("BR2: service worker is module-typed and owns the transport", () => {
  expect(manifest.background.service_worker).toBe("background.js");
  expect(manifest.background.type).toBe("module");
  expect(manifest.permissions).toContain("webNavigation"); // getAllFrames needs it
});

test("BR3: loopback-only sidecar + token gate (no WAN exposure)", () => {
  expect(bg).toMatch(/ws:\/\/127\.0\.0\.1:\d+\/bridge/);
  expect(bg).not.toMatch(/ws:\/\/(?!127\.0\.0\.1)/);
  expect(bg).toMatch(/bridgeToken/);
  expect(bg).toMatch(/no bridgeToken stored/); // fail-closed, not fail-open
});

test("BR4: content script answers the 4 verbs and pierces open shadow roots", () => {
  for (const a of ["ping", "query", "click", "type"]) {
    expect(cs).toContain(`case "${a}"`);
  }
  expect(cs).toMatch(/shadowRoot/);
  expect(cs).toMatch(/nativeSet/); // React value setter rescue
  expect(cs).toMatch(/PointerEvent/); // full pointer sequence, not bare .click()
  expect(cs).toContain("unknown-action"); // never silently swallow
});

test("BR5: no remote code / no eval / no debugger permission", () => {
  expect(bg).not.toMatch(/\beval\s*\(/);
  expect(cs).not.toMatch(/\beval\s*\(/);
  expect(manifest.permissions).not.toContain("debugger");
  expect(manifest.permissions).not.toContain("<all_urls>"); // host_permissions only
});
