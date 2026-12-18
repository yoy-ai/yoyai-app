// P2 daily model-availability probe — regression guard (2026-09-18)
//
// WHY THIS EXISTS
// The registry refreshes weekly, so a quietly retired model id could stay routable for
// up to 7 days — every attempt burning a user turn on a 404. The probe calls the free
// `GET /models` endpoint (zero tokens) once a day and reports drift so the registry can
// be corrected within <= 24h.
//
// CONTRACT THIS LOCKS IN
//   - declared-but-not-listed models are reported as missing (dead / renamed id)
//   - listed-but-undeclared models are reported as unknown (new model, registry behind)
//   - the run is throttled to ~once a day (so it can never become a request storm)
//   - force bypasses the throttle; a failed HTTP call is recorded, never thrown
//   - the report is written atomically and stays valid JSON
//   - when getDeclaredIds is injected it is the ONLY source of truth: neither "missing" nor "unknown" may
//     consult the real registry (the same build must not go green on a dev box and red on a clean CI runner)
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "../../..");
const probe = require(path.join(REPO, "src/runtime/sdk/model-availability-probe.js"));

function tmpDir() {
  const d = fs.mkdtempSync(path.join(require("os").tmpdir(), "p2-unit-"));
  fs.mkdirSync(path.join(d, "system"), { recursive: true });
  return d;
}
const okFetch = (ids) => async () => ({
  ok: true,
  status: 200,
  json: async () => ({ data: ids.map((id) => ({ id })) }),
});

describe("P2 — daily free model-availability probe", () => {
  it("reports declared models the provider no longer lists", async () => {
    const dataDir = tmpDir();
    const report = await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "k" }],
      dataDir,
      force: true,
      fetchImpl: okFetch(["glm-5.3", "glm-5.4"]),
      getDeclaredIds: () => ["glm-5.3", "glm-4.6"],
    });
    expect(report.providers.zai.missingCount).toBe(1);
    expect(report.providers.zai.missing).toEqual(["glm-4.6"]);
    expect(report.providers.zai.unknown).toEqual(["glm-5.4"]);
  });

  it("flags 'apiName' as the wire id (not the display id)", async () => {
    const dataDir = tmpDir();
    const report = await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "deepseek", key: "k" }],
      dataDir,
      force: true,
      fetchImpl: okFetch(["deepseek-flash"]),
      getDeclaredIds: () => ["deepseek-flash"],
    });
    expect(report.providers.deepseek.missingCount).toBe(0);
  });

  it("is throttled to roughly once a day", async () => {
    const dataDir = tmpDir();
    let calls = 0;
    const counting = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    };
    await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "k" }],
      dataDir,
      fetchImpl: counting,
      getDeclaredIds: () => [],
    });
    const second = await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "k" }],
      dataDir,
      fetchImpl: counting,
      getDeclaredIds: () => [],
    });
    expect(calls).toBe(1);
    expect(second.skipped).toBe("fresh");
  });

  it("force bypasses the throttle", async () => {
    const dataDir = tmpDir();
    await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "k" }],
      dataDir,
      fetchImpl: okFetch([]),
      getDeclaredIds: () => [],
    });
    const r = await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "k" }],
      dataDir,
      force: true,
      fetchImpl: okFetch([]),
      getDeclaredIds: () => [],
    });
    expect(r.skipped).toBeUndefined();
  });

  it("records an HTTP failure instead of throwing", async () => {
    const dataDir = tmpDir();
    const report = await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "bad" }],
      dataDir,
      force: true,
      fetchImpl: async () => ({ ok: false, status: 401 }),
      getDeclaredIds: () => [],
    });
    expect(report.providers.zai.error).toBe("HTTP 401");
  });

  it("skips providers with no verified endpoint (no fabricated calls)", async () => {
    const dataDir = tmpDir();
    const report = await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "made-up-provider", key: "k" }],
      dataDir,
      force: true,
      fetchImpl: okFetch(["x"]),
      getDeclaredIds: () => [],
    });
    expect(Object.keys(report.providers)).toHaveLength(0);
  });

  // [2026-12-07] Regression guard for the fleet-wide CI red (60 Unit Tests runs, 0 success, since #4910).
  // The old code computed "unknown" against the REAL registry (bypassing getDeclaredIds), so this file's
  // result depended on which registry copy the runner resolved: stale workspace copy -> green, bundled -> red.
  describe("injected getDeclaredIds is the only source of truth", () => {
    it("a model the injection declares is never reported unknown, whatever the real registry says", async () => {
      const dataDir = tmpDir();
      const report = await probe.runModelAvailabilityProbe({
        apiKeys: [{ provider: "zai", key: "k" }],
        dataDir,
        force: true,
        fetchImpl: okFetch(["glm-5.4"]),
        getDeclaredIds: () => ["glm-5.4"],
      });
      expect(report.providers.zai.missingCount).toBe(0);
      expect(report.providers.zai.unknownCount).toBe(0);
      expect(report.providers.zai.unknown).toEqual([]);
    });

    it("an id the injection does not declare is reported unknown, even if the real registry happens to list it", async () => {
      // "glm-5.3" IS in the shipped registry. If the real registry leaks into the comparison this goes green-by-accident.
      const dataDir = tmpDir();
      const report = await probe.runModelAvailabilityProbe({
        apiKeys: [{ provider: "zai", key: "k" }],
        dataDir,
        force: true,
        fetchImpl: okFetch(["glm-5.3", "glm-5.4"]),
        getDeclaredIds: () => ["glm-5.4"],
      });
      expect(report.providers.zai.unknown).toEqual(["glm-5.3"]);
    });

    it("never reads the real registry on an injected run (regardless of which copy the runner resolves)", async () => {
      const loaderPath = require.resolve(path.join(REPO, "src/ai/registry-loader.js"));
      const loader = require(loaderPath);
      const spy = vi.spyOn(loader, "getModelsByProvider");
      try {
        const dataDir = tmpDir();
        await probe.runModelAvailabilityProbe({
          apiKeys: [{ provider: "zai", key: "k" }],
          dataDir,
          force: true,
          fetchImpl: okFetch(["glm-5.3", "glm-5.4"]),
          getDeclaredIds: () => ["glm-5.4"],
        });
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("writes the report atomically as valid JSON", async () => {
    const dataDir = tmpDir();
    await probe.runModelAvailabilityProbe({
      apiKeys: [{ provider: "zai", key: "k" }],
      dataDir,
      force: true,
      fetchImpl: okFetch(["glm-5.3"]),
      getDeclaredIds: () => ["glm-5.3"],
    });
    const file = probe.reportPath(dataDir);
    expect(fs.existsSync(file)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
    expect(typeof parsed.ts).toBe("number");
    expect(parsed.providers.zai.listed).toBe(1);
    // no leftover temp files
    const leftovers = fs.readdirSync(path.dirname(file)).filter((f) => f.includes(".tmp-"));
    expect(leftovers).toHaveLength(0);
  });
});
