/**
 * Browser automation — window-reuse regression tests
 *
 * Bug being locked down: browser automation opened a NEW browser window on
 * every call (the AI calls web_agent_start before each step; the CDP layer
 * launched Chrome from its availability probe). Users ended up with dozens of
 * windows — a very bad UX.
 *
 * These tests assert:
 *   1. Repeated web_agent_start calls REUSE one window (exactly one launch).
 *   2. cdp-browser.isAvailable() never launches a browser.
 */
const { describe, it, expect } = global;
const fs = require("fs");
const path = require("path");
const Module = require("module");

const WEB_PATH = path.join(__dirname, "..", "..", "tools", "web-browser.js");
const CDP_PATH = path.join(__dirname, "..", "..", "tools", "cdp-browser.js");

function installFakePlaywright() {
  const counts = { launch: 0, close: 0 };
  function fakePage(u) {
    return {
      _url: u || "about:blank",
      isClosed: () => false,
      url() {
        return this._url;
      },
      async goto(x) {
        this._url = x;
      },
      async close() {},
      async screenshot() {
        return Buffer.from("");
      },
    };
  }
  function fakeBrowser() {
    const page = fakePage();
    const ctx = { pages: () => [page], newPage: async () => fakePage() };
    return {
      isConnected: () => true,
      contexts: () => [ctx],
      newContext: async () => ({ pages: () => [page], newPage: async () => fakePage() }),
      newPage: async () => fakePage(),
      close: async () => {
        counts.close++;
      },
    };
  }
  const fakePw = {
    chromium: {
      launch: async () => {
        counts.launch++;
        return fakeBrowser();
      },
      connectOverCDP: async () => {
        throw new Error("no CDP in test");
      },
    },
  };
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === "playwright") return fakePw;
    return origLoad.apply(this, arguments);
  };
  return { counts, restore: () => (Module._load = origLoad) };
}

describe("browser automation — one window only", () => {
  it("12 web_agent_start calls launch exactly ONE browser (11 reuses)", async () => {
    const fake = installFakePlaywright();
    try {
      delete globalThis.__YOY_WEB_AGENT__;
      delete require.cache[require.resolve(WEB_PATH)];
      const { runTool } = require(WEB_PATH);

      const first = await runTool("web_agent_start", { tier: "isolated", url: "https://a.test" });
      expect(first.ok).toBe(true);
      expect(first.reused).not.toBe(true);

      for (let i = 0; i < 11; i++) {
        const r = await runTool("web_agent_start", {
          tier: "isolated",
          url: `https://b.test/${i}`,
        });
        expect(r.ok).toBe(true);
        expect(r.reused).toBe(true); // reused, never relaunched
      }

      expect(fake.counts.launch).toBe(1); // the whole point
      expect(fake.counts.close).toBe(0); // never torn down and reopened
    } finally {
      fake.restore();
    }
  });

  it("web_agent_start contains a reuse-first guard (source guard)", () => {
    // [AME C80] agent zone lives in web-browser-agent.js — facade + part both read
    // [AME C82] phase-2 split — web_agent_start now lives in web-browser-agent-tools.js
    const src =
      fs.readFileSync(WEB_PATH, "utf8") +
      fs.readFileSync(path.join(__dirname, "..", "..", "tools", "web-browser-agent.js"), "utf8") +
      fs.readFileSync(path.join(__dirname, "..", "..", "tools", "web-browser-agent-tools.js"), "utf8");
    expect(src).toContain("_canReuse");
    expect(src).toContain("Reusing the EXISTING browser window");
    // The old unconditional close-then-relaunch block must be gone.
    expect(src).not.toContain("// Close any existing session cleanly");
  });
});

describe("cdp-browser availability probe", () => {
  it("isAvailable() does NOT launch a browser (source guard)", () => {
    const src = fs.readFileSync(CDP_PATH, "utf8");
    const start = src.indexOf("async function isAvailable()");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, start + 900);
    expect(body).not.toContain("launchChromeWithDebug(");
  });

  it("launches are single-flight and have a failure cooldown (source guard)", () => {
    // [AME C50] launch family extracted to cdp-launch.js — single-flight guard reads the part
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "tools", "cdp-launch.js"), "utf8");
    expect(src).toContain("async function ensureChromeWithDebug()");
    expect(src).toContain("_launchPromise");
    expect(src).toContain("LAUNCH_FAIL_COOLDOWN_MS");
  });
});
