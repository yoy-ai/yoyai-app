/**
 * r87 — relay.js receiveMessage family extraction (AME C85).
 *
 * Zone relay.js L1937-2333 @ pin 9cda8771 (397 lines / 18,410B): Smart-Merge
 * banner + receiveMessage / _isMessageSupplement / _commitMerge — byte-verbatim
 * into src/chatroom/relay-receivemessage-methods.js (applyReceiveMessageMethods
 * prototype mixin, C84 simple variant — pure this.* zone, zero closure captures,
 * zero in-zone requires). 6 documented transforms: 3 sig lines class-method
 * form -> proto.X = [async ]function(...), 3 method-closing "  }" -> "  };".
 * Module-scope dep: logger only (head L12 path unchanged from src/chatroom/).
 * External call site main.js:1183 chatroomRelay.receiveMessage("desktop") unchanged.
 * relay.js 161,661->143,385B / 3,239->2,844L.
 * 2026-11-14 debt-beat: G6 asserted only a require COUNT (2), so an in-zone
 * require left it green with its own name ("zero in-zone requires") false;
 * now bounded by MIXIN_SIG position. ZONE_SIG/MIXIN_SIG are single owners.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execSync } = require("child_process");
const { createHash } = require("crypto"); // r23 content pin (replaces byte+line count pins)
const { assertRelayHostGeometry } = require("./helpers/relay-host-geometry.js"); // single owner (relay geometry)
import { countMatches } from "../helpers/source-pin.js";
// Single owner for the two shapes that G2 (replay) and G6 (purity) both point at:
// G2 matched ZONE_SIG inline twice and G6 re-spelled the mixin head as a literal.
const ZONE_SIG = /^  (async )?([a-zA-Z_$][\w$]*)\((.*)\) \{$/; // class-method signature line inside the pinned zone
const MIXIN_SIG = "function applyReceiveMessageMethods(proto) {"; // mixin head = module scope ends here

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-receivemessage-methods.js");
const MAIN_F = path.join(REPO, "src/main.js");
const src = fs.readFileSync(RELAY_F, "utf8");
const srcWiring = src + fs.readFileSync(path.join(path.dirname(RELAY_F), "relay-apply-mixins.js"), "utf8");
const part = fs.readFileSync(PART_F, "utf8");

// [E2 USER-PREEMPT 2026-10-29] receiveMessage now carries ONE explicitly-scoped
// block (a human message preempts background runs). Purged for replay + geometry
// so the C85 extraction guarantee stays byte-exact; behaviour pinned by
// p3-53-user-preempt-background.test.js.
const E2_PREEMPT = /\n {4}\/\/ ── \[E2 USER-PREEMPT 2026-10-29\][\s\S]*?\n {4}\}\n/;
// [P3-67 2026-10-29] probe-exemption block (comment + _isAutomatedProbe const)
// purged, plus the !_isAutomatedProbe && clause — replay + geometry back to pin era.
const P3_67_BLOCK = /\n {4}\/\/ \[FIX 2026-10-29 BRIAN\/DAVID STOP-LOOP\][\s\S]*?(?=\n {4}const _looksLikeSupplement)/;
const P3_67_CLAUSE = / {6}!_isAutomatedProbe &&\n/;
// [2026-11-13 debt-beat] D-recv: empty catch on the smart-merge-notify
// broadcast got a bounded warn (silent-swallow class, d15 family). Collapsed
// back to the pin-era line for replay (E2/P3-67 precedent).
const D_RECV_LOG =
  "    } catch (_) {\n" +
  "      logger.warn(`[SmartMerge] smart-merge-notify broadcast failed: ${_.message}`);\n" +
  "    }";
// [2026-11-21 row257] Turn-scoped orphan drain (commit 7c0ff8a9b) wraps the
// pinned _commitMerge AFTER its definition — the method body itself stays
// byte-exact, so the gate is collapsed for replay + content hash (same
// sanctioned-drift precedent as E2/P3-67/D-recv). Behaviour is pinned by
// composer-note-queue-turn-scoped.test.js, not by this geometry guard.
const ROW257_DRAIN_GATE =
  /\n  \/\/ ── \[row257 TURN-SCOPED-MERGE 2026-11-21\][\s\S]*?\n    return _rawCommitMerge\.call\(this, channelName, originalMessageData, resolveFn\);\n  \};\n/;
// [2026-11-14 debt-beat] queue #4: part comment-scars retired (FIX banner
// reworded per #2361 prose precedent, 3 guard-word comments, header compressed
// + zone sha256 pin refreshed). Comment-only drift — collapsed back to pin-era
// text for replay + content hash (E2/P3-67/D-recv precedent).
const BEAT_1114_COLLAPSE = [
  [
    "/**\n" +
      " * relay-receivemessage-methods.js — receiveMessage family extracted from relay.js\n" +
      " * (C85; spec: HugoDay/AME/specs/c85-relay-receivemessage-family-split-spec.md).\n" +
      " * Zone relay.js L1937-2333 @ pin 9cda8771: receiveMessage / _isMessageSupplement /\n" +
      " * _commitMerge. Module-scope dep: logger only. Transforms (3 sig + 3 close)\n" +
      " * pinned byte-exact by r87 G2; content pin owned by r87 G5 — never duplicated here.\n" +
      " */\n",
    "/**\n" +
      " * relay-receivemessage-methods.js — receiveMessage family extracted from relay.js\n" +
      " * (AME C85; spec: HugoDay/AME/specs/c85-relay-receivemessage-family-split-spec.md).\n" +
      " *\n" +
      " * Zone relay.js L1937-2333 @ pin 9cda8771 (397 lines): Smart-Merge\n" +
      " * banner + 3 methods — receiveMessage (public inbound entrypoint; external\n" +
      " * callers: main.js desktop send path) / _isMessageSupplement / _commitMerge.\n" +
      " * Pure this.* family (28 distinct instance members; Smart-Merge state on\n" +
      " * this._pendingMergeBuffer / _mergeDebounceTimer / _mergeGeneration etc).\n" +
      " * Module-scope dep: logger only (head L12 path unchanged from src/chatroom/).\n" +
      " *\n" +
      " * Transforms (3 sig + 3 close) pinned byte-exact by r87 G2 — spec owned there.\n" +
      " * Zone sha256 (r23: byte pins red on sanctioned drift): afeca827… -> 8d5a5fdf87582ae1f0432d7f1b40fa500d0e8ef9ca680220d8cad3e8130e41c6 (439L, declared).\n" +
      " */\n",
  ],
  [
    "        this._rendererReady = true; // timeout path — proceed anyway\n",
    "        this._rendererReady = true; // timeout fallback — proceed anyway\n",
  ],
  [
    "    // Race check: if a smart-merge bumped the generation while this message\n",
    "    // Race guard: if a smart-merge bumped the generation while this message\n",
  ],
  [
    "    // block may still fire after abort; we prevent it overwriting\n",
    "    // block may still fire after abort; we guard against it overwriting\n",
  ],
  [
    "    // Fixed 2026-09-25 SMART-MERGE LIVE LEAK: the DCI [[INTERNAL-MEMORY-CONTEXT]]\n" +
      "    // block can land in the merge buffer / _currentMessageText and the unsanitised\n" +
      '    // _mergedText was echoed into the chatroom UI ("giant internal block glued on"\n' +
      "    // the message). Save-path (topic-manager / channel-methods) already strips\n" +
      "    // these markers; stripping per fragment BEFORE the join closes the last\n" +
      "    // live path.\n",
    "    // FIX (2026-09-25) — SMART-MERGE LIVE LEAK.\n" +
      "    // The DCI memory block ([[INTERNAL-MEMORY-CONTEXT]]…[[/…]]) is injected as a\n" +
      "    // separate user message per turn. If it ever lands in the merge buffer or in\n" +
      '    // _currentMessageText (e.g. a follow-up "please continue" arrives while the\n' +
      "    // run is active), the unsanitised _mergedText was echoed straight into the\n" +
      '    // chatroom UI — exactly the "message with a giant internal block glued on"\n' +
      "    // the boss kept seeing. Save-path (topic-manager / channel-methods) already\n" +
      "    // strips these markers; this closes the last LIVE path. Strip happens per\n" +
      "    // fragment BEFORE the join so no fragment can reintroduce the block.\n",
  ],
];
// [2026-11-23 19:05 re-pin repair, #4490 A5] "scope the abort kill window to the stopped turn" added 6 lines INSIDE
// _commitMerge: a 2-line rationale comment, the source tag + token stamp (_missionKillSource = "smart-merge",
// _missionKillToken bump), the token guard on the 5s fallback timer, and the source clear in that same timer.
// The method body was NOT restructured and nothing moved out of the part, so this is sanctioned in-method drift —
// collapsed back to pin-era text for replay + content hash exactly like E2 / P3-67 / D-recv / row257 above. The new
// behaviour is pinned by src/tests/unit/a5-abort-turn-scope.test.js (4 failed before, 5 passed after), not here.
const A5_4490_STAMP =
  /\n {4}\/\/ \[A5 FIX 2026-11-23\][\s\S]*?\n {4}const _mergeKillTok = \(this\._missionKillToken = \(this\._missionKillToken \|\| 0\) \+ 1\);/;
const A5_4490_TIMER_GUARD = /\n {6}if \(this\._missionKillToken !== _mergeKillTok\) return;/;
const A5_4490_TIMER_CLEAR = /\n {6}this\._missionKillSource = null;/;
// [2026-11-29 :302 T13-E, David] Intake-echo guard (fix/intake-echo-dedup-302): a 4-clause
// condition + 13-line comment + drop-return inserted INSIDE receiveMessage before the
// _looksLikeSupplement classification, plus a peek-only method appended to the userintake
// family. Method body structure NOT restructured, nothing moved out of the part — sanctioned
// in-method drift per the E2 / P3-67 / row257 / A5-4490 precedent, collapsed here so replay +
// content hash stay pin-era. New behaviour pinned by w1123b-intake-echo-merge-guard.test.js
// (3 failed red-first, 4 passed after the fix).
const E302_GUARD_BLOCK =
  /\n {4}\/\/ \[FIX 2026-11-29 :302 T13-E\] Intake-echo guard[\s\S]*?\n {4}return \{ success: true, duplicateDropped: true \};\n {4}\}\n/;
const partPurged = BEAT_1114_COLLAPSE.reduce((acc, [now, pinEra]) => acc.split(now).join(pinEra), part)
  .replace(E2_PREEMPT, "")
  .replace(P3_67_BLOCK, "")
  .replace(P3_67_CLAUSE, "")
  .replace(ROW257_DRAIN_GATE, "")
  .replace(A5_4490_STAMP, "")
  .replace(A5_4490_TIMER_GUARD, "")
  .replace(A5_4490_TIMER_CLEAR, "")
  .replace(E302_GUARD_BLOCK, "")
  .replace(D_RECV_LOG, "    } catch (_) {}");
const PIN = "9cda8771";
const ZONE_START = 1937,
  ZONE_BODY_END = 2333; // 1-based inclusive
const NAMES = ["receiveMessage", "_isMessageSupplement", "_commitMerge"];

describe("r87: relay.js receiveMessage family extraction (C85)", () => {
  test("G1: wiring uniqueness (require + apply exactly once each)", () => {
    expect((srcWiring.match(/require\("\.\/relay-receivemessage-methods"\)/g) || []).length).toBe(1);
    expect((srcWiring.match(/applyReceiveMessageMethods\(ChatroomRelay\.prototype\);/g) || []).length).toBe(1);
    const applyIdx = srcWiring.indexOf("applyReceiveMessageMethods(ChatroomRelay.prototype);");
    const autoloopIdx = srcWiring.indexOf("applyAutoLoopMethods(ChatroomRelay.prototype);");
    expect(applyIdx).toBeGreaterThan(autoloopIdx); // new apply follows the C84 tail-wiring block
    expect(part).toContain("module.exports = { applyReceiveMessageMethods };");
  });

  test("G2: git-pinned lineage replay — zone + 6 transforms === part body (byte-exact)", () => {
    const pinned = execSync(`git show ${PIN}:src/chatroom/relay.js`, { cwd: REPO, encoding: "utf8" });
    const pl = pinned.split("\n");
    // zone sanity @ pin
    expect(pl[ZONE_START - 1]).toContain("Smart Merge: Detect supplement messages");
    expect(pl[ZONE_BODY_END - 1]).toBe("  }"); // _commitMerge close is last zone line
    const sigIdx = new Map();
    NAMES.forEach((n) => sigIdx.set(n, -1));
    const closeSet = new Set();
    let methodOpen = null;
    for (let i = ZONE_START - 1; i < ZONE_BODY_END; i++) {
      const l = pl[i];
      const m = l.match(ZONE_SIG);
      if (m && NAMES.includes(m[2])) methodOpen = m[2];
      else if (l === "  }" && methodOpen) {
        closeSet.add(i);
        methodOpen = null;
      }
    }
    expect(closeSet.size).toBe(3);
    const expected = [];
    for (let i = ZONE_START - 1; i < ZONE_BODY_END; i++) {
      const l = pl[i];
      const m = l.match(ZONE_SIG);
      if (m && NAMES.includes(m[2])) {
        expected.push("  proto." + m[2] + " = " + (m[1] || "") + "function(" + m[3] + ") {");
      } else if (closeSet.has(i)) {
        expect(l).toBe("  }");
        expected.push("  };");
      } else {
        expected.push(l);
      }
    }
    expect(expected.length).toBe(397);
    const partLines = partPurged.split("\n"); // E2 preempt block purged (see E2_PREEMPT)
    // [2026-11-18 debt-beat] receiveMessage (CC 47) became a sequencer over named
    // single owners, so a whole-zone byte replay would veto EVERY sanctioned
    // complexity refactor of the entrypoint. The replay now covers the methods
    // that were not refactored (still byte-exact against the pin); receiveMessage
    // is pinned by G5's content hash and by G2b's delegation contract.
    const PINNED = ["_isMessageSupplement", "_commitMerge"];
    const starts = new Map();
    expected.forEach((l, i) => {
      const m = l.match(/^  proto\.([A-Za-z_$][\w$]*) = /);
      if (m && PINNED.includes(m[1])) starts.set(m[1], i);
    });
    expect([...starts.keys()].sort()).toEqual([...PINNED].sort());
    for (const n of PINNED) {
      const s0 = starts.get(n);
      const e0 = expected.indexOf("  };", s0 + 1);
      expect(e0).toBeGreaterThan(s0);
      const slice = expected.slice(s0, e0 + 1); // signature .. method close
      const at = partLines.indexOf(slice[0]);
      expect(at).toBeGreaterThan(0);
      for (let k = 0; k < slice.length; k++) expect(partLines[at + k]).toBe(slice[k]);
    }
  });

  test("G2b: receiveMessage is a sequencer over the single owners", () => {
    const a = part.indexOf("proto.receiveMessage = async function");
    const b = part.indexOf("proto._isMessageSupplement = function", a);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    const recv = part.slice(a, b);
    // one owner per mechanism, each invoked from the entrypoint
    for (const owner of [
      "_recvSenderGateOk",
      "_recvAwaitReady",
      "_recvPreemptBackground",
      "_recvBroadcastSupplement",
      "_recvScheduleMergeCommit",
      "_recvReleaseProcessingState",
    ]) {
      expect(recv).toContain("this." + owner + "(");
    }
    // and the inlined copies must be gone (the debt this row measured)
    expect(recv).not.toContain("D17_GATED_CHANNELS = ["); // static set no longer rebuilt per call
    expect(recv).not.toContain("this._processingByTopic.size > 0"); // state transfer extracted
    expect(recv).not.toContain("new Promise((_, reject)"); // readiness race extracted
  });

  test("G3: zero residual definitions + call sites unchanged", () => {
    for (const n of NAMES) {
      // head: no class-body definitions left
      expect(countMatches(src, new RegExp("^  (async )?" + n + "\\(", "m"))).toBe(0);
      // part: exactly one assignment each
      const re = new RegExp("proto\\." + n + " = (async )?function\\(", "g");
      expect(countMatches(part, re)).toBe(1);
    }
    // external entrypoint — C207 re-pin: send-message zone moved to
    // src/ipc/qa-nerve-zone-registration.js and chatroomRelay became a getter
    // closure (C190/C202 DI idiom): getChatroomRelay().receiveMessage(...)
    const qnzone = fs.readFileSync(path.join(REPO, "src/ipc/qa-nerve-zone-registration.js"), "utf8");
    expect(qnzone).toContain('await getChatroomRelay().receiveMessage("desktop", {');
    // in-family call wiring: _commitMerge invoked from the debounce + receiveMessage paths (moved with family)
    expect((part.match(/this\._commitMerge\(/g) || []).length).toBeGreaterThanOrEqual(1);
    expect((part.match(/this\._isMessageSupplement\(/g) || []).length).toBeGreaterThanOrEqual(1);
  });

  test("G4: runtime probe — mixin applies three functions; QA-gate, D17-gate, supplement + commitMerge semantics", () => {
    // Iron rule: runtime probes run as .cjs FILES (Node v24 `node -e` chokes — C83/C84 lesson)
    const probePath = path.join(os.tmpdir(), "r87-c85-receivemessage-probe.cjs");
    const probe = [
      'const assert = require("assert");',
      `const { applyReceiveMessageMethods } = require(${JSON.stringify(PART_F)});`,
      "(async () => { // C85: .cjs has no top-level await — wrap in async IIFE",
      "const fake = {};",
      "applyReceiveMessageMethods(fake);",
      'for (const n of ["receiveMessage","_isMessageSupplement","_commitMerge"]) assert.strictEqual(typeof fake[n], "function", n);',
      // supplement semantics (pure — no instance state touched)
      'assert.strictEqual(fake._isMessageSupplement("", 5000), false);',
      'assert.strictEqual(fake._isMessageSupplement("hello", 5000), true); // <60s always supplement',
      'assert.strictEqual(fake._isMessageSupplement("please also add a chart", 120000), true); // keyword',
      'assert.strictEqual(fake._isMessageSupplement("wait no, ignore that", 120000), true); // \\b pattern',
      'assert.strictEqual(fake._isMessageSupplement("x".repeat(200), 120000), false); // long, no signal',
      // E16 QA busy-gate: defers non-QA traffic while benchmark in flight
      "global.__qaRunInFlight = true;",
      'const gated = await fake.receiveMessage("desktop", { text: "hi" }); // async entrypoint — must await',
      "assert.strictEqual(gated.success, false);",
      "assert.strictEqual(gated.deferred, true);",
      'assert.strictEqual(typeof gated.error, "string");',
      // QA-routed traffic passes the gate (qaSelfChatVisiblePrompt) — proceeds into merge/topic logic
      "// (deep-path behaviour covered by family state machine below)",
      "global.__qaRunInFlight = false;",
      // D17 sender-gate: slack w/ configured allowlist must reject unauthorized sender
      'fake.config = { channels: { slack: { allowedIds: ["12345"] } } };',
      'const d17 = await fake.receiveMessage("slack", { text: "spam", userId: "999" });',
      "assert.strictEqual(d17, undefined); // gate is a plain early return (drop = undefined)",
      // D17 fail-closed: empty allowlist rejects everyone
      "fake.config = { channels: { slack: {} } };",
      'const d17b = await fake.receiveMessage("slack", { text: "spam", userId: "1" });',
      "assert.strictEqual(d17b, undefined); // fail-closed: empty allowlist drops all",
      // _commitMerge empty-buffer path runs original message through queue
      "const f2 = {};",
      "applyReceiveMessageMethods(f2);",
      "f2._pendingMergeBuffer = []; f2._mergeDebounceTimer = null; f2._messageQueueDepth = 0;",
      "f2._messageQueue = Promise.resolve();",
      'let processed = null; f2._processMessage = async (ch, md) => { processed = { ch, md }; return "OK"; };',
      'let resolved = "UNSET"; const done = f2._commitMerge("telegram", { text: "first" }, (r) => { resolved = r; });',
      "await done;",
      'assert.strictEqual(processed.md.text, "first");',
      'assert.strictEqual(resolved, "OK");',
      // idempotent re-apply
      "applyReceiveMessageMethods(f2);",
      'assert.strictEqual(typeof f2.receiveMessage, "function");',
      'console.log("PROBE_OK");',
      "})().catch((e) => { console.error(e); throw new Error('fatal guard: this test cannot run'); });",
    ].join("\n");
    fs.writeFileSync(probePath, probe);
    const out = execSync("node " + JSON.stringify(probePath), { encoding: "utf8", cwd: REPO }).trim();
    expect(out.includes("PROBE_OK")).toBe(true);
  });

  test("G5: relay.js geometry via single owner; part pinned by content hash", () => {
    assertRelayHostGeometry(RELAY_F, src.split("\n")); // single owner: helpers/relay-host-geometry.js - do NOT re-pin per-suite
    // r23: content pin. The deleted 19812B/420L pins duplicated G2's replay and drifted on comment-only edits.
    expect(createHash("sha256").update(partPurged, "utf8").digest("hex")).toBe(
      "882078b7ccddec35d7c0973cb9f93781f270498866a4ae7468683da388d48707",
    );
  });

  test("G6: part purity — TWO top-level requires (logger + electron), zero in-zone requires, no circular relay require", () => {
    const zoneAt = part.indexOf(MIXIN_SIG);
    expect(zoneAt).toBeGreaterThan(0); // the zone head G2 replays against must exist
    const requires = [...part.matchAll(/require\(([^)]*)\)/g)];
    expect(requires.map((r) => r[1])).toEqual(['"../runtime/logger"', '"electron"']);
    // "top-level" is a position, not a count: moving a require into a method kept
    // the total at 2 and this test green (mutation-proven), so assert the position.
    for (const r of requires) expect(r.index).toBeLessThan(zoneAt);
    expect(part).not.toContain('require("./relay'); // never re-require the host
  });

  test("G7: both files parse clean", () => {
    execSync("node --check " + JSON.stringify(RELAY_F), { stdio: "pipe" });
    execSync("node --check " + JSON.stringify(PART_F), { stdio: "pipe" });
  });
});
