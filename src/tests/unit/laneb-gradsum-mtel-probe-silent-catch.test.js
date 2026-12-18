/**
 * [LaneB 2026-11-09 batch 16] Pin tests — graduated-summarizer + memory-telemetry
 * + model-availability-probe silent catches (3 sites, half-signal SILENT family).
 *
 * Convention: batch-14/15 CJS require-cache seams, no vi.mock.
 *   T1  gs :63   acoCalculateBudget throws -> counter + warn-once, conservative
 *               0.6 estimate applies (fail-open UNCHANGED, exact zone limits pinned)
 *   T2  gs      second failure -> counter 2, warn still exactly once
 *   T3  gs      healthy ACO path -> zero counters, zero warns (no visibility tax)
 *   T4  mtl :283 probe throws -> stale verdict + error surfaced, counter + warn-once
 *   T5  map :170 provider scan throws -> {error} recorded as before, counter + warn-once
 *   T6  map/multi both modules healthy -> zero counters, zero warns
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = Module.createRequire(import.meta.url);
const gsPath = path.resolve(__dirname, "../../runtime/sdk/graduated-summarizer.js");
const acoPath = path.resolve(__dirname, "../../runtime/sdk/aco.js");
const rtLoggerPath = path.resolve(__dirname, "../../runtime/logger.js");
const mtlPath = path.resolve(__dirname, "../../runtime/sdk/memory/memory-telemetry.js");
const mapPath = path.resolve(__dirname, "../../runtime/sdk/model-availability-probe.js");

function freshModule(p) {
  delete require.cache[require.resolve(p)];
  return require(p);
}
function tmpDataDir() {
  const fs = require("node:fs");
  const os = require("node:os");
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-b16-"));
  fs.mkdirSync(path.join(d, "system"), { recursive: true });
  return d;
}

function stubModule(spec, exportsObj) {
  const resolved = require.resolve(spec);
  const prev = require.cache[resolved];
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj };
  return () => {
    if (prev) require.cache[resolved] = prev;
    else delete require.cache[resolved];
  };
}

describe("LaneB batch16 gradsum/mtel/probe silent catches", () => {
  let restores = [];
  const warns = [];
  beforeEach(() => {
    restores = [];
    warns.length = 0;
  });
  afterEach(() => {
    restores.forEach((r) => r());
    restores = [];
  });

  it("T1 gs:63 ACO budget throw -> counter + warn-once + conservative 0.6 estimate (fail-open pinned)", () => {
    restores.push(
      stubModule(acoPath, {
        calculateBudget: () => {
          throw new Error("aco boom");
        },
      }),
    );
    restores.push(
      stubModule(rtLoggerPath, { warn: (m) => warns.push(m), debug: () => {}, info: () => {}, error: () => {} }),
    );
    const gs = freshModule(gsPath);
    const zones = gs.__calculateAdaptiveZones(100000, "balanced");
    // [2026-11-11 re-anchor] V6 P0-4 (same-day evolution): TOKENS_PER_MESSAGE
    // is now the MEASURED 310 (449 real msgs: p50=97, p90=810, mean=310), not
    // the old 1.5x-overestimate 500. Fallback path math:
    // 100000 * 0.75 * 0.6 = 45000 tokens / 310 = 145 msgs → zones 36/72/123.
    // [2026-12-05] fallback utilisation is no longer the literal 0.75: it comes from
    // acoResolveProfile(tier).targetUtilization, and with no resolvable profile the safe literal is 0.55.
    // 100000 * 0.55 * 0.6 = 33000 / 310 = 106 msgs -> 26/53/90. The invariant is 'fail-open still sizes
    // conservatively', not the old number.
    expect(zones.FULL_LIMIT).toBe(26);
    expect(zones.CONDENSED_LIMIT).toBe(53);
    expect(zones.SUMMARY_LIMIT).toBe(90);
    const st = gs.__laneBAcoBudgetState();
    expect(st.fallbacks).toBe(1);
    expect(st.warned).toBe(true);
    expect(warns.filter((w) => String(w).includes("ACO budget calc failed")).length).toBe(1);
  });

  it("T2 gs: warn fires exactly once across repeated failures", () => {
    restores.push(
      stubModule(acoPath, {
        calculateBudget: () => {
          throw new Error("aco boom 2");
        },
      }),
    );
    restores.push(
      stubModule(rtLoggerPath, { warn: (m) => warns.push(m), debug: () => {}, info: () => {}, error: () => {} }),
    );
    const gs = freshModule(gsPath);
    gs.__calculateAdaptiveZones(50000, "light");
    gs.__calculateAdaptiveZones(50000, "heavy");
    expect(gs.__laneBAcoBudgetState().fallbacks).toBe(2);
    expect(warns.filter((w) => String(w).includes("ACO budget calc failed")).length).toBe(1);
  });

  it("T3 gs: healthy ACO path -> zero visibility tax", () => {
    restores.push(
      stubModule(rtLoggerPath, { warn: (m) => warns.push(m), debug: () => {}, info: () => {}, error: () => {} }),
    );
    const gs = freshModule(gsPath);
    const zones = gs.__calculateAdaptiveZones(100000, "balanced");
    expect(zones.FULL_LIMIT).toBeGreaterThan(0);
    const st = gs.__laneBAcoBudgetState();
    expect(st.fallbacks).toBe(0);
    expect(st.warned).toBe(false);
    expect(warns.length).toBe(0);
  });

  it("T4 mtl:283 probe throw -> stale verdict + error surfaced, counter + warn-once (fail-open pinned)", async () => {
    const origWarn = console.warn;
    console.warn = (m) => warns.push(m);
    try {
      const mtl = freshModule(mtlPath);
      const t = mtl.collect({
        probeImpl: () => {
          throw new Error("probe dead");
        },
      });
      expect(t.health.ok).toBe(false);
      expect(t.health.verdict).toBe("stale");
      expect(t.health.error).toBe("probe dead");
      mtl.collect({
        probeImpl: () => {
          throw new Error("probe dead 2");
        },
      });
      const st = mtl.__laneBTelemetryState();
      expect(st.probeFailures).toBe(2);
      expect(st.warned).toBe(true);
      expect(warns.filter((w) => String(w).includes("Health probe failed")).length).toBe(1);
    } finally {
      console.warn = origWarn;
    }
  });

  it("T5 map:170 provider scan throw -> {error} recorded as before, counter + warn-once (fail-open pinned)", async () => {
    const map = freshModule(mapPath);
    const logWarns = [];
    const mk = async () =>
      map.runModelAvailabilityProbe({
        apiKeys: [{ provider: "zai", key: "k" }],
        dataDir: tmpDataDir(),
        force: true,
        fetchImpl: async () => {
          throw new Error("scan boom");
        },
        getDeclaredIds: () => [],
        log: { warn: (m) => logWarns.push(m), debug: () => {} },
      });
    const r1 = await mk();
    expect(r1.providers.zai.error).toBe("scan boom");
    await mk();
    const st = map.__laneBProbeState();
    expect(st.providerScanFailures).toBe(2);
    expect(st.warned).toBe(true);
    expect(logWarns.filter((w) => String(w).includes("provider scan failed")).length).toBe(1);
  });

  it("T6 zero visibility tax: healthy probe paths leave all three counters untouched", async () => {
    const map = freshModule(mapPath);
    const report = await map.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "k" }],
      dataDir: tmpDataDir(),
      force: true,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: "glm-5.2" }] }) }),
      getDeclaredIds: () => ["glm-5.2"],
    });
    expect(report.providers.zai.error).toBeUndefined();
    expect(map.__laneBProbeState().providerScanFailures).toBe(0);
    const mtl = freshModule(mtlPath);
    mtl.collect({ probeImpl: () => ({ ok: true, verdict: "ok", checks: [] }) });
    expect(mtl.__laneBTelemetryState().probeFailures).toBe(0);
    const gs = freshModule(gsPath);
    gs.__calculateAdaptiveZones(100000, "balanced");
    expect(gs.__laneBAcoBudgetState().fallbacks).toBe(0);
  });
});
