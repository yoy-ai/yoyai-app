"use strict";
/**
 * Regression test (P4-1, 2026-11-05).
 *
 * Root cause fixed here: the automate_browser meta-tool opened an ISOLATED
 * (login-less) browser, and agents used it for AUTHENTICATED tasks (WordPress
 * admin, Cloudflare, Google Search Console, Shopify...). The isolated browser
 * had no user session → login wall → agent opened more windows/tabs to
 * "fix" it. Boss pain: "開完一個 tab 又開一個 browser".
 *
 * Fix: the description now carries an explicit LANE RULE telling the agent to
 * use web_navigate (CDP lane = user's real Chrome + same-origin tab reuse) or
 * control_user_browser for authenticated work, instead of this isolated lane.
 * This test pins that contract so it cannot silently regress.
 */
const { automateBrowser } = require("../../runtime/sdk/tools/tool-tables-tier");

describe("automate_browser LANE RULE (P4-1)", () => {
  test("description carries the LANE RULE", () => {
    expect(automateBrowser.description).toMatch(/LANE RULE/);
  });

  test("description warns against the isolated lane for logged-in sessions", () => {
    const d = automateBrowser.description;
    expect(d).toMatch(/logged-in session/i);
    expect(d).toMatch(/DO NOT activate this meta-tool/i);
  });

  test("description points authenticated tasks to the CDP lane + control_user_browser", () => {
    const d = automateBrowser.description;
    expect(d).toMatch(/web_navigate/);
    expect(d).toMatch(/control_user_browser/);
    expect(d).toMatch(/same-origin tab reuse/i);
  });
});
