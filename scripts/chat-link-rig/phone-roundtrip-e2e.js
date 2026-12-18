#!/usr/bin/env node
/**
 * phone-roundtrip-e2e.js — REPO-COMMITTED, RE-RUNNABLE phone <-> relay <-> desktop rig.
 *
 * WHY THIS FILE EXISTS (methodology debt, 2026-10-24):
 *   The earlier "T0-T9 all green" chat-link verification was produced by a
 *   one-off heredoc script that was never committed. It could not be re-run or
 *   audited, and it reported green while production was broken (it ran against
 *   CHAT_LOCAL, whose token_rotated-is-registration-proof belt masked the
 *   genuinely broken registered_ok). This file replaces that. Every claim in
 *   the evidence JSON below is produced by a live relay round-trip.
 *
 * WHAT IT PROVES (against the REAL relay, no mocks):
 *   T1  relay_reachable      - a phone role socket joins a fresh room.
 *   T2  dead_room_honest     - /api/send/<dead> answers HTTP 200 {sent:0} but
 *                              deliverConfirmed() reports ok:false (loud, not silent).
 *   T3  bare_post_dropped    - a BARE control frame arrives as type:"message"
 *                              without yoyControl, so chat.js's registered_ok
 *                              branch never runs -> gate stays closed (the bug).
 *   T4  envelope_understood  - deliverConfirmed() wraps in {text: JSON{yoyControl}}
 *                              and the phone gate flips open (the fix, live).
 *   T5  rotation_passthrough - a pre-built string envelope is byte-identical in
 *                              transit (no double wrapping of token_rotated).
 *   T6  late_join_retry      - phone joins MID-RETRY; delivery still lands
 *                              (the real "phone was still in the old room" case).
 *
 * USAGE
 *   node scripts/chat-link-rig/phone-roundtrip-e2e.js
 *   node scripts/chat-link-rig/phone-roundtrip-e2e.js --json out.json
 *
 * Exit code 0 = all cases pass, 1 = at least one failure.
 * READ-ONLY: creates throwaway relay rooms only; touches no local state.
 */

"use strict";

const path = require("path");
const crypto = require("crypto");
const child_process = require("child_process");
const WebSocket = require("ws");

const ROOT = path.resolve(__dirname, "..", "..");
const { deliverConfirmed, controlEnvelope, RELAY_BASE } = require(
  path.join(ROOT, "src/chatroom/yoy-link-delivery.js"),
);

const WS_BASE = process.env.RIG_WS_BASE || "wss://relay.yoyai.io/ws";
const SEND_BASE = process.env.RIG_SEND_BASE || RELAY_BASE;

const results = [];
const phones = []; // active fake phones, closed on exit

function nowISO() {
  return new Date().toISOString();
}

function record(id, name, pass, detail) {
  results.push({ id, name, pass, detail, at: nowISO() });
  console.log(`[${pass ? "PASS" : "FAIL"}] ${id} ${name} - ${detail}`);
}

const ORIGIN = (process.env.RIG_ORIGIN || "https://relay.yoyai.io").replace(/\/$/, "");

/**
 * W320 FIX (2026-11-06): the rig used to invent tokens with crypto.randomBytes().
 * Since the W310/B1-FIX-2 relay semantics, a token that was never MINTED by a
 * desktop is a DEAD room — the relay hard-closes the phone with token_invalid
 * (1008) and answers sent:0/phones:0. That made T3-T6 fail forever while
 * production was actually healthy: the harness was lying, not the relay.
 * Live tokens must come from the real mint endpoint, which also writes the
 * `room_live` marker. Use deadRoom() when the test genuinely wants a dead room.
 */
async function newRoom() {
  const res = await fetch(`${ORIGIN}/api/generate-token`, { method: "POST" });
  if (!res.ok) throw new Error(`generate-token HTTP ${res.status}`);
  const body = await res.json();
  if (!body || !body.token) throw new Error("generate-token returned no token");
  return body.token;
}

function deadRoom() {
  return crypto.randomBytes(16).toString("hex");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fake phone that mirrors deploy/chat-web/chat.js message handling closely
 * enough to be a truthful witness: ONLY the yoyControl envelope opens the gate.
 */
function spawnPhone(token, opts = {}) {
  return new Promise((resolve) => {
    const state = { gate: "closed", controls: [], raw: [], token: token, events: [] };
    const did = opts.did || "rig-" + crypto.randomBytes(4).toString("hex");
    const url = `${WS_BASE}?token=${encodeURIComponent(token)}&role=phone&did=${encodeURIComponent(did)}`;

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      resolve({ ws: null, state, error: e.message });
      return;
    }
    phones.push(ws);

    let settled = false;
    const settle = (why) => {
      if (settled) return;
      settled = true;
      resolve({ ws, state, joinedVia: why });
    };

    ws.on("open", () => {
      state.events.push("open");
      settle("open");
    });

    ws.on("message", (buf) => {
      let msg;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        state.raw.push({ unparseable: buf.toString().slice(0, 120) });
        return;
      }

      // relay housekeeping events
      if (msg && typeof msg.event === "string") {
        state.events.push(msg.event);
        if (msg.event === "connected" || msg.event === "phone_connected") settle(msg.event);
        return;
      }

      // -- chat.js gate logic (verbatim intent) --
      if (msg.type === "message" && typeof msg.text === "string") {
        let parsed = null;
        try {
          parsed = JSON.parse(msg.text);
        } catch {
          /* plain text chat message */
        }
        if (parsed && parsed.yoyControl) {
          state.controls.push(parsed);
          if (parsed.type === "registered_ok") state.gate = "open";
          if (parsed.type === "token_rotated" && parsed.token) state.token = parsed.token;
          return;
        }
        state.raw.push(msg);
        return;
      }
      state.raw.push(msg);
    });

    ws.on("error", () => settle("error"));
    ws.on("close", () => {
      state.events.push("close");
      settle("close");
    });

    setTimeout(() => settle("timeout"), opts.joinTimeoutMs || 8000);
  });
}

function postRaw(token, body) {
  return fetch(SEND_BASE + token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(8000),
  }).then((r) => r.json().catch(() => ({})));
}

async function main() {
  const t0 = Date.now();
  console.log(`--- phone-roundtrip-e2e @ ${nowISO()} ---`);
  console.log(`WS   : ${WS_BASE}`);
  console.log(`SEND : ${SEND_BASE}`);
  console.log(`HEAD : ${child_process.execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim()}`);

  // -- T1 relay_reachable ---------------------------------------------------
  const room1 = await newRoom();
  const p1 = await spawnPhone(room1);
  const t1ok = !!p1.ws && p1.ws.readyState === WebSocket.OPEN;
  record(
    "T1",
    "relay_reachable",
    t1ok,
    t1ok
      ? `phone joined room ${room1.slice(0, 6)}... (via ${p1.joinedVia})`
      : `join failed: ${p1.error || p1.joinedVia}`,
  );

  // -- T2 dead_room_honest --------------------------------------------------
  const deadToken = deadRoom();
  const rawDead = await postRaw(deadToken, JSON.stringify({ type: "registered_ok", deviceId: "x" }));
  const deadRes = await deliverConfirmed(deadToken, { type: "registered_ok", deviceId: "x" }, "rig_dead", {
    attempts: 2,
    delayMs: 100,
  });
  const t2ok = rawDead.sent === 0 && deadRes.ok === false && deadRes.sent === 0;
  record(
    "T2",
    "dead_room_honest",
    t2ok,
    `relay HTTP-200 ${JSON.stringify(rawDead)}; deliverConfirmed -> ok=${deadRes.ok} sent=${deadRes.sent} (silent-200 bug is caught)`,
  );

  // -- T3 bare_post_dropped -------------------------------------------------
  // LIVE FINDING (2026-10-24, probe): the relay does NOT merely fail to tag a
  // bare control frame — it STRIPS the body. POST {type:'registered_ok'} answers
  // {"sent":1,"phones":1} and the phone receives {type:"message", text:""}.
  // So a bare control frame is a *silently successful, empty* chat bubble: the
  // relay counts it as delivered while the payload is gone. Asserting that.
  const room3 = await newRoom();
  const p3 = await spawnPhone(room3);
  await sleep(400);
  const bare = { type: "registered_ok", deviceId: "rig-bare", deviceName: "Rig Phone" };
  const bareRes = await postRaw(room3, JSON.stringify(bare));
  await sleep(800);
  const bareFrame = p3.state.raw.find((m) => m.type === "message");
  const bodyStripped = !!bareFrame && (typeof bareFrame.text !== "string" || bareFrame.text.trim() === "");
  const t3ok =
    bareRes.sent === 1 &&
    p3.state.gate === "closed" &&
    p3.state.controls.length === 0 &&
    !!bareFrame &&
    bodyStripped;
  record(
    "T3",
    "bare_post_dropped",
    t3ok,
    `relay said sent=${bareRes.sent} (counts as success) yet phone got type:"message" text=${JSON.stringify(bareFrame ? bareFrame.text : null)} -> body STRIPPED, gate="${p3.state.gate}"`,
  );

  // -- T4 envelope_understood ----------------------------------------------
  const room4 = await newRoom();
  const p4 = await spawnPhone(room4);
  await sleep(400);
  const envRes = await deliverConfirmed(
    room4,
    { type: "registered_ok", deviceId: "rig-env", deviceName: "Rig Phone" },
    "rig_registered_ok",
    { attempts: 4, delayMs: 200 },
  );
  await sleep(700);
  const t4ok = envRes.ok === true && envRes.sent >= 1 && p4.state.gate === "open";
  record(
    "T4",
    "envelope_understood",
    t4ok,
    `deliverConfirmed ok=${envRes.ok} sent=${envRes.sent}; phone gate="${p4.state.gate}", controls=${p4.state.controls.length}`,
  );

  // -- T5 rotation_passthrough ---------------------------------------------
  const room5 = await newRoom();
  const p5 = await spawnPhone(room5);
  await sleep(400);
  const rotPayload = controlEnvelope({ type: "token_rotated", token: room5, v: 2 });
  const rotRes = await deliverConfirmed(room5, rotPayload, "rig_token_rotated", { attempts: 4, delayMs: 200 });
  await sleep(700);
  const got = p5.state.controls.find((c) => c.type === "token_rotated");
  const sentIsString = typeof rotPayload === "string";
  const t5ok = rotRes.ok === true && !!got && got.token === room5 && sentIsString;
  record(
    "T5",
    "rotation_passthrough",
    t5ok,
    `string envelope used=${sentIsString}; delivered ok=${rotRes.ok} sent=${rotRes.sent}; phone parsed token_rotated=${!!got} (no double-wrap)`,
  );

  // -- T6 late_join_retry ---------------------------------------------------
  const room6 = await newRoom();
  const deliverPromise = deliverConfirmed(
    room6,
    { type: "registered_ok", deviceId: "rig-late", deviceName: "Late Phone" },
    "rig_late_join",
    { attempts: 6, delayMs: 500 },
  );
  await sleep(700); // phone is NOT in the room yet
  const p6 = await spawnPhone(room6);
  await sleep(300);
  const lateRes = await deliverPromise;
  await sleep(500);
  const t6ok = lateRes.ok === true && lateRes.sent >= 1 && p6.state.gate === "open";
  record(
    "T6",
    "late_join_retry",
    t6ok,
    `phone joined mid-retry (attempt ${lateRes.attempts}/6); ok=${lateRes.ok} sent=${lateRes.sent}, gate="${p6.state.gate}"`,
  );

  // -- summary -------------------------------------------------------------
  const failed = results.filter((r) => !r.pass);
  const evidence = {
    rig: "phone-roundtrip-e2e",
    version: 1,
    ranAt: nowISO(),
    durationMs: Date.now() - t0,
    wsBase: WS_BASE,
    sendBase: SEND_BASE,
    head: child_process.execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim(),
    verdict: failed.length === 0 ? "ALL PASS" : "FAILURES",
    passed: results.filter((r) => r.pass).length,
    total: results.length,
    cases: results,
  };

  console.log(`\n=== VERDICT: ${evidence.verdict} (${evidence.passed}/${evidence.total}) in ${evidence.durationMs}ms ===`);

  const jsonIdx = process.argv.indexOf("--json");
  if (jsonIdx > -1 && process.argv[jsonIdx + 1]) {
    require("fs").writeFileSync(process.argv[jsonIdx + 1], JSON.stringify(evidence, null, 2));
    console.log(`evidence -> ${process.argv[jsonIdx + 1]}`);
  }

  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => {
    for (const ws of phones) {
      try {
        ws.close();
      } catch {
        /* noop */
      }
    }
    process.exit(code);
  })
  .catch((e) => {
    console.error("RIG ERROR:", e && e.stack ? e.stack : e);
    process.exit(1);
  });
