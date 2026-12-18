/**
 * w227-prod-lineage-guard.test.js
 * W227 / mission m-chatlink-rnd-20261024 / P9-3 D7
 *
 * THE UNIT THIS PINS
 * ------------------
 * D7 = "生產復原包": a CERTIFIED per-asset baseline (sha256 + bytes + buildid) plus
 * a one-command re-diff that can tell, in 30 seconds, that production has been
 * overwritten by an older lineage AGAIN.
 *
 * The whole value of that guard rests on ONE distinction, so that is what most of
 * this file tests:
 *
 *     DRIFT_STAMP_ONLY  -> code IS live, only the 10-hex build id is old
 *     DRIFT_MATERIAL    -> real code is missing from production
 *
 * W227 measured why it matters: live sw.js is byte-identical to repo HEAD except
 * for the `_BUILD_ID` line. A naive sha256 diff called that "production is
 * stale" and would have triggered a redeploy of code that was already live --
 * while the two assets that ARE materially stale (chat.js -42,168B, index.html
 * -1,439B) would have been buried in the same red.
 *
 * THREE THINGS THIS FILE REFUSES TO TRUST
 *   1. "sha256 differs" as proof of code drift -- the stamp rewrites bytes by
 *      design, so stamp-stripping must be proved to work, not assumed.
 *   2. A green verdict -- IN_SYNC must be unreachable when a probe did not run,
 *      or when the classifier is broken. There is an explicit anti-empty-green
 *      test: the classifier is fed one case per state and must return four
 *      DIFFERENT states (a stubbed classifier that always returns MATCH fails).
 *   3. The English language -- `/[0-9a-f]{6,40}/` matches the word "bedded"
 *      (b, e, d are hex digits). The FIRST REAL RUN of the guard printed
 *      "identical except build-id stamp (live bedded, repo ?)": right state,
 *      nonsense reason. Test 7 is that bug, permanently.
 *
 * No network and no git in this file: the pure core is imported and driven
 * directly, which is why every branch is reachable.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const guard = await import(path.resolve(process.cwd(), "scripts/chat-link-rig/prod-lineage-guard.js"));
const {
  SCHEMA,
  ASSET_SPECS,
  FAST_SET,
  stripStamps,
  extractStamp,
  classifyAsset,
  computeVerdict,
  computeStampGate,
  gitBlobId,
  sha256,
} = guard.default || guard;

const MANIFEST_PATH = path.resolve(process.cwd(), "scripts/chat-link-rig/manifests/prod-lineage.head.json");

const A = (sha, bytes, extra) => Object.assign({ sha256: sha, bytes }, extra || {});
const OK = (sha, bytes, extra) => Object.assign({ status: 200, sha256: sha, bytes }, extra || {});

describe("W227 / D7 — prod-lineage-guard", () => {
  // -------------------------------------------------------------------------
  describe("stamp normalisation (the load-bearing distinction)", () => {
    it("1. normalises the sw.js _BUILD_ID line so a stamp alone is not drift", () => {
      const live = "const _BUILD_ID = '960f8c63ae'; // <<STAMP:BUILD_ID>> injected by stamp-assets.js\nconst x = 1;\n";
      const repo = "const _BUILD_ID = '3067236fbb'; // <<STAMP:BUILD_ID>> injected by stamp-assets.js\nconst x = 1;\n";
      expect(stripStamps(live)).toBe(stripStamps(repo));
      expect(stripStamps(live)).toContain("<STAMP>");
    });

    it("2. does NOT strip hex from ordinary code lines (would hide real drift)", () => {
      const line = 'const DEADBEEF = "abcdef123456";\n';
      expect(stripStamps(line)).toBe(line);
    });

    it("3. pureStamp mode normalises the whole file (buildid.txt is nothing but a stamp)", () => {
      expect(stripStamps("326590cb41", { pureStamp: true })).toBe("<STAMP>");
      expect(stripStamps("3067236fbb", { pureStamp: true })).toBe("<STAMP>");
    });

    it("4. a real code change inside a stamp-carrying line still shows through", () => {
      const live = "const _BUILD_ID = '960f8c63ae'; // <<STAMP:BUILD_ID>> injected by stamp-assets.js v1\n";
      const repo = "const _BUILD_ID = '3067236fbb'; // <<STAMP:BUILD_ID>> injected by stamp-assets.js v2\n";
      expect(stripStamps(live)).not.toBe(stripStamps(repo));
    });
  });

  // -------------------------------------------------------------------------
  describe("extractStamp (anchored, not 'first hex run')", () => {
    it("5. reads _BUILD_ID out of sw.js", () => {
      expect(extractStamp("const _BUILD_ID = '3067236fbb'; // <<STAMP", "sw.js")).toBe("3067236fbb");
    });

    it("6. reads ?v= out of index.html", () => {
      expect(extractStamp('<script src="/chat.js?v=3067236fbb"></script>', "index.html")).toBe("3067236fbb");
    });

    it("7. REGRESSION (real bug, first run): the English word 'bedded' is not a build id", () => {
      expect(extractStamp("this string was bedded into the cache layer", "sw.js")).toBe("");
      expect(extractStamp("const _BUILD_ID = '9a4d595e72'; // bedded", "sw.js")).toBe("9a4d595e72");
    });

    it("8. reads a bare buildid.txt and rejects prose", () => {
      expect(extractStamp("326590cb41\n", "buildid.txt")).toBe("326590cb41");
      expect(extractStamp("dead beef is bad prose\n", "buildid.txt")).toBe("");
    });
  });

  // -------------------------------------------------------------------------
  describe("classifyAsset — three-valued, ordering load-bearing", () => {
    it("9. a probe that did not run is ERROR, never MATCH", () => {
      expect(classifyAsset(A("aa", 10), { error: "ECONNRESET" }).state).toBe("ERROR");
      expect(classifyAsset(A("aa", 10), {}).state).toBe("ERROR");
      expect(classifyAsset(A("aa", 10), { status: 200 }).state).toBe("ERROR"); // 200 but no sha256 observed
    });

    it("10. absence outranks everything, including presence mode", () => {
      expect(classifyAsset(A("aa", 10), { status: 404 }).state).toBe("MISSING");
      expect(classifyAsset({ mode: "presence" }, { status: 404 }).state).toBe("MISSING");
      expect(classifyAsset(A("aa", 10), { status: 410 }).state).toBe("MISSING");
    });

    it("11. 5xx and odd statuses are ERROR (say nothing about content)", () => {
      expect(classifyAsset(A("aa", 10), { status: 522 }).state).toBe("ERROR");
      expect(classifyAsset(A("aa", 10), { status: 304 }).state).toBe("ERROR");
    });

    it("12. identical sha256 is MATCH regardless of size bookkeeping", () => {
      expect(classifyAsset(A("aa", 10), OK("aa", 10)).state).toBe("MATCH");
    });

    it("13. different size is DRIFT_MATERIAL with the delta in the reason", () => {
      const v = classifyAsset(A("aa", 277272), OK("bb", 235104));
      expect(v.state).toBe("DRIFT_MATERIAL");
      expect(v.detail).toContain("-42168B");
    });

    it("14. same size + same unstamped fingerprint is DRIFT_STAMP_ONLY (the sw.js case)", () => {
      const v = classifyAsset(
        A("9a4d", 17097, { sha256Unstamped: "a745", stamp: "3067236fbb" }),
        OK("182e", 17097, { sha256Unstamped: "a745", stamp: "960f8c63ae" }),
      );
      expect(v.state).toBe("DRIFT_STAMP_ONLY");
      expect(v.detail).toContain("960f8c63ae");
      expect(v.detail).toContain("code IS live");
    });

    it("15. same size + different unstamped fingerprint is DRIFT_MATERIAL (a same-length edit)", () => {
      const v = classifyAsset(
        A("aa", 17097, { sha256Unstamped: "a745" }),
        OK("bb", 17097, { sha256Unstamped: "ffff" }),
      );
      expect(v.state).toBe("DRIFT_MATERIAL");
      expect(v.detail).toContain("same size");
    });

    it("16. a manifest asset with no sha256 is ERROR, not a silent MATCH", () => {
      expect(classifyAsset({ bytes: 10 }, { status: 200, sha256: "aa", bytes: 10 }).state).toBe("ERROR");
    });

    it("17. presence-mode assets pass on 200 even though bytes are never comparable", () => {
      expect(classifyAsset({ mode: "presence" }, { status: 200, bytes: 9 }).state).toBe("MATCH");
    });

    it("18. ANTI-EMPTY-GREEN: one case per state must produce four DIFFERENT states", () => {
      const states = [
        classifyAsset(A("aa", 10), OK("aa", 10)).state,
        classifyAsset(A("aa", 10, { sha256Unstamped: "su" }), OK("bb", 17097, { sha256Unstamped: "su" })).state, // stamp-only
        classifyAsset(A("aa", 10), OK("bb", 99)).state,
        classifyAsset(A("aa", 10), { error: "boom" }).state,
      ];
      expect(states).toEqual(["MATCH", "DRIFT_STAMP_ONLY", "DRIFT_MATERIAL", "ERROR"]);
      expect(new Set(states).size).toBeGreaterThanOrEqual(3); // a constant-returning classifier fails here
    });
  });

  // -------------------------------------------------------------------------
  describe("computeVerdict — overall, and what a recovery deploy must upload", () => {
    const manifest = {
      schema: SCHEMA,
      buildId: "3067236fbb",
      assets: [
        { file: "index.html", url: "/", mode: "bytes", bytes: 62272, sha256: "i" },
        { file: "chat.js", url: "/chat.js?v=3067236fbb", mode: "bytes", bytes: 277272, sha256: "c" },
        { file: "sw.js", url: "/sw.js", mode: "bytes", bytes: 17097, sha256: "s", sha256Unstamped: "su" },
      ],
    };

    it("19. all match -> IN_SYNC, empty upload set", () => {
      const v = computeVerdict(manifest, {
        "index.html": OK("i", 62272),
        "chat.js": OK("c", 277272),
        "sw.js": OK("s", 17097),
      });
      expect(v.overall).toBe("IN_SYNC");
      expect(v.minimalUploadSet).toEqual([]);
      expect(v.counts.MATCH).toBe(3);
    });

    it("20. one missing observation -> UNVERIFIABLE, never IN_SYNC", () => {
      const v = computeVerdict(manifest, {
        "index.html": OK("i", 62272),
        "chat.js": OK("c", 277272),
        // sw.js never probed
      });
      expect(v.overall).toBe("UNVERIFIABLE");
      expect(v.counts.ERROR).toBe(1);
    });

    it("21. drift outranks error (we know production moved)", () => {
      const v = computeVerdict(manifest, {
        "index.html": OK("i", 62272),
        "chat.js": OK("cc", 235104),
        "sw.js": { error: "timeout" },
      });
      expect(v.overall).toBe("DRIFT");
    });

    it("22. the upload set separates material from stamp-only — this is the recovery pack", () => {
      const v = computeVerdict(manifest, {
        "index.html": OK("ii", 60833),
        "chat.js": OK("cc", 235104),
        "sw.js": OK("ss", 17097, { sha256Unstamped: "su", stamp: "960f8c63ae" }),
      });
      expect(v.overall).toBe("DRIFT");
      expect(v.minimalUploadSet).toEqual(["index.html", "chat.js", "sw.js"]);
      const material = v.assets.filter((r) => r.state === "DRIFT_MATERIAL").map((r) => r.file);
      expect(material).toEqual(["index.html", "chat.js"]);
      const stampOnly = v.assets.filter((r) => r.state === "DRIFT_STAMP_ONLY").map((r) => r.file);
      expect(stampOnly).toEqual(["sw.js"]);
    });

    it("23. a malformed baseline is UNVERIFIABLE, not a green run", () => {
      expect(computeVerdict({}, {}).overall).toBe("UNVERIFIABLE");
      expect(computeVerdict({ schema: "wrong", assets: [] }, {}).overall).toBe("UNVERIFIABLE");
      expect(computeVerdict({ schema: SCHEMA, assets: [] }, {}).overall).toBe("UNVERIFIABLE");
      expect(computeVerdict({ schema: SCHEMA, buildId: "x", assets: manifest.assets }, {}).assets.length).toBe(3);
    });

    it("24. a file in the artifact tree that the baseline does not know is reported", () => {
      const v = computeVerdict(
        manifest,
        {
          "index.html": OK("i", 62272),
          "chat.js": OK("c", 277272),
          "sw.js": OK("s", 17097),
        },
        { expectedFiles: ["index.html", "chat.js", "sw.js", "brand-new.js"] },
      );
      expect(v.extraInArtifact).toEqual(["brand-new.js"]);
    });
    it("32. PARTIAL PROBE (--fast) judges only what it probed and names the rest", () => {
      const v = computeVerdict(
        manifest,
        {
          "chat.js": OK("c", 277272),
          "sw.js": OK("s", 17097),
        },
        { onlyFiles: ["chat.js", "sw.js"] },
      );
      expect(v.overall).toBe("IN_SYNC");
      expect(v.counts.MATCH).toBe(2);
      expect(v.assets.map((r) => r.file)).toEqual(["chat.js", "sw.js"]);
      expect(v.notProbed).toEqual(["index.html"]);
      expect(v.scope).toContain("partial");
      expect(v.minimalUploadSet).toEqual([]);
    });

    it("33. the same observations WITHOUT a scope demand all three (a partial check is not a full green)", () => {
      const obs = { "chat.js": OK("c", 277272), "sw.js": OK("s", 17097) };
      const partial = computeVerdict(manifest, obs, { onlyFiles: ["chat.js", "sw.js"] });
      const full = computeVerdict(manifest, obs);
      expect(partial.overall).toBe("IN_SYNC");
      expect(full.overall).toBe("UNVERIFIABLE"); // index.html never probed
      expect(full.scope).toContain("full");
      expect(full.notProbed).toEqual([]);
    });

    it("34. a scoped drift still yields a scoped upload set (the --fast recovery list)", () => {
      const v = computeVerdict(
        manifest,
        {
          "chat.js": OK("cc", 235104),
          "sw.js": OK("ss", 17097, { sha256Unstamped: "su", stamp: "960f8c63ae" }),
        },
        { onlyFiles: ["chat.js", "sw.js"] },
      );
      expect(v.overall).toBe("DRIFT");
      expect(v.minimalUploadSet).toEqual(["chat.js", "sw.js"]);
      expect(v.notProbed).toEqual(["index.html"]);
    });
  });

  // -------------------------------------------------------------------------
  describe("computeStampGate — a stale stamp makes the deploy invisible", () => {
    it("25. all three references agreeing is OK", () => {
      const g = computeStampGate({
        buildId: "3067236fbb",
        indexChatJs: "3067236fbb",
        indexStrings: "3067236fbb",
        swBuildId: "3067236fbb",
      });
      expect(g.ok).toBe(true);
    });

    it("26. any disagreeing reference fails and is named", () => {
      const g = computeStampGate({
        buildId: "3067236fbb",
        indexChatJs: "9bd0a8d6",
        indexStrings: "3067236fbb",
        swBuildId: "3067236fbb",
      });
      expect(g.ok).toBe(false);
      expect(g.detail).toContain("chat.js");
      expect(g.detail).toContain("stamp:chat");
    });

    it("27. a non-build-id buildid.txt fails closed", () => {
      expect(computeStampGate({ buildId: "", indexChatJs: "", indexStrings: "", swBuildId: "" }).ok).toBe(false);
      expect(
        computeStampGate({ buildId: "release please", indexChatJs: "x", indexStrings: "x", swBuildId: "x" }).ok,
      ).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  describe("the certified baseline on disk is usable (no network, no git)", () => {
    it("28. baseline exists, is the right schema, and covers every asset spec", () => {
      expect(fs.existsSync(MANIFEST_PATH)).toBe(true);
      const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
      expect(m.schema).toBe(SCHEMA);
      expect(m.buildId).toMatch(/^[0-9a-f]{6,40}$/);
      expect(m.stamp.consistent).toBe(true);
      for (const spec of ASSET_SPECS) {
        const a = m.assets.find((x) => x.file === spec.file);
        expect(a, spec.file + " missing from baseline").toBeTruthy();
        expect(a.sha256, spec.file + " sha256 shape").toMatch(/^[0-9a-f]{64}$/);
        expect(a.bytes).toBeGreaterThan(0);
      }
    });

    it("29. every text asset carries an unstamped fingerprint (else stamp-only drift cannot be detected)", () => {
      const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
      for (const spec of ASSET_SPECS.filter((s) => s.text === true)) {
        const a = m.assets.find((x) => x.file === spec.file);
        expect(a.sha256Unstamped, spec.file + " has no sha256Unstamped").toMatch(/^[0-9a-f]{64}$/);
      }
    });

    it("30. the baseline's own fingerprints are reproducible from the bytes on disk", () => {
      const m = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
      for (const file of ["chat.js", "sw.js", "buildid.txt"]) {
        const buf = fs.readFileSync(path.resolve(process.cwd(), "deploy/chat-web", file));
        const a = m.assets.find((x) => x.file === file);
        expect(sha256(buf), file + " sha256 drifted from baseline").toBe(a.sha256);
        expect(gitBlobId(buf), file + " git blob id drifted").toBe(a.gitBlob);
      }
    });

    it("31. --fast covers the three assets that can prove a rollback on their own", () => {
      expect(FAST_SET).toEqual(["buildid.txt", "chat.js", "sw.js"]);
      for (const f of FAST_SET) expect(ASSET_SPECS.some((s) => s.file === f)).toBe(true);
    });
  });
});
