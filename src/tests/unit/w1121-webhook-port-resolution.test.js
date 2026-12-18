"use strict";
/**
 * w1121 - webhook port resolution: build config wins, then app config, then default.
 * Regression for 2026-11-21: every non-HQ instance silently booted on 3847 because
 * chatroom-init read `ctx.HQ_CONFIG` (empty) instead of `ctx.getHQ_CONFIG()`.
 */
// Dual-runner: vitest (globals: true) collects this file, and the documented
// `node --test <file>` run still works. node:test is not collectable by vitest
// ("No test suite found in file"), which made the file permanently red.
const test = typeof globalThis.test === "function" ? globalThis.test : require("node:test");
const assert = require("node:assert");
const { resolveWebhookPort, DEFAULT_WEBHOOK_PORT } = require("../../webhooks/port-resolver");

test("build config port wins (HQ / YOY_BUILD_CONFIG shape)", () => {
  const r = resolveWebhookPort({ hqConfig: { ports: { webhook: 3848 } } });
  assert.strictEqual(r.port, 3848);
  assert.strictEqual(r.source, "build-config");
});

test("getHqConfig() is used when ctx.HQ_CONFIG is empty - the actual bug", () => {
  const r = resolveWebhookPort({
    hqConfig: undefined,
    getHqConfig: () => ({ ports: { webhook: 3849 } }),
    loadConfig: () => null,
  });
  assert.strictEqual(r.port, 3849);
  assert.strictEqual(r.source, "build-config");
});

test("app config is the second choice", () => {
  const r = resolveWebhookPort({
    getHqConfig: () => null,
    loadConfig: () => ({ ports: { webhook: 4001 } }),
  });
  assert.strictEqual(r.port, 4001);
  assert.strictEqual(r.source, "app-config");
});

test("default only when neither source has a usable port", () => {
  const r = resolveWebhookPort({ getHqConfig: () => ({}), loadConfig: () => ({}) });
  assert.strictEqual(r.port, DEFAULT_WEBHOOK_PORT);
  assert.strictEqual(r.source, "default");
});

test("garbage values are ignored, not coerced", () => {
  const r = resolveWebhookPort({
    hqConfig: { ports: { webhook: "not-a-port" } },
    loadConfig: () => ({ ports: { webhook: 70000 } }),
  });
  assert.strictEqual(r.port, DEFAULT_WEBHOOK_PORT);
});

test("a throwing build config falls through instead of crashing boot", () => {
  const r = resolveWebhookPort({
    getHqConfig: () => {
      throw new Error("bad json");
    },
    loadConfig: () => ({ ports: { webhook: 4010 } }),
  });
  assert.strictEqual(r.port, 4010);
});

test("string ports from JSON are accepted", () => {
  const r = resolveWebhookPort({ hqConfig: { ports: { webhook: "3850" } } });
  assert.strictEqual(r.port, 3850);
});

// --- 2026-11-21: the build config FILE is a first-class source -------------------------------
// Live failure this fixes: Ivan's build config says ports.webhook=3869, but ctx.getHQ_CONFIG()
// was not wired when the webhook server was built, so resolution fell through to his stale
// <dataRoot>/system/config.json (3878, written Nov 9) and he listened there while Jason/May/
// QAFlash fought over 3847/3848/3849 at boot.
test("build config FILE beats a stale app config", () => {
  const os = require("node:os");
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portres-"));
  const file = path.join(dir, "yoy-x.config.json");
  fs.writeFileSync(file, JSON.stringify({ ports: { webhook: 3869 } }));
  try {
    const got = resolveWebhookPort({
      env: { YOY_BUILD_CONFIG: file },
      loadConfig: () => ({ ports: { webhook: 3878 } }),
    });
    assert.deepStrictEqual(got, { port: 3869, source: "build-config-file" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an explicit ctx build config still outranks the file", () => {
  const got = resolveWebhookPort({
    hqConfig: { ports: { webhook: 9414 } },
    env: { YOY_BUILD_CONFIG: "C:/does/not/exist.config.json" },
    loadConfig: () => ({ ports: { webhook: 3878 } }),
  });
  assert.deepStrictEqual(got, { port: 9414, source: "build-config" });
});

test("missing or broken build config file fails open to app config, never throws", () => {
  const warns = [];
  const missing = resolveWebhookPort({
    env: { YOY_BUILD_CONFIG: "C:/nope/none.config.json" },
    loadConfig: () => ({ ports: { webhook: 3878 } }),
    warn: (m) => warns.push(m),
  });
  assert.deepStrictEqual(missing, { port: 3878, source: "app-config" });
  assert.ok(
    warns.some((w) => /build config file unreadable/.test(w)),
    "must say why it fell through",
  );
});

test("no env passed in: falls back to process.env.YOY_BUILD_CONFIG", () => {
  const os = require("node:os");
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portres2-"));
  const file = path.join(dir, "yoy-y.config.json");
  fs.writeFileSync(file, JSON.stringify({ ports: { webhook: 3873 } }));
  const prev = process.env.YOY_BUILD_CONFIG;
  process.env.YOY_BUILD_CONFIG = file;
  try {
    // chatroom-init does not pass env - that omission is what made the first version a no-op live
    const got = resolveWebhookPort({ loadConfig: () => ({ ports: { webhook: 3878 } }) });
    assert.deepStrictEqual(got, { port: 3873, source: "build-config-file" });
  } finally {
    if (prev === undefined) delete process.env.YOY_BUILD_CONFIG;
    else process.env.YOY_BUILD_CONFIG = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
