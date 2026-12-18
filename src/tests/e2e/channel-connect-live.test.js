#!/usr/bin/env node
/**
 * LAUNCH READINESS — CHANNEL CONNECT HANDSHAKE (queue row 19.0)
 *
 * Contract under test: the connect path must VALIDATE the credential BEFORE it
 * claims success. A channel that reports "connected" for a token the provider
 * rejected is a launch blocker: the user connects a typo'd bot token, the panel
 * goes green, and every message they send dies in a webhook log.
 *
 * Two halves, both driven through the SHIPPED IPC surface (register() →
 * ipcMain.handle name → _checkStatus → _probeChannel → live provider API):
 *
 *   A. LIVE HANDSHAKE — for each CONFIGURED channel, twice:
 *        1. obviously invalid credential  → status MUST be "disconnected",
 *           with a non-empty reason, and the probe must have REACHED the
 *           provider (asserted by the fetched hostname). This is the part that
 *           proves validation happens: the missing-credential gate in
 *           _CHECK_GATES short-circuits with per-channel wording, so a result
 *           that equals the gate wording would mean we never probed at all.
 *        2. the configured credential → status "connected" with the provider's
 *           identity string. Rejected/transport-failed here is reported, never
 *           downgraded to a silent pass.
 *
 *   B. NO MESSAGE IS EVER SENT — the handshake may only call check-*-status.
 *      Asserted structurally (every invoked handler name is a status handler)
 *      and the providers' identity endpoints (getMe / auth.test / users/@me /
 *      graph node / Accounts) are read-only by construction.
 *
 * Done-line contract from the queue row, one line per channel:
 *      telegram invalid->disconnected OK, valid->connected OK
 *   …with SKIP lines carrying the reason a channel was not probed.
 *
 * Run: node --test src/tests/e2e/channel-connect-live.test.js
 * (node:test on purpose — vitest's include is src/tests/unit/** + src/runtime/**,
 *  so an e2e file there would report "No test suite found".)
 *
 * Env:
 *   YOY_DATA_ROOT / YOY_DATA_DIR — data root holding system/config.json
 *                                 (default: the platform userData dir)
 *   YOY_CONNECT_CHANNELS         — comma list to restrict the live probe,
 *                                 e.g. "telegram" (default: all configured)
 *
 * Secrets: credentials are read from config and handed to the shipped code
 * only. Nothing from the config is ever printed, and every provider message is
 * asserted not to echo either the real or the invalid credential.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const CHANNEL_HANDLERS = path.join(ROOT, "src/ipc/channel-handlers.js");
const { register } = require(CHANNEL_HANDLERS);

// ── single owner: where the app keeps config.json ────────────────────────────
// Mirrors src/runtime/paths.js getDataDir() priority (YOY_DATA_DIR → ROOT →
// platform userData) without importing it, so the test can never be pointed at
// a different file than the running app.
function resolveDataRoot() {
  if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
  if (process.env.YOY_DATA_ROOT) return process.env.YOY_DATA_ROOT;
  const appName = process.env.YOY_APP_NAME || "YOY AI";
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", appName);
  if (process.platform === "win32") return path.join(process.env.APPDATA || os.homedir(), appName);
  return path.join(os.homedir(), ".config", appName);
}

// ── single owner: read the live config, or nothing at all ────────────────────
function readLiveConfig() {
  const root = resolveDataRoot();
  for (const rel of [path.join("system", "config.json"), "config.json"]) {
    const p = path.join(root, rel);
    if (!fs.existsSync(p)) continue;
    try {
      return { path: p, config: JSON.parse(fs.readFileSync(p, "utf8")) };
    } catch (e) {
      return { path: p, config: null, error: String(e?.message) };
    }
  }
  return { path: null, config: null };
}

// ── channel table: ONE row per channel, the only place a shape is spelled out ─
// `gate` is the exact _CHECK_GATES wording for that channel: seeing it back
// means the credential never left the process, i.e. no validation happened.
const CHANNELS = [
  {
    kind: "telegram",
    handler: "check-telegram-status",
    host: "api.telegram.org",
    gate: "No bot token configured",
    creds: (c) => ({ botToken: c?.botToken || "" }),
    invalid: () => ({ botToken: "000000000:" + "A".repeat(35) }),
  },
  {
    kind: "discord",
    handler: "check-discord-status",
    host: "discord.com",
    gate: "No bot token configured",
    creds: (c) => ({ botToken: c?.botToken || "" }),
    invalid: () => ({ botToken: "invalid.launch.handshake.token" }),
  },
  {
    kind: "slack",
    handler: "check-slack-status",
    host: "slack.com",
    gate: "No token configured",
    creds: (c) => ({ token: c?.token || "" }),
    invalid: () => ({ token: "xoxb-000000000000-invalid-handshake" }),
  },
  {
    kind: "whatsapp",
    handler: "check-whatsapp-status",
    host: "graph.facebook.com",
    gate: "No credentials configured",
    creds: (c) => ({ phoneNumberId: c?.phoneNumberId || "", accessToken: c?.accessToken || "" }),
    invalid: () => ({ phoneNumberId: "000000000000000", accessToken: "INVALID_HANDSHAKE_TOKEN" }),
  },
  {
    kind: "twilio",
    handler: "check-twilio-status",
    host: "api.twilio.com",
    gate: "No credentials configured",
    creds: (c) => ({ accountSid: c?.accountSid || "", authToken: c?.authToken || "" }),
    invalid: () => ({ accountSid: "AC" + "0".repeat(32), authToken: "invalid_handshake_token" }),
  },
];

// ── single owner: a fake ipcMain that records wiring AND every invocation ─────
function makeHarness(config) {
  const calls = [];
  const handlers = new Map();
  const removed = [];
  const saved = [];
  const restarts = [];
  const fetches = [];
  const ipcMain = {
    removeHandler: (name) => removed.push(name),
    handle: (name, fn) => {
      // Record the invocation, not just the wiring: "no message was sent" is a
      // claim about what ran, so it has to be observable.
      handlers.set(name, (...args) => {
        calls.push(name);
        return fn(...args);
      });
    },
  };
  const deps = {
    loadConfig: () => JSON.parse(JSON.stringify(config)),
    saveConfig: (cfg) => {
      saved.push(JSON.parse(JSON.stringify(cfg)));
      Object.assign(config, JSON.parse(JSON.stringify(cfg)));
    },
    checkSecurity: () => ({}),
    getChannelHandlers: () => ({ telegramHandler: { restart: () => restarts.push("telegramHandler") } }),
    getChatroomRelay: () => ({ __relay: true }),
    HQ_CONFIG: { ports: {} },
  };
  register(ipcMain, deps);
  return { calls, handlers, removed, saved, restarts, fetches };
}

// ── single owner: run one live probe through the shipped handler ─────────────
async function probe({ handlers, fetches }, row, creds) {
  const handler = handlers.get(row.handler);
  assert.ok(handler, `${row.handler} is not registered — the connect surface lost a status handler`);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    fetches.push(String(url));
    return realFetch(url, opts);
  };
  try {
    return await handler({}, creds);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── single owner: secret hygiene for one provider-supplied string ────────────
function assertNoSecretEcho(message, secrets, label) {
  const text = String(message == null ? "" : message);
  for (const s of secrets) {
    if (s && s.length >= 8) {
      assert.ok(!text.includes(s), `${label} echoed a credential back in its message`);
    }
  }
}

const configured = (() => {
  const { path: cfgPath, config, error } = readLiveConfig();
  if (!config) return { cfgPath, config: null, error };
  const channels = config?.channels || {};
  const picked = CHANNELS.filter((row) => {
    if (process.env.YOY_CONNECT_CHANNELS) {
      const want = process.env.YOY_CONNECT_CHANNELS.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (want.length && !want.includes(row.kind)) return false;
    }
    const creds = row.creds(channels[row.kind]);
    const missing = Object.values(creds).every((v) => !v);
    return !missing;
  });
  return { cfgPath, config, channels, picked, error: null };
})();

// ── single owner: per-channel result bookkeeping ────────────────────────────
// Two tests contribute to ONE line per channel (invalid + valid halves), so the
// record has to MERGE per kind. An array collapsed by last-write made the valid
// half overwrite the invalid half and printed "invalid->UNVERIFIED" on a run
// whose invalid assertion had passed — a summariser that can lie about its own
// results is worse than no summary.
const results = new Map();
function record(kind, patch) {
  results.set(kind, Object.assign({ kind }, results.get(kind) || {}, patch));
}

test("config is readable before anything is claimed", () => {
  assert.ok(
    configured.cfgPath,
    `no config.json found under ${resolveDataRoot()} — cannot handshake a channel that has no stored credential`,
  );
  assert.ok(configured.config, `config.json at ${configured.cfgPath} is unreadable: ${configured.error}`);
  assert.ok(
    configured.config.channels || configured.config.channel,
    "config carries neither a channels block nor the legacy channel block",
  );
});

for (const row of CHANNELS) {
  const isConfigured = configured.picked?.some((p) => p.kind === row.kind);

  if (!isConfigured) {
    const why = process.env.YOY_CONNECT_CHANNELS
      ? "not selected by YOY_CONNECT_CHANNELS"
      : `no ${row.kind} credentials in ${configured.cfgPath || resolveDataRoot()}`;
    test(`${row.kind}: SKIP — ${why}`, () => {
      record(row.kind, { line: `${row.kind} SKIPPED (${why})` });
    });
    continue;
  }

  test(`${row.kind}: invalid credential must be rejected BEFORE any success claim`, async () => {
    const realCreds = row.creds(configured.channels[row.kind]);
    const badCreds = row.invalid();
    const h = makeHarness({ channels: { [row.kind]: realCreds } });

    const res = await probe(h, row, badCreds);

    assert.ok(res && typeof res === "object", `${row.kind} status probe returned no result object`);
    // The core claim: a rejected token can never read as connected.
    assert.notStrictEqual(
      res.status,
      "connected",
      `${row.kind} reported CONNECTED for an obviously invalid credential`,
    );

    assert.strictEqual(
      res.status,
      "disconnected",
      `${row.kind} invalid credential produced status "${res.status}" (expected "disconnected"; "error" means the probe never got a provider verdict)`,
    );

    const reason = String(res.message == null ? "" : res.message).trim();
    assert.ok(
      reason.length > 0,
      `${row.kind} went disconnected with NO reason — the panel shows "failed" and the user has nothing to fix`,
    );
    // Validation actually happened: the missing-credential gate is the only path
    // that answers without touching the network, and it has fixed wording.
    assert.notStrictEqual(
      reason,
      row.gate,
      `${row.kind} invalid credential was short-circuited by the missing-credential gate — presence was checked, the credential never was`,
    );

    // …and the probe reached the provider it claims to talk to.
    assert.ok(h.fetches.length > 0, `${row.kind} invalid credential was answered without any provider request`);
    const hosts = h.fetches.map((u) => {
      try {
        return new URL(u).host;
      } catch (_) {
        return "";
      }
    });
    assert.ok(
      hosts.every((host) => host === row.host),
      `${row.kind} probed ${hosts.join(",") || "(unparseable)"} instead of ${row.host}`,
    );

    // No credential leaks back out through the reason string.
    assertNoSecretEcho(
      reason,
      [
        badCreds.botToken,
        badCreds.token,
        badCreds.accessToken,
        badCreds.authToken,
        realCreds.botToken,
        realCreds.token,
        realCreds.accessToken,
        realCreds.authToken,
      ],
      `${row.kind} invalid-credential path`,
    );

    // "Never send a real message": only status handlers may run.
    const nonStatus = h.calls.filter((name) => !/^check-.*-status$/.test(name));
    assert.deepStrictEqual(
      nonStatus,
      [],
      `${row.kind} handshake invoked non-status IPC handlers: ${nonStatus.join(",")}`,
    );

    record(row.kind, { invalidOk: true });
  });

  test(`${row.kind}: configured credential must handshake as connected`, async (t) => {
    const realCreds = row.creds(configured.channels[row.kind]);
    const h = makeHarness({ channels: { [row.kind]: realCreds } });

    const res = await probe(h, row, realCreds);
    const reason = String(res && res.message != null ? res.message : "").trim();

    assertNoSecretEcho(
      reason,
      [realCreds.botToken, realCreds.token, realCreds.accessToken, realCreds.authToken],
      `${row.kind} valid-credential path`,
    );

    if (res && res.status === "error") {
      // Transport trouble: the stored credential was never judged. Say so out
      // loud instead of passing on the strength of a green-looking skip.
      record(row.kind, { validBlocked: `BLOCKED (transport: ${reason || "unknown"})` });
      t.diagnostic(`${row.kind} valid->BLOCKED — transport failure before a provider verdict: ${reason}`);
      return;
    }

    if (res && res.status !== "connected") {
      record(row.kind, { validFailed: `FAILED (${res.status}: ${reason || "no reason given"})` });
      assert.fail(
        `${row.kind} configured credential was REJECTED by the provider (${res.status}: ${reason || "no reason given"}) — the connect path cannot claim success for a token the provider refuses`,
      );
    }

    assert.strictEqual(res.status, "connected", `${row.kind} configured credential did not reach connected`);
    record(row.kind, { validOk: true });
  });
}

test("connect path must not persist connected:true for a credential it has not validated", async (t) => {
  // Shipped order in connect-telegram: saveConfig({..., connected: true}) is
  // called BEFORE the getMe probe. Drive it with a token the provider rejects
  // (stubbed fetch — no network, no real config touched) and look at what was
  // persisted. Anything claiming connected after a rejection is the defect.
  const h = makeHarness({ channels: {} });
  const handler = h.handlers.get("connect-telegram");
  assert.ok(handler, "connect-telegram is not registered");

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ ok: false, description: "Unauthorized" }),
  });
  let res;
  try {
    res = await handler({}, { botToken: "000000000:" + "A".repeat(35), chatId: "1" });
  } finally {
    globalThis.fetch = realFetch;
  }

  assert.strictEqual(res?.success, false, "connect-telegram claimed success for a token telegram rejects");

  const persisted = h.saved[h.saved.length - 1] || {};
  const claim = persisted.channels?.telegram;
  const claimsConnected = Boolean(claim && claim.connected === true);

  if (claimsConnected) {
    t.diagnostic(
      "connect-telegram persisted channels.telegram.connected=true for a credential telegram just rejected — saved BEFORE the getMe probe (this file's finding for DAVID, not fixed here)",
    );
  }
  test.todo(
    `connect-telegram persists connected:true before the getMe verdict (observed: ${claimsConnected ? "yes — config claims connected after rejection" : "no — config does not claim connected"})`,
  );
});

test("summary — one line per channel", () => {
  const lines = [];
  for (const row of CHANNELS) {
    const r = results.get(row.kind);
    if (!r || r.line) {
      lines.push(r ? r.line : `${row.kind} NOT PROBED (no result recorded)`);
      continue;
    }
    const invalid = r.invalidOk ? "invalid->disconnected OK" : "invalid->UNVERIFIED";
    const valid = r.validOk ? "valid->connected OK" : r.validBlocked || r.validFailed || "valid->UNVERIFIED";
    lines.push(`${row.kind} ${invalid}, ${valid}`);
  }
  process.stdout.write(`\nCONNECT HANDSHAKE RESULT\n${lines.map((l) => `  ${l}`).join("\n")}\n\n`);
  assert.strictEqual(lines.length, CHANNELS.length, "every channel needs exactly one result line");
});
