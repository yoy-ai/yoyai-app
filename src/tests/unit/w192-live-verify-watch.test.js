/**
 * w192-live-verify-watch.test.js — W192  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * What this unit exists to prevent
 * --------------------------------
 * W191 measured F6: `watch-run.js` spawns `live-verify-watch.js`, and that file
 * was neither in HEAD nor on disk. Every scheduled tick therefore spawned
 * ENOENT, `extractReport('')` returned null, and the ledger recorded
 * `verdict:null, coherent:null`. The rig could not see the F4 defect
 * (buildid.txt=326590cb41 vs sw._BUILD_ID=960f8c63ae) because the only component
 * able to compare the two did not exist.
 *
 * W192 restores the producer. This test locks the three things that decide
 * whether the restore is real:
 *   T1 the parsers read the LIVE byte shapes (and ignore the legacy comment that
 *      made the first W191 probe report a phantom build id),
 *   T2 `evaluate()` fails CLOSED on the F4 mismatch, on shell drift, and on an
 *      unevaluable local build (SKIP must never be reported as PASS),
 *   T3 the producer's report actually reaches the ledger as a BOOLEAN coherent —
 *      asserted through `watch-run.entryFromRun`, i.e. the real consumer, not a
 *      copy of it.
 *
 * Every fixture below is a real fragment captured from production on
 * 2026-10-27T02:25Z. Transport is injected everywhere; this file must never
 * touch chat.yoyai.io (the W26 lesson).
 */

const path = require("path");

const liveVerify = require(path.join(__dirname, "..", "..", "..", "scripts", "chat-link-rig", "live-verify-watch.js"));
const watchRun = require(path.join(__dirname, "..", "..", "..", "scripts", "chat-link-rig", "watch-run.js"));

// Real live sw.js fragments (2026-10-27T02:25Z).
const LIVE_SW = `//   1. _BUILD_ID is INJECTED AT BUILD TIME by scripts/chat-link-rig/stamp-assets.js,
//      so the shell never has to guess which build it is running.
//      Historical shape: const CACHE = \`yoy-shell-v89-\${_BUILD_DATE}\`;
const _BUILD_ID = '960f8c63ae'; // <<STAMP:BUILD_ID>> injected by stamp-assets.js — do not hand-edit
const CACHE = \`yoy-shell-v91-\${_BUILD_ID}\`; // v91: cache:'no-store'
`;

const LOCAL_SW = LIVE_SW.replace("'960f8c63ae'", "'326590cb41'");
const LIVE_INDEX = `<!DOCTYPE html><html><head>
<script src="/strings.js?v=326590cb41"></script>
<script src="/chat.js?v=326590cb41"></script>
</head><body>
<!-- commented legacy ref: <script src="/old.js?v=deadbeef"></script> -->
<script>navigator.serviceWorker.register('/sw.js?v=326590cb41')</script>
</body></html>`;

function res(body, headers = {}) {
  const buf = Buffer.from(body, "utf8");
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    text: async () => body,
  };
}

/** A synthetic live site. `overrides` lets a test break exactly one field. */
function fakeFetch(overrides = {}) {
  const files = {
    "/sw.js": [overrides.sw || LOCAL_SW, { "cache-control": "no-cache, no-store, must-revalidate" }],
    "/buildid.txt": [overrides.buildid || "326590cb41", { "cache-control": "no-cache" }],
    "/": [overrides.index || LIVE_INDEX, { "cache-control": "no-cache" }],
    "/chat.js": [
      overrides.chat || "var _connAdvice=1;_connBaselineLoad=1;_connectDiagLines=1;_DIAG_EXPECTED_ROWS=1;",
      {},
    ],
  };
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const key = new URL(url).pathname;
    const hit = files[key];
    if (!hit)
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        text: async () => "",
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    return res(hit[0], hit[1]);
  };
  impl.calls = calls;
  return impl;
}

describe("W192 — live-verify-watch producer (F6 closure)", () => {
  describe("T1 parsers read the real byte shapes", () => {
    it("reads the const declaration, not the legacy yoy-shell-v89 comment", () => {
      expect(liveVerify.parseSwBuildId(LIVE_SW)).toBe("960f8c63ae");
      // The regression this guards: a naive /_BUILD_ID\s*=/ match hits the comment
      // on line 3, which is why W191's first probe reported a phantom value.
      expect(LIVE_SW.indexOf("yoy-shell-v89-")).toBeGreaterThan(-1);
    });

    it("returns null rather than guessing when the stamp is absent", () => {
      expect(liveVerify.parseSwBuildId("// no stamp here\n")).toBeNull();
      expect(liveVerify.parseSwBuildId(undefined)).toBeNull();
    });

    it("binds the cache namespace to _BUILD_ID, not to a frozen date", () => {
      expect(liveVerify.parseCacheNamespace(LIVE_SW)).toContain("${_BUILD_ID}");
      expect(liveVerify.parseCacheNamespace(LIVE_SW)).not.toContain("_BUILD_DATE");
    });

    it("collects every ?v= stamp and ignores HTML comments", () => {
      expect(liveVerify.parseIndexStamps(LIVE_INDEX)).toEqual(["326590cb41", "326590cb41", "326590cb41"]);
      expect(liveVerify.parseIndexStamps(LIVE_INDEX)).not.toContain("deadbeef");
    });
  });

  describe("T2 evaluate() fails closed", () => {
    const coherentObs = {
      swCacheControl: "no-cache, no-store, must-revalidate",
      swBuildId: "326590cb41",
      buildId: "326590cb41",
      indexStamps: ["326590cb41", "326590cb41", "326590cb41"],
      liveChatBytes: 100,
      localChatBytes: 100,
      liveMarkers: { _connAdvice: 2, _connBaselineLoad: 5, _connectDiagLines: 3, _DIAG_EXPECTED_ROWS: 5 },
      localMarkers: { _connAdvice: 2, _connBaselineLoad: 5, _connectDiagLines: 3, _DIAG_EXPECTED_ROWS: 5 },
    };

    it("passes when the identity triangle and shell parity agree", () => {
      const r = liveVerify.evaluate(coherentObs);
      expect(r.verdict).toBe("OK");
      expect(r.coherent).toBe(true);
      expect(r.exitCode).toBe(0);
    });

    it("FAILS on the W191 F4 mismatch (sw._BUILD_ID != buildid.txt)", () => {
      const r = liveVerify.evaluate({ ...coherentObs, swBuildId: "960f8c63ae" });
      expect(r.verdict).toBe("DRIFT");
      expect(r.coherent).toBe(false);
      expect(r.exitCode).toBe(1);
      const c3 = r.checks.find((c) => c.id === "C3");
      expect(c3.status).toBe("FAIL");
      expect(c3.detail).toContain("960f8c63ae");
      expect(c3.detail).toContain("326590cb41");
    });

    it("FAILS when the live shell is an older build (bytes + markers)", () => {
      const r = liveVerify.evaluate({
        ...coherentObs,
        liveChatBytes: 235104,
        localChatBytes: 256409,
        liveMarkers: { _connAdvice: 0, _connBaselineLoad: 0, _connectDiagLines: 0, _DIAG_EXPECTED_ROWS: 0 },
      });
      expect(r.verdict).toBe("DRIFT");
      expect(r.checks.find((c) => c.id === "C5").detail).toContain("-21305");
      expect(r.checks.find((c) => c.id === "C6").detail).toContain("0/0/0/0");
      expect(r.checks.find((c) => c.id === "C6").detail).toContain("2/5/3/5");
    });

    it("SKIPs shell parity instead of passing it when the local build is unreadable", () => {
      const r = liveVerify.evaluate({ ...coherentObs, localChatBytes: null, localMarkers: null });
      expect(r.checks.find((c) => c.id === "C5").status).toBe("SKIP");
      expect(r.checks.find((c) => c.id === "C6").status).toBe("SKIP");
      // identity still holds, so the verdict stays OK — but nothing was invented.
      expect(r.verdict).toBe("OK");
    });

    it("FAILS an unparseable buildid.txt and an empty index stamp set", () => {
      expect(liveVerify.evaluate({ ...coherentObs, buildId: "" }).checks.find((c) => c.id === "C2").status).toBe(
        "FAIL",
      );
      expect(liveVerify.evaluate({ ...coherentObs, indexStamps: [] }).checks.find((c) => c.id === "C4").status).toBe(
        "FAIL",
      );
    });

    it("reports DRIFT (not OK) when the sw cache policy is no longer no-cache", () => {
      const r = liveVerify.evaluate({ ...coherentObs, swCacheControl: "max-age=14400" });
      expect(r.verdict).toBe("DRIFT");
      expect(r.checks.find((c) => c.id === "C1").detail).toBe("max-age=14400");
    });
  });

  describe("T3 verify() drives injected transport and reaches the ledger", () => {
    it("builds a coherent report from a coherent site, with zero network", async () => {
      const fetchImpl = fakeFetch();
      const { report, exitCode } = await liveVerify.verify({
        base: "https://example.test",
        fetchImpl,
        localDir: "/nonexistent-on-purpose",
        now: 1770000000000,
      });
      expect(exitCode).toBe(0);
      expect(report.stamps.coherent).toBe(true);
      expect(report.stamps.indexStamp).toBe("326590cb41");
      expect(report.stamps.swBuildId).toBe("326590cb41");
      // honesty: not evaluated is recorded as null, never as a pass
      expect(report.escape.ok).toBeNull();
      expect(report.install.ok).toBeNull();
      expect(fetchImpl.calls.every((u) => u.startsWith("https://example.test"))).toBe(true);
    });

    it("reports the live F4 site as incoherent and exits 1", async () => {
      const { report, exitCode } = await liveVerify.verify({
        base: "https://example.test",
        fetchImpl: fakeFetch({ sw: LIVE_SW }),
        localDir: "/nonexistent-on-purpose",
        now: 1770000000000,
      });
      expect(exitCode).toBe(1);
      expect(report.verdict).toBe("DRIFT");
      expect(report.stamps.coherent).toBe(false);
      expect(report.reason).toContain("C3");
    });

    it("records a transport failure as ERROR/exit 2, never as drift or OK", async () => {
      const boom = async () => {
        throw new Error("ECONNRESET");
      };
      const { report, exitCode } = await liveVerify.verify({ base: "https://example.test", fetchImpl: boom, now: 1 });
      expect(exitCode).toBe(2);
      expect(report.verdict).toBe("ERROR");
      expect(report.reason).toContain("ECONNRESET");
      expect(report.stamps.coherent).toBe(false);
    });

    it("survives a 404 on a required asset without throwing", async () => {
      const notFound = async () => ({
        ok: false,
        status: 404,
        headers: { get: () => null },
        text: async () => "",
        arrayBuffer: async () => new ArrayBuffer(0),
      });
      const { report, exitCode } = await liveVerify.verify({
        base: "https://example.test",
        fetchImpl: notFound,
        now: 1,
      });
      expect(exitCode).toBe(2);
      expect(report.verdict).toBe("ERROR");
    });

    /**
     * The actual F6 closure: feed the producer's REAL report into the REAL
     * consumer and prove the ledger row carries a boolean `coherent`. Before
     * W192 this was always null because the child never produced a report.
     */
    it("lands a boolean coherent in the ledger entry via watch-run.entryFromRun", async () => {
      const { report } = await liveVerify.verify({
        base: "https://example.test",
        fetchImpl: fakeFetch({ sw: LIVE_SW }),
        localDir: "/nonexistent-on-purpose",
        now: 1770000000000,
      });
      const entry = watchRun.entryFromRun({
        report,
        exitCode: 1,
        now: 1770000000000,
        startedAt: 1770000000000 - 42,
        base: "https://example.test",
      });
      expect(entry.coherent).toBe(false);
      expect(entry.swBuildId).toBe("960f8c63ae");
      expect(entry.indexStamp).toBe("326590cb41");
      expect(entry.verdict).toBe("DRIFT");
      expect(entry.ok).toBe(false);
      expect(entry.durationMs).toBe(42);
    });

    it("still records verdict null (not a guess) when the child produces no report", () => {
      const entry = watchRun.entryFromRun({
        report: null,
        exitCode: 2,
        now: 5,
        startedAt: 5,
        base: "https://example.test",
        stderr: "Cannot find module",
      });
      expect(entry.verdict).toBeNull();
      expect(entry.coherent).toBeNull();
      expect(entry.reason).toContain("Cannot find module");
    });
  });
});
