// r89 — relay.js runtime-controllers band extraction guards (AME C87, HugoDay 2026-10-20)
// Zone: init() L457-765 @ b8f77981 (309L/16,009B) — TaskScheduler + routineAgent
// bridge, AutoLoopController, RefineLoop, SmartRouter, APIHealthMonitor +
// model-availability probe. Extracted as factory
// wireRuntimeControllers.call(this, config, dataDir) (C86 lineage) — wiring
// statements, not class methods. Guards follow code: C50/C85/C86 doctrine.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { createHash } = require("crypto");
const { assertRelayHostGeometry } = require("./helpers/relay-host-geometry.js"); // single owner (relay.js geometry) — 2026-11-15: #2962 drift exposed leftover duplicate pins here

const REPO = path.join(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-runtime-controllers.js");
const BAK = path.join(REPO, "backups/relay.js.pre-controllers-split-20261020.bak");
// [2026-12-13 stale-baseline gate] same rule as the band guards: a .bak older than the
// source it pins is a stale one-shot snapshot (backups/ is gitignored), not a baseline.
const BAK_FRESH = fs.existsSync(BAK) && fs.statSync(BAK).mtimeMs >= fs.statSync(RELAY_F).mtimeMs;
const PIN_F = path.join(__dirname, "__pins__/r89-runtime-controllers-part.json"); // digest pin (byte-pin retired 2026-11-19)
const relay = fs.readFileSync(RELAY_F, "utf8");
const part = fs.readFileSync(PART_F, "utf8");
const rLines = relay.split("\n");
const pLines = part.split("\n");
const INIT_F = path.join(REPO, "src/chatroom/relay-init-wiring.js"); // AME C485: C86/C87 call sites live here now
const initSrc = fs.readFileSync(INIT_F, "utf8");
const iLines = initSrc.split("\n");

// Single owner for "must be absent" sweeps (G3 zone symbols, G7 init-local leakage): was 2 hand-copied loops.
const expectAbsent = (subject, names) => {
  for (const name of names) expect(subject).not.toContain(name);
};
// Single owners for the generated G4 probe assertions: "wired" + "method exists" (was 9 hand-copied lines).
const assertWired = (keys) => keys.map((k) => `assert.ok(fake.${k}, "${k} wired");`);
const assertSurface = (paths) => paths.map((p) => `assert.strictEqual(typeof fake.${p}, "function");`);

describe("r89: relay.js runtime-controllers extraction (C87)", () => {
  test("G1: wiring uniqueness — exactly one require + one .call(this, config, dataDir)", () => {
    expect(relay.split('require("./relay-runtime-controllers")').length - 1).toBe(0); // C485: require moved to relay-init-wiring.js
    expect(initSrc.split('require("./relay-runtime-controllers")').length - 1).toBe(1);
    expect((relay + initSrc).split("wireRuntimeControllers.call(this, config, dataDir);").length - 1).toBe(1); // C485: cross-file exactly-once
    expect(part).toContain("function wireRuntimeControllers(config, dataDir) {");
    expect(part).toContain("module.exports = { wireRuntimeControllers };");
  });

  test("G2: part body sha256 pin — byte identity enforced in CI (no local backup needed)", () => {
    // [2026-11-19 debt beat: byte-pin -> sha256] The previous G2 compared the part body
    // against backups/relay.js.pre-controllers-split-20261020.bak. backups/ is gitignored
    // (.gitignore:18), so the guard `if (!fs.existsSync(BAK)) return;` short-circuited and
    // this test reported PASS while asserting nothing — dead in every CI run and every
    // fresh clone. The certified body is now pinned by digest: no local artefact required,
    // and any later drift re-reds. The lineage replay survives below as G2b, where a
    // missing backup is a SKIP (visible) instead of a silent pass.
    const pin = JSON.parse(fs.readFileSync(PIN_F, "utf8"));
    const partRaw = fs.readFileSync(PART_F);
    expect(require("crypto").createHash("sha256").update(partRaw).digest("hex")).toBe(pin.sha256);
    expect(partRaw.length).toBe(pin.bytes);
    expect(pLines.length - 1).toBe(pin.lines);
  });

  // Local-only lineage check: needs backups/, which is gitignored — absence is a SKIP.
  const g2b = BAK_FRESH ? test : test.skip;

  g2b("G2: local lineage replay — backup zone dedented 4 === part body, byte-exact", () => {
    if (!BAK_FRESH) return; // backups gitignored — local-only lineage
    const bakLines = fs.readFileSync(BAK, "utf8").split("\n");
    expect(Buffer.byteLength(bakLines.join("\n"))).toBe(119357); // backup pinned to C86 geometry
    const zone = bakLines.slice(456, 765); // L457..L765
    expect(zone.length).toBe(309);
    expect(zone[0]).toContain("// Wave 11: Initialize Task Scheduler");
    expect(zone[308]).toBe("      }");
    const dedented = zone.map((l) => (l.trim() === "" ? "" : l.slice(4)));
    const startIdx = pLines.indexOf(dedented[0]);
    expect(startIdx).toBeGreaterThan(0);
    // [2026-10-31 C465 re-pin] naive byte-verbatim loop broke on teammate deltas.
    // Lineage is now startIdx-walk + pinned-delta splice (r109 precedent): the
    // part body = dedented zone + 4 pinned teammate deltas (D4: 2026-11-12), applied
    // in DESCENDING dedented coordinates so indices stay valid:
    //   D1 fuse-loop executor wiring      @ afterDed 9   (+11L, aeac8b19 family)
    //   D2 reboot-stampede jittered boot-resume @ afterDed 121-123 (−2L/+14L)
    //   D3 factory close + module.exports @ afterDed 309 (+4L tail)
    //   D4 morning-briefing config+executionFn swap @ afterDed 82 (−1L/+2L, 27d544c13)
    // Byte-exact reconstruction verified against the live part file at C465.
    const D_FUSE = [
      "      // [FIX 2026-10-29 Hugo fuse-loop] The temp scheduler bet on being replaced",
      "      // by routineAgent._scheduler, but when routineAgent.init is skipped",
      "      // (dataDir not yet resolvable at this point) the swap below never runs and",
      "      // this instance stays relay.scheduler FOREVER — unwired. Its store-watch",
      "      // then re-arms externally-added tasks (watchdog/AME store writes) and fires",
      "      // them with NO executionFn: recurring [fuse] tasks fell back to notifyFn",
      "      // reminders every interval and NEVER executed (Hugo: 24 warning fires,",
      "      // 90-minute reminder loop, 2026-10-29). Wire the executor from birth — the",
      "      // closure resolves this._executeScheduledTask at fire time, and the swap",
      "      // below still stops this instance when the real singleton takes over.",
      "      executionFn: async (task) => this._executeScheduledTask(task),",
    ];
    const D_STAMPEDE = [
      "          // [FIX 2026-10-29 Mini2 reboot-stampede] After a machine restart both",
      "          // agents on the box resume their AME chains in the same second; two",
      "          // parallel mission lanes hit the SAME provider key at once and burst",
      '          // 429 ("Rate limit reached") — the user\'s first post-reboot message',
      '          // died as an empty bubble (Boss: "Fay/Eric completely unresponsive",',
      "          // 13:24). Stagger boot-resume by a per-instance jitter so co-located",
      "          // agents re-enter at different seconds.",
      "          const _resumeDelay = 15000 + Math.floor(Math.random() * 45000); // 15–60s",
      "          setTimeout(() => {",
      "            try {",
      "              const kicked = routineAgent.resumeMissions();",
      "              if (kicked && kicked.length) logger.debug(\`[AME] Boot-resumed \${kicked.length} active mission(s) (jittered +\${_resumeDelay}ms)\`);",
      '            } catch (_rm) { logger.debug("[AME] Boot-resume after jitter failed (non-fatal):", _rm && _rm.message); }',
      "          }, _resumeDelay);",
    ];
    const D_TAIL = ["}", "", "module.exports = { wireRuntimeControllers };", ""];
    const body = dedented.slice();
    body.splice(309, 0, ...D_TAIL); // D3: factory close + export (append)
    body.splice(123, 0, ...D_STAMPEDE); // D2: jittered boot-resume block
    body.splice(121, 2); // D2: inline resumeMissions rewritten by stampede block
    body.splice(
      83,
      0,
      "            config: this.config,",
      "            executionFn: async (task) => this._executeScheduledTask(task),",
    ); // D4a: morning-briefing takes config+executionFn now
    body.splice(82, 1); // D4b: toolExecutor arg retired (27d544c13; G5 re-pinned 11-12, G2 now follows)
    body.splice(9, 0, ...D_FUSE); // D1: fuse-loop executor wiring
    expect(pLines.slice(startIdx, startIdx + body.length)).toEqual(body); // byte-verbatim via pinned deltas
    expect(pLines[startIdx + body.length - 4]).toBe("}"); // D_TAIL[0]: factory close
    expect(pLines[startIdx - 1]).toBe("function wireRuntimeControllers(config, dataDir) {");
  });

  test("G3: zero residual — zone banners/symbols absent from relay.js, call site + rhythm intact", () => {
    expectAbsent(relay, [
      "Wave 11: Initialize Task Scheduler",
      "AutoLoopController",
      "RefineLoop",
      "APIHealthMonitor",
      "scheduleModelAvailabilityProbe",
      "Notification bridge wired",
      "Boot-resumed",
    ]);
    expect(initSrc).toContain("[AME C87] Runtime controller wiring band"); // C485: banner moved with band
    const i = iLines.findIndex((l) => l.includes("wireRuntimeControllers.call(this, config, dataDir);"));
    expect(i).toBe(451); // [re-pin 2026-11-24 14:21, security:approval-key-write-read-drift MERGED, delta MEASURED not computed] -1L vs main (452): same cause as r88 — the inline _trustScopeKey rewrite collapsed the command/browser/mcp/file scope branches into the shared _canonicalArgsKey() closure, moving this call site up one line in relay-init-wiring.js (net 661->660). Measured by running this suite on the merged tree and reading "expected 451 to be 452". Nothing removed from relay-runtime-controllers.js (G2 sha pin + G5 geometry unchanged). Rhythm i-1 / i+1 / i+2 re-verified at the new index. Was 452 (main #4591 pin). // [re-pin 2026-11-24 13:52, Charles fleet beat — MAIN WAS RED] TWO undeclared deltas closed: (a) +14L #4565 (08137c3db) hoisted _browserScoped + _isScopeRequiredTool above both call sites without a re-pin (10:30 re-pin stopped at #4555) — r89 failed on origin/main at 772fcd445 (451); (b) +1L this commit scopes read_file_chunk. NEW wiring only, nothing removed from relay-runtime-controllers.js. Rhythm re-verified: i-1 lineage line, i+1 blank separator, i+2 DCI-Pure banner — unchanged. Was 437. the same one-line fix that scoped read_file_chunk by path (it was missing from _FILE_SCOPED_TOOLS, so "Always Allow" granted every file). NEW wiring only; nothing removed from relay-runtime-controllers.js. Rhythm re-verified: i-1 lineage line, i+1 blank separator, i+2 DCI-Pure banner — unchanged. Was 437. // [re-pin 2026-11-24 10:30, #4551/#4553/#4555] +131L above the C87 call site without following this guard: the approval-scope security wave (3f86fd8ac +53/-4, 3df87298a +33, b0799548b +49; net +131) added the scoped trust-key helpers/lookups to relay-init-wiring.js, all above both call sites. Classified via git show: NEW wiring only — no counterpart lines left relay-runtime-controllers.js (G2 sha pin + G5 size green) and G3's zero-residual symbol list still passes. Rhythm re-verified at the new index: i-1 lineage line, i+1 blank separator, i+2 DCI-Pure banner — unchanged. Was 306. // [re-pin 2026-11-23 18:55, #4480] +26L above the C87 call site without following this guard: fix(relay) "'Always Allow' took effect only after restart (stale in-memory approvedTools)" added the _freshApprovedTools() owner (+28/-2 net +26) above both the C86 and C87 call sites. All NEW wiring; no lines removed from relay-runtime-controllers.js (G2 sha pin + G5 size 16,338B both green — no residue). Rhythm re-verified at the new index: i-1 lineage line, i+1 blank separator, i+2 DCI-Pure banner — unchanged. Was 280. // [re-pin 2026-11-22 06:1x full-suite beat] #4315 (192aeaf8a, debt 31.1 pending-sdk-config) landed +11L above the C87 call site without following this guard: +1L module-top require takeAndApplyPendingSdkConfig, +10L pending-apply block after the C86 call site (which sits above this one). All NEW wiring; no lines removed from relay-runtime-controllers.js (G2 sha pin + G5 geometry both green, no residue found by G3 banners). Rhythm asserts (i-1/i+1/i+2) unchanged and verified. Was 269. // [re-pin 2026-11-20 08:09 debt beat] d1681fe6f (w1110 lane-a: 11 true-silent catches -> noteOnce single owner) landed +2L above the call site (once-log require + _nonFatal owner comment block); guard not followed at merge — stale-pin repair per #3880 precedent; second same-mode miss at this pin after #3862. Was 267. // [re-pin 2026-11-18 debt beat] #3862 (w1116 last empty catch -> bounded once-only log, 987402269) added 12L above the call site and the guard was not followed at merge — stale-pin repair per #3880 precedent. Was 255. // [HITL FIX 2026-11-18 port of window #790] +39L: _loadConfigForApproval phantom-read fix + modal warn trail before call site. Was 216. // [debt beat 2026-11-17 13:36] -2L: midnight-brief wiring catch routed to _nonFatal owner above this call site. Was 218. // [row L333 2026-11-17] +1L: chatroom-fs require added at module top; call-site rhythm (i-1/i+1/i+2 asserts) unchanged // [C970 re-pin 2026-11-12] 27d544c13 morning-briefing scheduler wiring landed +15L above this call site; guard not followed at merge. Was 202 (L203). [C485 re-base from relay.js L466]
    expect(iLines[i - 1]).toContain("byte-verbatim body). Lineage: C86 factory.");
    expect(iLines[i + 1]).toBe(""); // blank separator
    expect(iLines[i + 2]).toContain("// Memory System: DCI Pure is the only memory system.");
    // outside consumers of the five controllers stay in head (behaviour pins)
    expect(relay).toContain("this.healthMonitor = null;");
    // C491: abort-band consumers (autoLoop fan-out) moved to relay-mission-methods.js mixin
    const missionSrc = fs.readFileSync(path.join(__dirname, "../../chatroom/relay-mission-methods.js"), "utf8");
    expect(missionSrc).toContain("if (this.autoLoop) {");
    expect(missionSrc).toContain("this.autoLoop.abortAll();");
    expect(relay).toContain("this.smartRouter.resolve(");
  });

  test("G4: runtime contract — factory wires five controllers + routineAgent bridge (subprocess probe)", () => {
    // Iron rule: runtime probes run as .cjs FILES in a subprocess (Node v24
    // node -e chokes — C83/C86 lesson). Controllers spawn real timers
    // (TaskScheduler store-watch, healthMonitor poll, SmartRouter recheck)
    // so the probe cleans up explicitly and process.exit(0) kills the rest.
    const probePath = path.join(require("os").tmpdir(), "r87-controllers-probe.cjs");
    // [2026-11-22] autoLoop removed with deep_work: the band now wires four controllers.
    const CONTROLLERS = ["scheduler", "refineLoop", "smartRouter", "healthMonitor"];
    const SURFACE = ["scheduler.start", "scheduler.stop", "smartRouter.resolve", "healthMonitor.stop"];
    const probe = [
      'const assert = require("assert");',
      "const { wireRuntimeControllers } = require(" + JSON.stringify(PART_F) + ");",
      "const fake = {",
      '  messageHandlers: new Map([["desktop", () => {}]]),',
      "  broadcastToDesktop: () => {},",
      "  _notifyDesktop: () => {},",
      "  config: { apiKeys: [] },",
      "};",
      'wireRuntimeControllers.call(fake, fake.config, "/tmp");',
      ...assertWired(CONTROLLERS),
      ...assertSurface(SURFACE),
      "const { routineAgent } = require(" + JSON.stringify(path.join(REPO, "src/runtime/routine-agent")) + ");",
      'assert.strictEqual(typeof routineAgent._ipcSend, "function", "routineAgent bridge wired");',
      'assert.strictEqual(typeof routineAgent._telegramFn, "function", "telegram bridge wired");',
      "// cleanup spawned timers, then hard-exit (SmartRouter recheck etc.)",
      'try { fake.scheduler.stop(); } catch (_e) { console.error("probe scheduler.stop:", _e && _e.message); }',
      'try { fake.healthMonitor.stop(); } catch (_e) { console.error("probe healthMonitor.stop:", _e && _e.message); }',
      "// re-entry must not throw (wiring is one-shot by design; timers die with exit)",
      'wireRuntimeControllers.call(fake, fake.config, "/tmp");',
      'console.log("PROBE_OK");',
      "process.exit(0);",
    ].join("\n");
    fs.writeFileSync(probePath, probe);
    const out = execSync("node " + JSON.stringify(probePath), { encoding: "utf8", timeout: 30000 });
    expect(out).toContain("PROBE_OK"); // controllers log to stdout — match, not equal
  });

  test("G5: geometry exact — relay.js via single owner; part 17,170B/322L", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite (38,319B/759L hardcoded pins deleted 2026-11-15)
    expect(fs.statSync(PART_F).size).toBe(17461); // [2026-12-23] +291B: pass config into routineAgent.init() so afternoon/evening briefing slots load (was 17170) // [2026-12-09] +832B: parked-key background-probe wiring (Boss directive) //  [2026-11-22] -2715B: _wireAutoLoopController band deleted with deep_work (was 19053) // [re-pin 2026-11-18 debt beat] CC34 row: 308-line wireRuntimeControllers -> thin orchestrator + 5 single-owner band helpers (_wireSchedulerAndRoutineAgent/_wireAutoLoopController/_wireRefineLoop/_wireSmartRouter/_wireHealthMonitor), bodies relocated byte-verbatim (asserted unique), +1237B. Was 17816. // [2026-11-16 debt row 6 re-pin] logCaught default level "debug"->"warn" (1B) + 6-line scar comment (+436B) = +437B, declared. Was 17379 ([C970 re-pin 2026-11-12] 27d544c13 morning-briefing config+executionFn swap, +59B/+1L; itself was 17601 P3-71, 2026-10-29).
    expect(pLines.length - 1).toBe(325); // [2026-12-23] +3L: same fix (was 322) // [2026-12-09] +14L: same wiring block //  [2026-11-22] -64L: same deletion (was 373) // [re-pin 2026-11-18 debt beat] +23L = orchestrator scaffold + 5 helper headers/closers (band bodies verbatim, 0 logic lines added). Was 350. // [2026-11-16 debt row 6 re-pin] +6L scar comment, no logic lines added. Was 344 ([C970 re-pin 2026-11-12] +1L morning-briefing; itself was 352 P3-70, 2026-10-29).
  });

  test("G6: part purity — 3 top-level requires, lazy in-zone requires resolve from src/chatroom/", () => {
    const topReq = part.match(/^const .* = require\([^)]*\);$/gm) || [];
    expect(topReq.length).toBe(2); // [2026-11-22] setDeepWorkTrigger require left with the AutoLoop band
    expect(part).toContain('const { BrowserWindow } = require("electron");');
    expect(part).toContain('const logger = require("../runtime/logger");');
    for (const m of part.matchAll(/require\("(\.[^"]*)"\)/g)) {
      const p = m[1];
      const resolved = path.join(path.dirname(PART_F), p);
      const base = resolved.replace(/\.(js|cjs|mjs|json)$/, "");
      expect(
        [resolved, base + ".js", base + ".cjs", base + ".mjs", base + ".json", path.join(resolved, "index.js")].some(
          fs.existsSync,
        ),
      ).toBe(true);
    }
  });

  test("G7: dual node --check + init-local leakage ban + zero-await band pin", () => {
    for (const f of ["src/chatroom/relay.js", "src/chatroom/relay-runtime-controllers.js"])
      execSync(`node --check ${f}`, { cwd: REPO, stdio: "pipe" });
    expectAbsent(part, ["configHasLocalModel", "configHasCloudModel", "_loadConfigForApproval", "configOrOptions"]); // init() locals must NOT leak into part
    expect(initSrc).toContain("const configHasLocalModel"); // C485: init-local moved to relay-init-wiring.js
    expect((part.match(/\bawait\b/g) || []).length).toBe(0); // wiring band is synchronous (recon3 fact pin)
  });
});
