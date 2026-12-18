/**
 * p3-slash-switch-keeps-plain-keys.test.js
 *
 * FOUND BY A KEYED E2E RUN (Charles, 2026-12-07, UAT inst-charles-e2e-a5 @ main 475e18c66):
 *   06:02:36  /model 2 → "Provider refreshed → deepseek"
 *   06:02:45  a direct DeepSeek call SUCCEEDS (25,012 prompt tokens)
 *   06:04+    every later call: "Authentication Fails, Your api key: ****xpu8" — the tail of the
 *             SEALED key, not the real one (…d1ed). Nothing worked again until restart.
 *   and the command itself answered "❌ Error: Cannot read properties of undefined (reading 'delete')".
 *
 * TWO DEFECTS IN ONE COMMAND
 *   1. /model <n> and /nextkey read config.json RAW (sealed keys at rest — secret-at-rest.js), then
 *      copied that disk list into this.config.apiKeys. The agent calls providers with this.config, so
 *      the decrypted keys were replaced by ciphertext. The switch was persisted; the app was dead.
 *   2. both commands then called smartRouter._degraded.delete(…) — SmartRouter has no `_degraded`
 *      (it has `_benched` + recordSuccess()), so the command ALWAYS threw after persisting.
 *
 * CONTRACT PINNED HERE
 *   - memory keeps its DECRYPTED keys (byte-identical before/after a switch)
 *   - the disk keeps its SEALED keys byte-for-byte; only routing.priorityList changes
 *   - the selected route is un-benched through recordSuccess(); no throw with or without a router
 *   - the user sees the switch confirmation, not an error
 *   - the key list never renders key material
 */
import { test, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const WT = path.resolve(__dirname, "../../..");
const { applySlashCommandTable } = require2(path.join(WT, "src/chatroom/relay-slash-command-table.js"));
const { applySlashStatsMethods } = require2(path.join(WT, "src/chatroom/relay-slash-stats.js"));

let tmpRoot = "";
beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "slash-plain-keys-"));
});
afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const SEALED = [
  { provider: "openai", key: "yoyfs1|Q0lQSEVSVEVYVE1BSU4AAA==", label: "first", model: "gpt-4o-mini" },
  { provider: "anthropic", key: "yoyfs1|T1RIRVJDSVBIRVJURVhUHg==xpu8", label: "second", model: "claude-sonnet-4-6" },
];
const PLAIN = [
  { provider: "openai", key: "sk-plain-111111111111", label: "first", model: "gpt-4o-mini" },
  { provider: "anthropic", key: "sk-plain-222222222222", label: "second", model: "claude-sonnet-4-6" },
];

function freshRelay() {
  const d = path.join(tmpRoot, "d" + Math.random().toString(36).slice(2));
  fs.mkdirSync(path.join(d, "system"), { recursive: true });
  fs.writeFileSync(path.join(d, "system", "config.json"), JSON.stringify({ apiKeys: SEALED, routing: { priorityList: ["openai:0", "anthropic:0"] } }, null, 2));
  const proto = {};
  applySlashCommandTable(proto);
  const relay = Object.create(proto);
  relay.dataDir = d;
  relay.history = [];
  relay.config = { apiKeys: PLAIN.map((k) => ({ ...k })), routing: { priorityList: ["openai:0", "anthropic:0"] } };
  relay._formatKeyEntry = (k, i) => `${k.provider}#${i + 1}`;
  relay._sendCommandResponse = async (channel, message) => ({ success: true, response: message });
  relay.sent = [];
  return relay;
}
const diskCfg = (relay) => JSON.parse(fs.readFileSync(path.join(relay.dataDir, "system", "config.json"), "utf8"));

test("/nextkey: memory keeps its decrypted keys, the disk keeps its sealed ones, nothing throws", async () => {
  const relay = freshRelay();
  relay.smartRouter = { recordSuccess: vi.fn() }; // the REAL router shape: no `_degraded`
  const res = await relay._slashNextkey("chan", { chatId: "t" }, "/nextkey", true);
  expect(res.success).toBe(true);
  expect(res.response).toMatch(/Switched to Key 2 of 2/);
  expect(res.response).not.toMatch(/Error/);
  // memory: decrypted keys untouched (this is the P0 — they used to become the ciphertext)
  expect(relay.config.apiKeys.map((k) => k.key)).toEqual(["sk-plain-111111111111", "sk-plain-222222222222"]);
  expect(relay.config.routing.priorityList[0]).toBe("anthropic:0");
  // disk: sealed keys byte-for-byte; only routing changed
  const d = diskCfg(relay);
  expect(JSON.stringify(d.apiKeys)).toBe(JSON.stringify(SEALED));
  expect(d.routing.priorityList[0]).toBe("anthropic:0");
  // the selected route gets a fresh start through the router's real API
  expect(relay.smartRouter.recordSuccess).toHaveBeenCalledWith("anthropic:1");
});

test("/model <n>: same contract, and the confirmation reaches the user", async () => {
  const relay = freshRelay();
  relay.smartRouter = { recordSuccess: vi.fn() };
  const res = await applySlashStatsMethods.call(relay, "/model 2", "chan");
  expect(res.response).toMatch(/Switched to \*\*anthropic#2\*\*/);
  expect(relay.config.apiKeys.map((k) => k.key)).toEqual(["sk-plain-111111111111", "sk-plain-222222222222"]);
  expect(JSON.stringify(diskCfg(relay).apiKeys)).toBe(JSON.stringify(SEALED));
  expect(diskCfg(relay).routing.priorityList[0]).toBe("anthropic:0");
  expect(relay.smartRouter.recordSuccess).toHaveBeenCalledWith("anthropic:1");
});

test("no router, or a router without recordSuccess: the switch still completes without throwing", async () => {
  const a = freshRelay();
  a.smartRouter = undefined;
  await expect(a._slashNextkey("chan", {}, "/nextkey", true)).resolves.toMatchObject({ success: true });
  const b = freshRelay();
  b.smartRouter = {}; // older router shape
  await expect(applySlashStatsMethods.call(b, "/model 2", "chan")).resolves.toMatchObject({ success: true });
  expect(b.config.routing.priorityList[0]).toBe("anthropic:0");
});

test("/model list: rendered from the live keys, and no key material is ever printed", async () => {
  const relay = freshRelay();
  const res = await applySlashStatsMethods.call(relay, "/model", "chan");
  expect(res.response).toMatch(/openai#1/);
  expect(res.response).toMatch(/anthropic#2/);
  expect(res.response).not.toContain("sk-plain");
  expect(res.response).not.toContain("yoyfs1");
});
