"use strict";
/**
 * [W-UNIFY 2026-10-24] Real-browser lane — web_* verbs must drive the user's
 * actual Chrome (CDP, logins intact) when browserMode is user|auto or CDP is
 * already attached; isolated mode keeps the Playwright path untouched.
 */
const path = require("path");
const MOD = path.resolve(__dirname, "../../tools/web-browser-readonly.js");
const INPUT = path.resolve(__dirname, "../../tools/cdp-input.js");
const nav = require(MOD);
const cdpInput = require(INPUT);

// Hermeticity: the lane gate reads the USER's real runtime config
// (security.browserMode). On a machine where that is "user"/"auto", clearing
// YOY_BROWSER_MODE alone is NOT isolated mode — the config still forces the
// CDP lane and WU3 fails for an environmental reason, not a code defect.
// WU3 therefore stubs readConfig() so the isolated branch is exercised for real.
const CFG_PATH = require.resolve(path.resolve(__dirname, "../../runtime/runtime-config-reader.js"));
function withConfig(browserMode, fn) {
  const mod = require(CFG_PATH);
  const orig = mod.readConfig;
  mod.readConfig = () => ({ security: { browserMode } });
  try {
    return fn();
  } finally {
    mod.readConfig = orig;
  }
}

function withMode(mode, fn) {
  const prev = process.env.YOY_BROWSER_MODE;
  if (mode === null) delete process.env.YOY_BROWSER_MODE;
  else process.env.YOY_BROWSER_MODE = mode;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.YOY_BROWSER_MODE;
    else process.env.YOY_BROWSER_MODE = prev;
  }
}

test("WU1: browserMode=user → web_click takes the CDP trusted-input lane", async () => {
  const orig = cdpInput.trustedClick;
  let seen = null;
  cdpInput.trustedClick = async (sel, opts) => {
    seen = { sel, opts };
    return { ok: true, verify: { verified: true } };
  };
  try {
    const r = await withMode("user", () => nav.TOOLS.web_click({ selector: "#go" }));
    expect(r.ok).toBe(true);
    expect(r.lane).toBe("cdp");
    expect(r.message).toMatch(/trusted input/);
    expect(seen.sel).toBe("#go");
    expect(seen.opts.verify).toBe(true); // verification doctrine survives the lane
  } finally {
    cdpInput.trustedClick = orig;
  }
});

test("WU2: user mode + not-found → actionable error, no Playwright detour", async () => {
  const orig = cdpInput.trustedClick;
  cdpInput.trustedClick = async () => ({ ok: false, reason: "not-found" });
  try {
    const r = await withMode("auto", () => nav.TOOLS.web_click({ selector: "#ghost" }));
    expect(r.ok).toBe(false);
    expect(r.lane).toBe("cdp");
    expect(r.error).toMatch(/selector not found/);
    expect(r.error).toMatch(/fresh_nav/);
  } finally {
    cdpInput.trustedClick = orig;
  }
});

test("WU3: isolated mode → CDP lane is NOT consulted (Playwright path preserved)", async () => {
  const orig = cdpInput.trustedClick;
  let called = 0;
  cdpInput.trustedClick = async () => {
    called++;
    return { ok: true };
  };
  try {
    const r = await withConfig(undefined, () => withMode(null, () => nav.TOOLS.web_click({ selector: "#go" })));
    expect(called).toBe(0);
    expect(r.lane).toBeUndefined();
    // No page loaded / no Playwright → explicit error, never a silent success
    expect(r.ok).toBe(false);
  } finally {
    cdpInput.trustedClick = orig;
  }
});

test("WU4: user mode → web_type routes to trusted typing (CJK safe)", async () => {
  const origT = cdpInput.trustedType;
  let typed = null;
  cdpInput.trustedType = async (sel, text) => {
    typed = { sel, text };
    return { ok: true };
  };
  try {
    const r = await withMode("user", () => nav.TOOLS.web_type({ selector: "#q", text: "香港石紋" }));
    expect(r.ok).toBe(true);
    expect(r.lane).toBe("cdp");
    expect(typed.text).toBe("香港石紋");
  } finally {
    cdpInput.trustedType = origT;
  }
});
