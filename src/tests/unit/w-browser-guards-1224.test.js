"use strict";
/**
 * w-browser-guards-1224 — [2026-12-24 LANE-WORKFLOW, Boss directive]
 *
 * A. shell-browser-guard — shell_exec may not launch/drive a browser (that path
 *    bypasses TabGovernor / session reuse and stacks duplicate windows+tabs).
 *    Evidence: 32 ad-hoc ssl*.applescript/swift files drove Safari directly.
 * B. browser-progress-guard — the page-state loop breaker (the repeat-guard only
 *    catches identical tool+args failures; screenshot→click→screenshot never
 *    fingerprints the same).
 */
const { checkShellBrowserLaunch } = require("../../runtime/shell-browser-guard");
const { checkShellBrowserLaunch: check2 } = require("../../runtime/shell-browser-guard");
const bp = require("../../runtime/loop-engine/browser-progress-guard");

describe("A. shell-browser-guard blocks browser launches, allows everything else", () => {
  afterEach(() => {
    delete process.env.YOY_ALLOW_SHELL_BROWSER;
  });

  test.each([
    "open -a Safari",
    'open -a "Safari" https://example.com',
    'open -a "Google Chrome" https://example.com',
    "open -a Firefox",
    "open -b com.apple.Safari https://example.com",
    "open https://example.com/x",
    'cd /tmp && open "https://example.com/x"',
    'osascript -e \'tell application "Safari" to set URL of front document to "https://example.com"\'',
    "osascript -e 'open location \"https://example.com\"'",
  ])("blocks: %s", (cmd) => {
    const r = checkShellBrowserLaunch(cmd);
    expect(r).toBeTruthy();
    expect(r.blocked).toBe(true);
    expect(r.error).toMatch(/automate_browser/);
    expect(r.error).toMatch(/control_user_browser/);
  });

  test.each([
    "ls -la",
    "open .",
    "open -a TextEdit",
    "open -R /tmp/file.txt",
    "open -a Terminal /tmp/run.sh",
    'echo "open -a Safari" | wc -c',
    'grep -rn "open -a Safari" src/',
    'node -e "console.log(1)"',
  ])("allows: %s", (cmd) => {
    expect(checkShellBrowserLaunch(cmd)).toBeNull();
  });

  test("kill switch YOY_ALLOW_SHELL_BROWSER=1 allows", () => {
    process.env.YOY_ALLOW_SHELL_BROWSER = "1";
    expect(check2("open -a Safari")).toBeNull();
  });

  test("wired into the shell_exec handler before the command runs", () => {
    const fs = require("fs");
    const path = require("path");
    const src = fs.readFileSync(
      path.join(__dirname, "..", "..", "..", "src/tool-handlers/executor-desktop-core-family.js"),
      "utf8",
    );
    expect(src).toMatch(/checkShellBrowserLaunch\(_cmd\)/);
  });
});

describe("B. browser-progress-guard — identical page state trips a loop breaker", () => {
  beforeEach(() => bp.reset());
  afterEach(() => bp.reset());

  const page = (extra = {}) => ({ success: true, ok: true, url: "https://example.com/form", title: "Form", ...extra });

  test("signatureOf: same page content → same signature; different content → different", () => {
    expect(bp.signatureOf(page({ text: "hello" }))).toBe(bp.signatureOf(page({ text: "hello" })));
    expect(bp.signatureOf(page({ text: "hello" }))).not.toBe(bp.signatureOf(page({ text: "hello2" })));
    expect(bp.signatureOf({ success: true })).toBeNull();
  });

  test("streak: whisper at 2, block at ≥3; same-state reads get decorated", () => {
    let r = bp.noteResult("web_get_text", {}, page({ text: "same page" }));
    expect(r.message).toBeUndefined();
    expect(r.output).toBeUndefined(); // streak 1 — untouched
    r = bp.noteResult("web_get_text", {}, page({ text: "same page" }));
    expect(typeof r.output).toBe("string");
    expect(r.output).toMatch(/no-progress/);
    bp.noteResult("web_screenshot", {}, page({ text: "same page" }));
    const blocked = bp.preCheck("web_get_text", {});
    expect(blocked).toBeTruthy();
    expect(blocked.blockedBy).toBe("browser-no-progress");
    expect(blocked.output).toMatch(/Change strategy/);
  });

  test("different state resets the streak; non-observe tools are ignored", () => {
    bp.noteResult("web_get_text", {}, page({ text: "a" }));
    bp.noteResult("web_get_text", {}, page({ text: "a" }));
    expect(bp.preCheck("web_get_text", {})).toBeNull(); // only 2
    bp.noteResult("web_get_text", {}, page({ text: "b" }));
    expect(bp.preCheck("web_get_text", {})).toBeNull();
    expect(bp.noteResult("web_click", {}, page({ text: "b" }))).toBeTruthy();
    expect(bp.preCheck("web_click", {})).toBeNull(); // actions never blocked
  });

  test("page text is never mutated — only output/message carries the note", () => {
    bp.noteResult("web_get_text", {}, page({ text: "page body" }));
    const r = bp.noteResult("web_get_text", {}, page({ text: "page body" }));
    expect(r.text).toBe("page body");
    expect(r.output).toMatch(/no-progress/);
  });

  test("wired pre + post in the execute family", () => {
    const fs = require("fs");
    const path = require("path");
    const src = fs.readFileSync(
      path.join(__dirname, "..", "..", "..", "src/tool-handlers/executor-execute-family.js"),
      "utf8",
    );
    expect(src).toMatch(/browser-progress-guard"\)\.preCheck\(toolName, args\)/);
    expect(src).toMatch(/browser-progress-guard"\)\.noteResult\(toolName, args, result\)/);
  });
});
