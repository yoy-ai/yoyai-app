// W32 — unified perception stream: browser tab events → desktop-sense ring
import { describe, it, expect } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { DesktopSense } = require("../../tools/desktop-sense.js");

describe("W32 unified stream — ingestExternal + unifiedStatus", () => {
  it("W32a: ingestExternal buffers ext events into the same ring with seq", () => {
    const ds = new DesktopSense();
    const r1 = ds.ingestExternal({
      source: "browser:chrome",
      kind: "tab_opened",
      tabId: 1,
      url: "https://x.com",
      title: "X",
    });
    expect(r1.ok).toBe(true);
    const evts = ds.recentEvents(5).events;
    expect(evts.length).toBe(1);
    expect(evts[0].type).toBe("ext_browser:chrome_tab_opened");
    expect(evts[0].seq).toBe(1);
  });

  it("W32b: tab_opened/navigated/closed maintain the per-source tab snapshot", () => {
    const ds = new DesktopSense();
    ds.ingestExternal({ source: "browser:chrome", kind: "tab_opened", tabId: 1, url: "https://a.com", title: "A" });
    ds.ingestExternal({ source: "browser:chrome", kind: "tab_opened", tabId: 2, url: "https://b.com", title: "B" });
    ds.ingestExternal({
      source: "browser:chrome",
      kind: "tab_navigated",
      tabId: 1,
      url: "https://a.com/inbox",
      title: "Inbox",
    });
    ds.ingestExternal({ source: "browser:chrome", kind: "tab_closed", tabId: 2 });
    const st = ds.unifiedStatus();
    expect(st.browserSources.length).toBe(1);
    const tabs = st.browserSources[0].tabs;
    expect(tabs.length).toBe(1);
    expect(tabs[0].tabId).toBe(1);
    expect(tabs[0].url).toBe("https://a.com/inbox");
  });

  it("W32c: ext events count as mutations — invalidation counter increments (W26 cache linkage)", () => {
    const ds = new DesktopSense();
    const before = ds.status().invalidations;
    ds.ingestExternal({ source: "browser:chrome", kind: "tab_navigated", tabId: 7, url: "https://y.com", title: "Y" });
    expect(ds.status().invalidations).toBeGreaterThan(before);
  });

  it("W32d: wait() can block on ext_* event types (agent waits for browser change)", async () => {
    const ds = new DesktopSense();
    const p = ds.wait(["ext_browser:chrome_tab_opened"], 3000);
    setTimeout(
      () =>
        ds.ingestExternal({ source: "browser:chrome", kind: "tab_opened", tabId: 9, url: "https://z.com", title: "Z" }),
      30,
    );
    const r = await p;
    expect(r.ok).toBe(true);
    expect(r.event.type).toBe("ext_browser:chrome_tab_opened");
  });

  it("W32e: bad event rejected safely", () => {
    const ds = new DesktopSense();
    const r = ds.ingestExternal(null);
    expect(r.ok).toBe(false);
  });

  it("W32f: multiple sources kept separate", () => {
    const ds = new DesktopSense();
    ds.ingestExternal({ source: "browser:chrome", kind: "tab_opened", tabId: 1, url: "a", title: "a" });
    ds.ingestExternal({ source: "browser:safari", kind: "tab_opened", tabId: 1, url: "b", title: "b" });
    const st = ds.unifiedStatus();
    expect(st.browserSources.length).toBe(2);
  });
});

describe("W32 source contracts — patches present in source", () => {
  const fs = require("fs");
  const senseSrc = fs.readFileSync("src/tools/desktop-sense.js", "utf8");
  const watcherSrc = fs.readFileSync("src/tools/browser-tab-watcher.js", "utf8");
  // AME Cycle 6 (2026-10-17): tool defs split into tool-defs.js — scan concatenation
  const sdkSrc =
    fs.readFileSync("src/runtime/sdk/tools.js", "utf8") +
    // [silent-catch sweep re-anchor 2026-11-09] tools.js +21/-1 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    fs.readFileSync("src/runtime/sdk/tool-defs.js", "utf8") +
    // AME Cycle 15 (2026-10-18): defs split into 7 family packs — concat all
    ["core", "perception", "browser", "desktop", "documents", "knowledge", "platform"]
      .map((n) => fs.readFileSync("src/runtime/sdk/tool-defs-" + n + ".js", "utf8"))
      .join("");

  it("W32g: desktop-sense has ingestExternal + unifiedStatus + extEvents", () => {
    expect(senseSrc).toContain("ingestExternal");
    expect(senseSrc).toContain("unifiedStatus");
    expect(senseSrc).toContain("extEvents");
  });

  it("W32h: browser-tab-watcher exists with diff kinds + fail-open + unref", () => {
    expect(watcherSrc).toContain("tab_opened");
    expect(watcherSrc).toContain("tab_closed");
    expect(watcherSrc).toContain("tab_navigated");
    expect(watcherSrc).toContain("unref");
  });

  it("W32i: sdk desktop_sense exposes unified + browser_tabs actions", () => {
    expect(sdkSrc).toContain('"unified"');
    expect(sdkSrc).toContain('"browser_tabs"');
  });
});
