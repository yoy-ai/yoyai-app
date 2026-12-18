// [Lane B b39] web-browser-agent-session loadCheckpoint silent-catch pins.
// A corrupt checkpoint used to return null silently = agent session memory
// wiped with zero signal (torn-ledger family, cf. b2 runtime-bridge).
// Fix: counter + warn-once, fail-open semantics UNCHANGED (still null).
// Hermetic extract-eval (module registers process handlers on require —
// same precedent as wbb-agent-reaper-unref-pins: never load the module).

const fs = require("fs");
const path = require("path");

// [C931 re-pin] #1698 sweep renamed counters to the __laneBCounters()
// convention (fail-open/warn-once semantics UNCHANGED). Path is unchanged.
const SRC = fs.readFileSync(path.join(__dirname, "../../tools/web-browser-agent-session.js"), "utf8");

// [2026-11-14] slice must carry the trail owner loadCheckpoint now uses.
const blockMatch = SRC.match(/const _reaperFaults[\s\S]*?return null;\n\}/);

function makeLoader(fsStub, checkpointFile) {
  const warnings = [];
  const fakeConsole = { warn: (...a) => warnings.push(a.join(" ")) };
  const factory = new Function(
    "_fs",
    "CHECKPOINT_FILE",
    "console",
    // slice's own CHECKPOINT_FILE const would redeclare this factory's param
    blockMatch[0].replace(/^const CHECKPOINT_FILE[^\n]*\n/m, "") +
      "\nreturn { loadCheckpoint, __laneBCounters: () => ({ checkpointErrors: _laneBCheckpointErrors }) };",
  );
  return { ...factory(fsStub, checkpointFile, fakeConsole), warnings };
}

describe("[Lane B b39] loadCheckpoint corrupt-checkpoint visibility", () => {
  test("SC-1: source contract — counter name matches audit COUNTER_NAME_RE", () => {
    expect(SRC).toMatch(/_laneBCheckpointErrors/);
    expect(SRC).toMatch(/checkpoint read\/parse failed/);
    expect(SRC).toMatch(/__laneBCounters: \(\) => \(\{/);
  });

  test("SC-2: corrupt checkpoint STILL returns null (fail-open pinned)", () => {
    const l = makeLoader({ existsSync: () => true, readFileSync: () => "{torn json" }, "/tmp/nope.json");
    expect(l.loadCheckpoint()).toBe(null);
  });

  test("SC-3: corrupt twice → counter 2, warn EXACTLY once (warn-once)", () => {
    const l = makeLoader({ existsSync: () => true, readFileSync: () => "{torn json" }, "/tmp/nope.json");
    l.loadCheckpoint();
    l.loadCheckpoint();
    expect(l.__laneBCounters().checkpointErrors).toBe(2);
    expect(l.warnings.length).toBe(1);
    expect(l.warnings[0]).toContain("checkpoint read/parse failed");
  });

  test("SC-4: healthy checkpoint parses through, zero warn (no visibility tax)", () => {
    const l = makeLoader(
      { existsSync: () => true, readFileSync: () => JSON.stringify({ url: "https://x" }) },
      "/tmp/nope.json",
    );
    expect(l.loadCheckpoint()).toEqual({ url: "https://x" });
    expect(l.warnings.length).toBe(0);
    expect(l.__laneBCounters().checkpointErrors).toBe(0);
  });

  test("SC-5: missing checkpoint → null, no counter, no warn (no false alarm)", () => {
    const l = makeLoader(
      {
        existsSync: () => false,
        readFileSync: () => {
          throw new Error("nope");
        },
      },
      "/tmp/nope.json",
    );
    expect(l.loadCheckpoint()).toBe(null);
    expect(l.__laneBCounters().checkpointErrors).toBe(0);
    expect(l.warnings.length).toBe(0);
  });
});
