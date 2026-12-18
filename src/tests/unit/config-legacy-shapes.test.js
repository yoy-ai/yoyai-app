// config-legacy-shapes.test.js — the crash that killed chat fleet-wide must be provable here.
//
// WHY (Charles, 2026-11-23 00:05, ported from window-sandbox 46555f495): three agents answered EVERY chat turn with
// "allKeys.map is not a function" because their config had `apiKeys: {}` on disk (GraceRoy 7168 B -> 1316 B, 5 keys lost).
// Two defects produced that: the save guard let an empty object overwrite a non-empty section, and loadConfig handed
// map-shaped collections straight to consumers that iterate arrays. The guard has its own test file; this one pins the
// boundary normalisation, which is the half that turns a fatal crash into an empty list.
//
// On parent (before the port) the first case throws `allKeys.map is not a function` — that is the point.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const configStoreFactory = require("../../config-store.js");

function withConfig(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-cfgshapes-"));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify(contents), "utf8");
  const ctx = {
    fs,
    CONFIG_FILE: file,
    DATA_DIR: dir,
    saveFile: (p, data) => fs.writeFileSync(p, data, "utf8"),
    fsSync: fs,
  };
  const store = configStoreFactory(ctx);
  return { store, dir, file };
}

describe("config boundary — legacy collection shapes", () => {
  it("map-shaped apiKeys becomes an array the router can .map()", () => {
    const { store } = withConfig({
      apiKeys: { openai: { key: "sk-x", name: "primary" } },
    });
    const cfg = store.loadConfig();
    expect(Array.isArray(cfg.apiKeys)).toBe(true);
    expect(cfg.apiKeys).toHaveLength(1);
    expect(cfg.apiKeys[0].provider).toBe("openai");
    expect(cfg.apiKeys[0].key).toBe("sk-x");
    // the exact expression that used to throw on every turn
    expect(() => cfg.apiKeys.map((k) => k.key)).not.toThrow();
  });

  it("empty-object apiKeys does not crash consumers", () => {
    const { store } = withConfig({ apiKeys: {} });
    const cfg = store.loadConfig();
    expect(Array.isArray(cfg.apiKeys)).toBe(true);
    expect(cfg.apiKeys).toHaveLength(0);
    expect(() => cfg.apiKeys.filter((k) => k && k.key)).not.toThrow();
  });

  it("map-shaped trustedSources becomes an array and chat trust is migrated, not dropped", () => {
    const { store } = withConfig({
      trustedSources: { owners: ["12345"], ownerChatId: "12345" },
    });
    const cfg = store.loadConfig();
    expect(Array.isArray(cfg.trustedSources)).toBe(true);
    expect(cfg.trustedSources).toHaveLength(0);
    // trust data must survive the normalisation
    expect(cfg.chatTrust).toBeTruthy();
    expect(cfg.chatTrust.owners).toEqual(["12345"]);
  });

  it("a healthy array config is left alone", () => {
    const { store } = withConfig({
      apiKeys: [{ provider: "openai", key: "sk-ok" }],
      trustedSources: [],
    });
    const cfg = store.loadConfig();
    expect(cfg.apiKeys).toHaveLength(1);
    expect(cfg.apiKeys[0].key).toBe("sk-ok");
  });
});
