/**
 * W-G15 regression: routineAgent.init() MUST receive the config object.
 *
 * Bug (fixed 2026-12-23): relay-runtime-controllers.js called
 *   routineAgent.init({ dataDir, executionFn, toolExecutor, ipcSend, telegramFn })
 * with NO config. RoutineAgent therefore kept `_config = null`, so
 * getBriefingSlots() read `_config?.proactive` → undefined → every slot landed
 * on `enabled: false`. The 60s tick was alive but logged:
 *   "[MorningBriefing] No slots enabled — 60s tick active"
 * and afternoon / evening briefings never fired after a restart even though
 * config.json had morningBriefing/afternoonBriefing/eveningBriefing enabled.
 *
 * Fix: pass `config: this.config` into the init() call.
 */
const fs = require("fs");
const path = require("path");

const CONTROLLERS = path.join(__dirname, "..", "..", "chatroom", "relay-runtime-controllers.js");

function routineAgentInitBlock() {
  const src = fs.readFileSync(CONTROLLERS, "utf8");
  const start = src.indexOf("routineAgent.init({");
  if (start === -1) throw new Error("routineAgent.init( call not found in relay-runtime-controllers.js");
  // Take a generous slice from the call site; the object literal closes quickly.
  return src.slice(start, start + 900);
}

describe("W-G15 briefing init passes config", () => {
  test("routineAgent.init() receives the config object", () => {
    const block = routineAgentInitBlock();
    expect(block).toMatch(/config\s*:\s*this\.config/);
  });

  test("init() still wires the runtime deps it needs", () => {
    const block = routineAgentInitBlock();
    expect(block).toMatch(/dataDir/);
    expect(block).toMatch(/executionFn/);
    expect(block).toMatch(/toolExecutor/);
  });

  test("getBriefingSlots() reads _config.proactive slot keys", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "..", "runtime", "routine-agent", "morning-briefing.js"),
      "utf8",
    );
    expect(src).toContain('cfgKey: "morningBriefing"');
    expect(src).toContain('cfgKey: "afternoonBriefing"');
    expect(src).toContain('cfgKey: "eveningBriefing"');
    // The slots are read off _config.proactive — proof that a null _config
    // silently disables every slot.
    expect(src).toMatch(/const p = _config\?\.proactive \|\| \{\};/);
  });
});
