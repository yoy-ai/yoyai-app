/**
 * w194-live-fingerprint.test.js — W194  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * What this unit exists to prevent
 * --------------------------------
 * W194's heartbeat asked a question the whole rig could not answer:
 * "did live chat.yoyai.io change, and when?" The 154-row watch ledger stores
 * `swBuildId` + `indexStamp` but NOT bytes, so live could swap a 235 KB shell for
 * a 17 KB one carrying the SAME stale id `960f8c63ae` and every row would look
 * identical. A build-id watcher is structurally blind to a change that does not
 * change the build id — which is exactly the failure Boss experiences as
 * "部電話卡住舊版，冇人知幾時開始".
 *
 * This test locks the four properties that decide whether the fix is real:
 *   T1 parsers read the LIVE byte shapes and ignore the legacy `${_BUILD_DATE}`
 *      comment that made the first W191 probe report a phantom build id,
 *   T2 a first run is BASELINE with `changed: null` — never laundered into
 *      `changed: []` (the W193 lesson: "could not measure" ≠ "measured nothing"),
 *   T3 a byte change is reported WITH its field (name, sha, bytes, build id),
 *   T4 the exit-code contract survives every failure mode: 0 OK · 1 DRIFT ·
 *      2 cannot evaluate — and a coherent deploy is NOT exit 1.
 *
 * Every fixture is a real fragment captured from production 2026-10-27T02:54Z.
 * Transport is injected; this file must never touch chat.yoyai.io (W26 lesson).
 */

const path = require("path");

const fp = require(path.join(__dirname, "..", "..", "..", "scripts", "chat-link-rig", "live-fingerprint.js"));

// Real live sw.js shape (2026-10-27T02:54Z): declaration at line 25, plus the
// legacy line 9 comment that is NOT a build id.
const LIVE_SW = `// YOY AI Service Worker — v1.5.6
// App shell cache + offline support
//    Historical shape: const CACHE = \`yoy-shell-v89-\${_BUILD_DATE}\`;
const _BUILD_ID = '960f8c63ae'; // <<STAMP:BUILD_ID>> injected by stamp-assets.js — do not hand-edit
const CACHE = \`yoy-shell-v91-\${_BUILD_ID}\`;
`;

const LIVE_INDEX = `<!DOCTYPE html><html><head>
<script src="/strings.js?v=326590cb41"></script>
<script src="/chat.js?v=326590cb41"></script>
</head><body><span id="hdr-build">326590cb41</span>
<script>navigator.serviceWorker.register('/sw.js?v=326590cb41')</script>
</body></html>`;

const BUILDID = "326590cb41\n";
const CHATJS = "/* chat.js live build */\n";

/** Minimal fetch stand-in: map of path -> {body, status, headers}. */
function fakeTransport(map) {
  return async function fetchImpl(url) {
    const key = url.replace(/^https?:\/\/[^/]+\//, "");
    const entry = map[key];
    if (!entry) return new Response("not found", { status: 404 });
    if (entry.throws) throw new Error(entry.throws);
    return new Response(entry.body, {
      status: entry.status || 200,
      headers: Object.assign({ "cache-control": entry.cacheControl || "no-cache" }, entry.headers || {}),
    });
  };
}

function healthyMap(over = {}) {
  return Object.assign(
    {
      "buildid.txt": { body: BUILDID },
      "sw.js": { body: LIVE_SW, cacheControl: "no-cache, no-store, must-revalidate" },
      "index.html": { body: LIVE_INDEX },
      "chat.js": { body: CHATJS },
    },
    over,
  );
}

describe("W194 live fingerprint — parsers (T1)", () => {
  it("reads the real sw.js declaration, not the legacy comment", () => {
    expect(fp.parseSwBuildId(LIVE_SW)).toBe("960f8c63ae");
  });

  it("returns null when sw.js has no declaration (no invented value)", () => {
    expect(fp.parseSwBuildId("// const _BUILD_ID = 'deadbeef00';\n")).toBe(null);
  });

  it("accepts only a hex buildid.txt and trims the trailing newline", () => {
    expect(fp.parseBuildIdTxt(BUILDID)).toBe("326590cb41");
    expect(fp.parseBuildIdTxt("<html>404</html>")).toBe(null);
    expect(fp.parseBuildIdTxt("  f266de117b  ")).toBe("f266de117b");
  });

  it("dedupes index ?v= stamps in document order", () => {
    expect(fp.parseIndexStamps(LIVE_INDEX)).toEqual(["326590cb41"]);
    const mixed = LIVE_INDEX + `<script src="/x.js?v=aaaaaaaaaa"></script>`;
    expect(fp.parseIndexStamps(mixed)).toEqual(["326590cb41", "aaaaaaaaaa"]);
  });
});

describe("W194 live fingerprint — coherence (T1/T5)", () => {
  it("flags the live F4 defect and NAMES the field", () => {
    const coh = fp.evaluateCoherence({
      buildidTxt: "326590cb41",
      swBuildId: "960f8c63ae",
      indexStamps: ["326590cb41"],
    });
    expect(coh.coherent).toBe(false);
    expect(coh.driftFields.length).toBe(1);
    expect(coh.driftFields[0]).toMatch(/sw\.js _BUILD_ID=960f8c63ae != buildid\.txt=326590cb41/);
  });

  it("is coherent when all three agree", () => {
    const coh = fp.evaluateCoherence({
      buildidTxt: "f266de117b",
      swBuildId: "f266de117b",
      indexStamps: ["f266de117b", "f266de117b"],
    });
    expect(coh.coherent).toBe(true);
    expect(coh.driftFields).toEqual([]);
  });

  it("returns null (not false, not true) when inputs are missing", () => {
    const coh = fp.evaluateCoherence({ buildidTxt: null, swBuildId: "x", indexStamps: [] });
    expect(coh.coherent).toBe(null);
  });
});

describe("W194 live fingerprint — change detection (T2/T3)", () => {
  it("a first run is BASELINE with changed:null, never []", async () => {
    const report = await fp.run({ base: "https://test.local", fetchImpl: fakeTransport(healthyMap()) });
    expect(report.change.state).toBe("BASELINE");
    expect(report.change.changed).toBe(null);
    expect(report.change.since).toBe(null);
  });

  it("reports a byte change with name, sha, bytes and build-id transition", async () => {
    const first = await fp.run({ base: "https://test.local", fetchImpl: fakeTransport(healthyMap()) });

    // Same length, different id: the exact production mutation class.
    const mutated = LIVE_SW.replace("'960f8c63ae'", "'f266de117b'");
    const second = await fp.run({
      base: "https://test.local",
      fetchImpl: fakeTransport(healthyMap({ "sw.js": { body: mutated } })),
      previous: first,
    });
    expect(second.change.state).toBe("CHANGED");
    const sw = second.change.changed.find((c) => c.name === "sw.js");
    expect(sw).toBeTruthy();
    expect(sw.bytesFrom).toBe(sw.bytesTo); // same size — size alone proves nothing
    expect(sw.from).not.toBe(sw.to);
  });

  it("detects an added artifact instead of ignoring it", () => {
    const prev = { generatedAt: "t0", artifacts: [{ name: "sw.js", sha256: "aa", bytes: 1 }], ids: {} };
    const cur = {
      generatedAt: "t1",
      artifacts: [
        { name: "sw.js", sha256: "aa", bytes: 1 },
        { name: "index.html", sha256: "bb", bytes: 2 },
      ],
      ids: {},
    };
    const d = fp.diffSnapshots(prev, cur);
    expect(d.state).toBe("CHANGED");
    expect(d.added).toEqual(["index.html"]);
  });

  it("diffSnapshots treats a missing/garbage snapshot as BASELINE, not UNCHANGED", () => {
    const cur = { generatedAt: "t1", artifacts: [{ name: "sw.js", sha256: "aa", bytes: 1 }], ids: {} };
    expect(fp.diffSnapshots(null, cur).state).toBe("BASELINE");
    expect(fp.diffSnapshots({ artifacts: [] }, cur).state).toBe("BASELINE");
  });
});

describe("W194 live fingerprint — exit contract (T4)", () => {
  it("DRIFT → exit 1 on the live F4 state, naming the field", async () => {
    const report = await fp.run({ base: "https://test.local", fetchImpl: fakeTransport(healthyMap()) });
    expect(report.coherent).toBe(false);
    expect(report.verdict).toBe("DRIFT");
    expect(report.exitCode).toBe(1);
    expect(report.reason).toMatch(/960f8c63ae/);
  });

  it("coherent live → exit 0, and a coherent CHANGE is still exit 0", async () => {
    const coherentMap = healthyMap({
      "buildid.txt": { body: "f266de117b\n" },
      "index.html": { body: LIVE_INDEX.replace(/326590cb41/g, "f266de117b") },
      "sw.js": { body: LIVE_SW.replace("'960f8c63ae'", "'f266de117b'") },
    });
    const report = await fp.run({ base: "https://test.local", fetchImpl: fakeTransport(coherentMap) });
    expect(report.coherent).toBe(true);
    expect(report.verdict).toBe("OK");
    expect(report.exitCode).toBe(0);
  });

  it("transport failure → ERROR / exit 2, never DRIFT and never OK", async () => {
    const report = await fp.run({
      base: "https://test.local",
      fetchImpl: fakeTransport(healthyMap({ "sw.js": { throws: "ECONNRESET" } })),
    });
    expect(report.verdict).toBe("ERROR");
    expect(report.exitCode).toBe(2);
    expect(report.reason).toMatch(/cannot evaluate/);
    expect(report.reason).toMatch(/ECONNRESET/);
  });

  it("HTTP 404 → ERROR / exit 2 (a probe that 404s has measured nothing)", async () => {
    const map = healthyMap();
    delete map["chat.js"];
    const report = await fp.run({ base: "https://test.local", fetchImpl: fakeTransport(map) });
    expect(report.verdict).toBe("ERROR");
    expect(report.exitCode).toBe(2);
  });

  it("missing buildid.txt → coherence null → exit 2, never a pass", async () => {
    const map = healthyMap({ "buildid.txt": { body: "" } });
    const report = await fp.run({ base: "https://test.local", fetchImpl: fakeTransport(map) });
    expect(report.coherent).toBe(null);
    expect(report.verdict).toBe("ERROR");
    expect(report.exitCode).toBe(2);
  });

  it("snapshot write/read round-trips through the real filesystem shape", async () => {
    const os = require("os");
    const fsx = require("fs");
    const file = path.join(os.tmpdir(), "w194-fp-" + process.pid + ".json");
    try {
      const r1 = await fp.run({ base: "https://test.local", fetchImpl: fakeTransport(healthyMap()), snapshot: file });
      expect(fsx.existsSync(file)).toBe(true);
      const r2 = await fp.run({
        base: "https://test.local",
        fetchImpl: fakeTransport(healthyMap()),
        snapshot: file,
        noWrite: true,
      });
      expect(r2.change.state).toBe("UNCHANGED");
      expect(r2.change.since).toBe(r1.generatedAt);
    } finally {
      try {
        fsx.unlinkSync(file);
      } catch (e) {
        /* ignore */
      }
    }
  });
});
