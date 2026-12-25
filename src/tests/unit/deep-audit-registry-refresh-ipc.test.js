// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/preload.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * `registry.refresh` — pull the newest registry into a RUNNING agent without a restart.
 *
 * Why: the weekly cache lives 7 days by design (staggered fetch across installs), so a merged registry update
 * (e.g. v5.9.18's GLM-5.4 vision flags) otherwise reaches a live agent only on its next restart or cache expiry.
 * This handler is the escape hatch HQ uses to apply a registry merge to the fleet in place.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);

function load() {
  const mod = require_(path.join(ROOT, "src/ipc/registry-proactive-handlers.js"));
  return mod.registerRegistryProactiveHandlers || mod;
}

function harness(registry) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: () => {} };
  load()(ipcMain, {
    _yoyRegistry: registry,
    loadConfig: () => ({}),
    saveConfig: () => {},
  });
  return handlers;
}

describe("registry.refresh IPC", () => {
  it("is registered and returns the version it landed on", async () => {
    const calls = [];
    const h = harness({
      getVisible: async () => [],
      refresh: async () => (calls.push(1), { version: "5.9.18", models: [1, 2, 3] }),
    });
    expect(h.has("registry.refresh")).toBe(true);
    const r = await h.get("registry.refresh")();
    expect(calls).toHaveLength(1);
    expect(r).toEqual({ success: true, version: "5.9.18", models: 3 });
  });

  it("reports a refresh failure as {success:false, error} instead of throwing", async () => {
    const h = harness({
      getVisible: async () => [],
      refresh: async () => {
        throw new Error("feed down");
      },
    });
    const r = await h.get("registry.refresh")();
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/feed down/);
  });

  it("the preload bridge exposes it next to getAllVisible", () => {
    const preload = require_("node:fs").readFileSync(path.join(ROOT, "src/preload.js"), "utf8");
    expect(preload).toContain('refresh: () => ipcRenderer.invoke("registry.refresh")');
  });
});

// [guard-drift re-anchor 2026-12-19] pinned source touched by the mcp toggle/enable fix;
// no byte/geometry assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-20] src/preload.js touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.
