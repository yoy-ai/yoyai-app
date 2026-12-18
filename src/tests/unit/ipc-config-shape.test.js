// ipc-config-shape.test.js — the shapes that used to crash the Test-all button and the clipboard.
//
// WHY (Charles, 2026-11-23 00:35, ported from window-sandbox 4180a65ee): eight IPC channels failed on all three instances
// and reduced to two of these shapes:
//   - `config.apiKeys` as an object map reached APIHealthMonitor, which iterated it as an array -> "keys is not iterable"
//     from the Test-all button, which looked like a provider outage.
//   - clipboard reads returned a Promise inside the IPC payload -> "An object could not be cloned."
//
// The config-boundary half of this fix already landed on Mac with #4390 (_normalizeCollectionShapes). This file pins the
// consumer half: a monitor must survive a legacy map even when something hands it one directly.

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Pick the constructor defensively: under vitest's CJS interop `require()` may hand back a namespace object whose
// `default` wraps the module, so "first truthy" is not good enough — it has to be a function.
function loadMonitorClass() {
  const mod = require("../../runtime/sdk/api-health-monitor.js");
  const candidates = [
    mod,
    mod && mod.APIHealthMonitor,
    mod && mod.default,
    mod && mod.default && mod.default.APIHealthMonitor,
  ];
  const found = candidates.find((c) => typeof c === "function" && (c.name === "APIHealthMonitor" || c.prototype));
  if (!found) throw new Error(`APIHealthMonitor not found in module exports: ${Object.keys(mod || {}).join(",")}`);
  return found;
}
const MonitorClass = loadMonitorClass();

describe("api-health monitor — legacy key shapes", () => {
  it("normalises an object map into an array of key entries", () => {
    const m = new MonitorClass({ apiKeys: [] });
    const list = m._keyList({ openai: { key: "sk-a" }, anthropic: "sk-b" });
    expect(Array.isArray(list)).toBe(true);
    expect(list).toHaveLength(2);
    expect(list.find((k) => k.provider === "openai").key).toBe("sk-a");
    // a plain string value becomes {provider, key}
    expect(list.find((k) => k.provider === "anthropic").key).toBe("sk-b");
  });

  it("passes an array through, dropping non-objects", () => {
    const m = new MonitorClass({ apiKeys: [] });
    const list = m._keyList([{ provider: "openai", key: "sk" }, null, "junk"]);
    expect(list).toHaveLength(1);
    expect(list[0].provider).toBe("openai");
  });

  it("returns an empty array for undefined / null / primitives instead of throwing", () => {
    const m = new MonitorClass({ apiKeys: [] });
    expect(m._keyList(undefined)).toEqual([]);
    expect(m._keyList(null)).toEqual([]);
    expect(m._keyList("sk-string")).toEqual([]);
    expect(m._keyList(42)).toEqual([]);
  });

  it("checkAll over a legacy map does not throw 'keys is not iterable'", async () => {
    // the exact failure: a map-shaped config reaching the monitor
    const m = new MonitorClass({ apiKeys: { openai: { key: "sk-a" } } });
    m.checkKey = async () => ({ ok: true });
    await expect(m.checkAll(m.config.apiKeys)).resolves.toBeTruthy();
  });

  it("_keyId refuses a non-object entry rather than reading properties of undefined", () => {
    const m = new MonitorClass({ apiKeys: [] });
    expect(m._keyId(undefined)).toBe("unknown:-1");
    expect(m._keyId(null)).toBe("unknown:-1");
  });
});
