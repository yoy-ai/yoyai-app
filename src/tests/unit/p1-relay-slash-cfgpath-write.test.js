/**
 * P1 runtime bug (debt row 8.0, eslint 07:50 sweep) — relay-slash-command-table.js
 * `configPath` was referenced at 3 write sites (_slashNextkey /_slashSafe /
 * _slashVoiceSet) but never declared in those scopes: user-typed /nextkey,
 * /safe and /voice on|off threw `ReferenceError: configPath is not defined`
 * instead of switching/toggling. Fixed by routing every config write through
 * ONE owner, `_writeCfg(relay, cfg)`, the write-side twin of `_readCfg`
 * (same derivation: getPath("config", relay.dataDir || ".")).
 *
 * P1-1  /nextkey end-to-end on a real tmp dataDir: no ReferenceError, priority
 *       list rotates on disk, user gets the switch message
 * P1-2  /safe end-to-end: lockedMode flips and persists on disk (desktop path,
 *       no remote confirm gate)
 * P1-3  /voice on|off end-to-end: cfg.voice.enabled persists on disk
 * P1-4  a config write failure degrades with the ORIGINAL error text
 *       (`❌ Error switching key: <e.message>` etc.), not a ReferenceError
 * P1-5  single-owner census: zero `writeJsonSync(configPath` sites remain and
 *       exactly one `_writeCfg` owner exists in the file
 * P1-6  eslint no-undef on the file = 0 errors (runs only when eslint deps
 *       resolve; skipped otherwise so this suite stays hermetic)
 */
import { test, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const WT = path.resolve(__dirname, "../../..");
const TABLE_P = path.join(WT, "src/chatroom/relay-slash-command-table.js");
const { applySlashCommandTable } = require2(TABLE_P);

let tmpRoot = "";

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "p1-cfgpath-"));
});

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function makeRelay(tmpDataDir) {
  const proto = {};
  applySlashCommandTable(proto);
  const sent = [];
  const relay = Object.create(proto);
  relay.dataDir = tmpDataDir;
  relay.history = [];
  relay._formatKeyEntry = (k, i) => `${k.provider}#${i + 1}`;
  relay._sendCommandResponse = async (channel, message) => {
    sent.push({ channel, message });
  };
  relay.sent = sent;
  return relay;
}

// dataDir points at a tmp DIR (normal case: config read+write both work)
function freshDir() {
  const d = path.join(tmpRoot, "d" + Math.random().toString(36).slice(2));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function cfgIn(d) {
  return path.join(d, "system", "config.json");
}

function readCfg(d) {
  return JSON.parse(fs.readFileSync(cfgIn(d), "utf8"));
}

test("P1-1 /nextkey rotates the key and persists priorityList (was ReferenceError)", async () => {
  const d = freshDir();
  fs.mkdirSync(path.join(d, "system"), { recursive: true });
  fs.writeFileSync(
    cfgIn(d),
    JSON.stringify({
      apiKeys: [
        { provider: "openai", key: "aaaa1111", label: "first" },
        { provider: "anthropic", key: "bbbb2222", label: "second" },
      ],
    }),
  );
  const relay = makeRelay(d);
  const res = await relay._slashNextkey("chan", { chatId: "t" }, "/nextkey", true);
  expect(res.success).toBe(true);
  expect(res.response).toMatch(/Switched to Key 2 of 2/);
  const onDisk = readCfg(d);
  // [2026-12-07 Charles] canonical form: "provider:ordinal" (the Nth key OF that provider by array
  // position — shared/priority-list-resolver.js buildPriorityList). It used to be "anthropic:1", the
  // GLOBAL index, which the resolver misread whenever a provider did not start at index 0 (Grace).
  expect(onDisk.routing.priorityList[0]).toBe("anthropic:0");
  expect(onDisk.routing.priorityList).toEqual(["anthropic:0", "openai:0"]); // every key once, selected first
});

test("P1-2 /safe toggles lockedMode and persists it (was ReferenceError)", async () => {
  const d = freshDir();
  fs.mkdirSync(path.join(d, "system"), { recursive: true });
  fs.writeFileSync(cfgIn(d), JSON.stringify({ security: { lockedMode: true } }));
  const relay = makeRelay(d);
  const res = await relay._slashSafe("chan", { chatId: "t" }, "/safe", true);
  expect(res.success).toBe(true);
  expect(res.response).toMatch(/Safe Mode OFF/);
  expect(readCfg(d).security.lockedMode).toBe(false);
});

test("P1-3 /voice on|off persists cfg.voice.enabled (was ReferenceError)", async () => {
  const d = freshDir();
  fs.mkdirSync(path.join(d, "system"), { recursive: true });
  fs.writeFileSync(cfgIn(d), JSON.stringify({ voice: { enabled: false } }));
  const relay = makeRelay(d);
  const res = await relay._slashVoiceSet("chan", true);
  expect(res.success).toBe(true);
  expect(res.response).toMatch(/Voice ON/);
  expect(readCfg(d).voice.enabled).toBe(true);
});

test("P1-4 a failing config write keeps the original error text (no ReferenceError)", async () => {
  // dataDir points at a FILE: the config read falls back to {} (existsSync
  // false on <file>/system/config.json) and the write throws the raw ENOTDIR.
  // /safe and /voice set have no data preconditions, so they run straight to
  // the write and must degrade with their ORIGINAL error envelopes.
  // (Envelope semantics: _respond always returns success:true — it means
  // "response delivered", not "command succeeded" — so the invariant under
  // test is the error TEXT, per the debt row's Done criterion.
  // /nextkey cannot reach a write failure this way — it early-returns without
  // keys — its write owner is covered by P1-1's success path + P1-5's census.)
  const f = path.join(tmpRoot, "blocker-" + Math.random().toString(36).slice(2));
  fs.writeFileSync(f, "occupied");
  const relay = makeRelay(f);
  const r2 = await relay._slashSafe("chan", { chatId: "t" }, "/safe", true);
  expect(r2.response).toMatch(/^❌ Error toggling safe mode: /);
  expect(r2.response).not.toMatch(/ReferenceError/);
  const r3 = await relay._slashVoiceSet("chan", true);
  expect(r3.response).toMatch(/^❌ Voice toggle error: /);
  expect(r3.response).not.toMatch(/ReferenceError/);
});

test("P1-5 single-owner census: zero `writeJsonSync(configPath` sites remain", () => {
  const src = fs.readFileSync(TABLE_P, "utf8");
  expect((src.match(/writeJsonSync\(configPath/g) || []).length).toBe(0);
  expect((src.match(/function _writeCfg\(/g) || []).length).toBe(1);
});

test("P1-6 eslint no-undef on the file reports 0 errors", async () => {
  let ESLint;
  try {
    ({ ESLint } = require2("eslint"));
  } catch {
    test.skip();
    return;
  }
  const cli = new ESLint({ cwd: WT });
  const report = await cli.lintFiles([path.relative(WT, TABLE_P)]);
  const undefs = [];
  for (const f of report) {
    for (const m of f.messages) {
      if (m.ruleId === "no-undef") undefs.push(`${path.basename(f.filePath)}:${m.line} ${m.message}`);
    }
  }
  expect(undefs).toEqual([]);
});
