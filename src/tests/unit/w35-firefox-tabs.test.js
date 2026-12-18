import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const ffSrc = require("node:fs").readFileSync(
  require("node:path").resolve(__dirname, "../../tools/firefox-remote.js"),
  "utf8",
);
const watcherSrc = require("node:fs").readFileSync(
  require("node:path").resolve(__dirname, "../../tools/browser-tab-watcher.js"),
  "utf8",
);
const cascadeSrc = require("node:fs").readFileSync(
  require("node:path").resolve(__dirname, "../../tools/browser-cascade.js"),
  "utf8",
);
const toolsSrc =
  require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../../runtime/sdk/tool-defs.js"), "utf8") +
  // AME Cycle 15 (2026-10-18): defs split into 7 family packs — concat all
  ["core", "perception", "browser", "desktop", "documents", "knowledge", "platform"]
    .map((n) =>
      require("node:fs").readFileSync(
        require("node:path").resolve(__dirname, "../../runtime/sdk/tool-defs-" + n + ".js"),
        "utf8",
      ),
    )
    .join("");

// Assertions are quote-agnostic on purpose: the implementation is formatted with
// double quotes (prettier) and pinning tests to one quote style produced false
// regressions on every reformat.

describe("W35 Firefox tab management (firefox-remote)", () => {
  it("A1: exports the full tab-management surface", () => {
    expect(ffSrc).toContain("module.exports = { detect, listTabs, activateTab, navigateTab, findSameOriginTab");
  });
  it("A2: port disambiguation — ONLY /json/version Browser matching /firefox/i is accepted", () => {
    expect(ffSrc).toContain("/firefox/i.test(browser)");
    // 9223 tried FIRST so a Chrome CDP on 9222 can never be misread as primary
    expect(ffSrc).toContain("CANDIDATE_PORTS = [9223, 9222]");
  });
  it("A3: fail-open — never launches Firefox, never throws", () => {
    expect(ffSrc).toMatch(/["']use strict["']/);
    expect(ffSrc).not.toContain("open -a");
    expect(ffSrc).not.toContain("spawn");
    expect(ffSrc).not.toContain("execFile");
    expect(ffSrc).toContain("firefox-remote-not-running");
  });
  it("A4: same-origin reuse policy (W1 parity) exists", () => {
    expect(ffSrc).toContain("findSameOriginTab");
    expect(ffSrc).toContain("new URL(url).origin");
  });
  it("A5: WS actions fail open with actionable hints (never hang, never throw)", () => {
    expect(ffSrc).toContain("ws-timeout");
    expect(ffSrc).toContain("--start-debugging-server");
  });
});

describe("W35 Firefox unified sense (watcher)", () => {
  it("B1: FirefoxTabWatcher subclass reuses the SAME diff engine", () => {
    expect(watcherSrc).toContain("class FirefoxTabWatcher extends BrowserTabWatcher");
    expect(watcherSrc).toContain("FIREFOX-SENSE");
    const body = watcherSrc.slice(watcherSrc.indexOf("class FirefoxTabWatcher"));
    expect(body).not.toContain("_tick()");
    expect(body).toMatch(/super\(\{\s*\.\.\.opts,\s*browser:\s*["']firefox["']\s*\}\)/);
  });
  it("B2: firefoxWatcher singleton exported", () => {
    expect(watcherSrc).toContain("const firefoxWatcher = new FirefoxTabWatcher()");
    expect(watcherSrc).toMatch(/module\.exports[\s\S]*firefoxWatcher/);
  });
});

describe("W35 cascade integration", () => {
  it("C1: navigate probes Firefox same-origin reuse FIRST, falls through to Safari", () => {
    expect(cascadeSrc).toContain("FIREFOX-TAB-REUSE");
    expect(cascadeSrc).toContain("fall through to Safari reuse");
    expect(cascadeSrc).toMatch(/require\(["']\.\/firefox-remote["']\)/);
  });
  it("C2: listTabs merges Firefox tabs with ff:-prefixed ids", () => {
    expect(cascadeSrc).toMatch(/["']ff:["']\s*\+\s*t\.id/);
    expect(cascadeSrc).toMatch(/method:\s*["']jxa\+firefox-remote["']/);
    // both browsers absent → clean failure, never throw
    expect(cascadeSrc).toContain("no Safari (JXA) and no Firefox (remote agent) available");
  });
  it("C3: setActiveTab routes ff:-prefixed ids to the Firefox Remote Agent", () => {
    expect(cascadeSrc).toMatch(/raw\.startsWith\(["']ff:["']\)/);
    expect(cascadeSrc).toContain("ff.activateTab(raw.slice(3))");
  });
  it("C4: SDK unified action starts ALL THREE watchers (chrome + safari + firefox)", () => {
    const m = toolsSrc.match(/W32: unified perception[\s\S]{0,1100}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("firefoxWatcher");
    expect(m[0]).toContain("if (!firefoxWatcher.isRunning()) firefoxWatcher.start()");
  });
});
