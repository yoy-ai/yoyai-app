import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

// A6 :: harness-fleet-instance-name (launch-verify, 2026-12-10)
//
// DEFECT THIS PINS (measured live 11:31 on main 7ab46cb68):
//   every instance in the fleet shows the SAME window title "YOY AI" —
//   PID 70642 (yoy-hugo, displayName "YOY Hugo — HQ")   -> "YOY AI"
//   PID 70664 (yoy-grace, displayName "YOY Grace — HQ") -> "YOY AI"
//   PID 41360 (isolated A/B bed, displayName "YOY-mcp-stopall-bed …") -> "YOY AI"
//   so two live instances cannot be told apart in Mission Control / the Dock / Cmd-Tab.
//
// ROOT CAUSE (read from source):
//   src/renderer/index.html:14 is a hardcoded <title>YOY AI</title>;
//   src/main.js has NO `title:` and NO `.setTitle(` left (the April #315
//   `HQ_CONFIG?.displayName` line is gone from createWindow);
//   the only renderer title writer is brand-runtime.js substituteAll(), which
//   returns early for region !== "china".
//   The instance name DOES reach the renderer — ipc "get-build-config" returns
//   { appName: HQ_CONFIG?.displayName || "YOY AI" } — nothing applies it to the title.
//
// App-level per TESTING-DOCTRINE-2026-11-23: asserts DOM VALUES (document.title),
// never model prose. Bridge is FROZEN like the real contextBridge object (W1123 lesson).
const REPO = resolve(__dirname, "..", "..", "..");
const BRAND_SRC = readFileSync(resolve(REPO, "src/renderer/js/brand-runtime.js"), "utf8");

function bootRenderer(buildConfig, brand) {
  const dom = new JSDOM(
    `<!doctype html><html><head><title>YOY AI</title></head><body>
       <span class="logo-wordmark-yoy">YOY</span>
       <span class="logo-wordmark-sub">AI AGENT</span>
       <div class="header-right"><span id="model-chip">glm-5.3</span></div>
     </body></html>`,
    { runScripts: "outside-only", url: "https://yoy.local/" },
  );
  const bridge = {
    getBrand: async () => ({
      success: true,
      brand: brand || { region: "global", name: "YOY", productEn: "AI Agent" },
    }),
    getBuildConfig: async () => ({ ...buildConfig }),
  };
  Object.freeze(bridge);
  dom.window.YOY = bridge;
  dom.window.eval(BRAND_SRC);
  return dom;
}

const flush = () => new Promise((r) => setTimeout(r, 25));

describe("A6 fleet instance name -> window title", () => {
  it("T1: a named HQ instance shows its displayName as the window title", async () => {
    const dom = bootRenderer({ appName: "YOY Hugo — HQ", isHQ: true });
    await flush();
    expect(dom.window.document.title).toBe("YOY Hugo — HQ");
  });

  it("T2: a second named HQ instance is told apart from the first (fleet of one title)", async () => {
    const hugo = bootRenderer({ appName: "YOY Hugo — HQ", isHQ: true });
    const grace = bootRenderer({ appName: "YOY Grace — HQ", isHQ: true });
    await flush();
    expect(hugo.window.document.title).not.toBe(grace.window.document.title);
    expect(hugo.window.document.title).toBe("YOY Hugo — HQ");
    expect(grace.window.document.title).toBe("YOY Grace — HQ");
  });

  it('T3: a UAT fleet instance shows the name uat-fleet.sh writes (displayName "YOY UAT n")', async () => {
    const dom = bootRenderer({ appName: "YOY UAT 0", isHQ: false });
    await flush();
    expect(dom.window.document.title).toBe("YOY UAT 0");
  });

  it('T4: the standard product (no build config -> appName fallback "YOY AI") is unchanged', async () => {
    const dom = bootRenderer({ appName: "YOY AI", isHQ: false });
    await flush();
    expect(dom.window.document.title).toBe("YOY AI");
  });

  it("T5: no bridge at all (plain browser preview) leaves the html title untouched", () => {
    const dom = new JSDOM("<!doctype html><html><head><title>YOY AI</title></head><body></body></html>", {
      runScripts: "outside-only",
      url: "https://yoy.local/",
    });
    expect(() => dom.window.eval(BRAND_SRC)).not.toThrow();
    expect(dom.window.document.title).toBe("YOY AI");
  });

  it("T6: China region still gets the China brand title, not the instance name", async () => {
    const dom = bootRenderer(
      { appName: "YOY UAT 0", isHQ: false },
      { region: "china", name: "您的AI", productEn: "AI Agent" },
    );
    await flush();
    expect(dom.window.document.title).toBe("您的AI - AI Agent");
  });
});
