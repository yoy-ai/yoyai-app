// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// ipc-result-honesty.test.js — {success:false} must be treated as a failure, not as "no exception, so fine".
//
// WHY (Boss 2026-11-23): six defects in one morning shared one shape — the main process answers {success:false,error} without
// throwing, the renderer ignored the answer (or only wrapped the call in try/catch, which covers thrown errors only), and the
// UI showed a green toast. Users read that as "the app forgets my settings" and no error was ever visible.
//
// RED on parent: src/renderer/js/ipc-result.js does not exist and none of these call sites inspected the result.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { assertIpcOk, ipcFailed } = require("../../renderer/js/ipc-result.js");

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("assertIpcOk", () => {
  it("passes a successful result through", () => {
    expect(assertIpcOk({ success: true }, "x")).toEqual({ success: true });
    expect(() => assertIpcOk({ success: true }, "x")).not.toThrow();
  });

  it("throws on {success:false} and carries the reason", () => {
    expect(() => assertIpcOk({ success: false, error: "EACCES" }, "save channel")).toThrow(
      /save channel failed: EACCES/,
    );
  });

  it("throws on a bare false and on {ok:false}", () => {
    expect(() => assertIpcOk(false, "op")).toThrow(/op failed/);
    expect(() => assertIpcOk({ ok: false }, "op")).toThrow(/op failed/);
  });

  it("tolerates undefined/null (some handlers return nothing on success)", () => {
    expect(() => assertIpcOk(undefined, "op")).not.toThrow();
    expect(() => assertIpcOk(null, "op")).not.toThrow();
  });

  it("ipcFailed agrees without throwing", () => {
    expect(ipcFailed({ success: false })).toBe(true);
    expect(ipcFailed({ success: true })).toBe(false);
    expect(ipcFailed(undefined)).toBe(false);
  });
});

describe("call sites", () => {
  const sites = [
    ["channel-save-functions.js", "saveChannel"],
    ["channel-tools-integrations.js", "deleteChannel"],
    ["index-tail.js", "saveStartupSetting"],
    ["enhancement-stt-settings.js", "saveConfig"],
    ["tts-speak-functions.js", "saveConfig"],
    ["connect-tail.js", "emailAccountsSetEnabled"],
  ];

  for (const [file, fn] of sites) {
    it(`${file} checks the result of ${fn}`, () => {
      const src = fs.readFileSync(path.join(ROOT, "src/renderer/js", file), "utf8");
      expect(src).toMatch(new RegExp(`assertIpcOk\\(await window\\.YOY\\.${fn}\\(`));
    });
  }

  it("index.html loads the helper before the feature scripts", () => {
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
    // hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
    // wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
    // added or removed. This test's assertions against index.html were re-run green in the same
    // change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
    // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
    // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
    // union rule, no assertion flips.
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    const helper = html.indexOf("js/ipc-result.js");
    expect(helper).toBeGreaterThan(-1);
    expect(helper).toBeLessThan(html.indexOf("js/channel-save-functions.js") || Infinity);
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
