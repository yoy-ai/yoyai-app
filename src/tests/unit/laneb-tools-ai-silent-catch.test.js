/**
 * [LaneB 2026-11-09] Pin tests — tools/ai tier silent-catch fixes (Bible §5).
 *
 * Pins the warn-once surfaces added this batch against regression:
 *   1. image-enrichment: relay getKey() throw → warn once, env key rescues,
 *      delivery unaffected (fail-open unchanged)
 *   2. pixabay search throw → telemetry records reason "error" (with provider
 *      tag) instead of masquerading as "no-hits"
 *   3. unsplash search throw → same distinction on the fallback provider
 *   4. telemetry log write failure → warn once per process, in-process
 *      counters keep counting (audit trail degrade is VISIBLE)
 *   5. unsplash-provider key-file read failure → warn, returns null
 *      (fail-open "no key" unchanged)
 *   6. cold-start-guard: broken onFailoverHint callback → non-throwing warn;
 *      the empty_completion_cold_start sentinel MUST still throw (failover
 *      cascade behaviour pinned)
 *
 * All tests drive the REAL functions with crafted failures — no mocks of the
 * code under test. Provider I/O is stubbed via the existing _setSearchHooksForTest
 * seam; vision client is stubbed to throw (deterministic hinted path).
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { createRequire } from "module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require2 = createRequire(import.meta.url);
const facade = require2("../../ai/image-enrichment.js");
const telemetry = require2("../../ai/image-enrichment/telemetry.js");
const createUnsplashProvider = require2("../../ai/image-enrichment/unsplash-provider.js");
const { raiseColdStartEmptyCompletion } = require2("../../runtime/sdk/cold-start-guard.js");
const visionClient = require2("../../tools/vision-client.js");

// Deterministic: vision scoring must fail closed inside the test (no real LLM).
visionClient.analyze = async () => {
  throw new Error("no vision in test");
};
visionClient.analyzeImageUrls = async () => {
  throw new Error("no vision in test");
};

const PX_HIT = {
  id: 111,
  tags: "mount fuji volcano japan",
  webformatURL: "http://127.0.0.1:1/px-111.jpg", // instant connection-refused
  imageWidth: 1200,
  imageHeight: 800,
  favorites: 10,
  user: "Hiro Tanaka",
  pageURL: "https://pixabay.com/photos/111",
};

const CHAT = {
  replyText: "行程最尾兩日去 Mount Fuji 同河口湖影相。",
  userText: "俾張富士山圖我", // hinted path
};

function captureWarn() {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.map((x) => String(x)).join(" "));
  return {
    lines,
    joined: () => lines.join("\n"),
    restore: () => {
      console.warn = orig;
    },
  };
}

beforeEach(() => {
  telemetry._resetForTest();
  facade.resetState();
  delete process.env.UNSPLASH_ACCESS_KEY;
  globalThis.__yoyImageUxAppendWarned = false;
  globalThis.__yoyImgEnrichWarnedGetKey = false;
  globalThis.__yoyImgEnrichWarnedEnvPixabay = false;
});

afterAll(() => {
  delete process.env.PIXABAY_API_KEY;
  delete process.env.UNSPLASH_ACCESS_KEY;
  delete process.env.YOY_IMAGE_UX_LOG_DIR;
  facade._setSearchHooksForTest({ pixabay: null, unsplash: null });
});

describe("LaneB tools/ai silent-catch pins (Bible §5, 2026-11-09)", () => {
  it("1. relay getKey() throwing: warns once, env key rescues, delivery unaffected", async () => {
    process.env.PIXABAY_API_KEY = "env-rescue-key";
    facade._setSearchHooksForTest({
      pixabay: async () => ({ hits: [PX_HIT] }),
      unsplash: null,
    });
    const w = captureWarn();
    const md = await facade.maybeEnrich({
      ...CHAT,
      getKey: () => {
        throw new Error("relay config boom");
      },
    });
    w.restore();
    if (!md) throw new Error("expected delivery via env-key rescue");
    if (!md.includes("Photo by")) throw new Error("delivery missing credit: " + md);
    if (!w.joined().includes("relay getKey() threw")) {
      throw new Error("missing getKey warn: " + w.joined());
    }
    // [debt 2026-11-14] Pin narrowed to this test's documented intent: the
    // getKey warn fires exactly once. Total-line-count===1 incidentally pinned
    // the INNER silent catches (vision analyze / cache setup) staying silent;
    // those now surface through their single owner (_warnCaught at the caller),
    // so this scenario legitimately emits more than one bounded warn.
    const keyWarns = w.lines.filter((l) => l.includes("relay getKey() threw"));
    if (keyWarns.length !== 1) throw new Error("getKey warn must fire exactly once, got: " + w.joined());
  });

  it("2. pixabay search throw: counted as 'error', Unsplash fallback STILL delivers (fail-open pinned)", async () => {
    process.env.PIXABAY_API_KEY = "k";
    process.env.UNSPLASH_ACCESS_KEY = "u";
    facade._setSearchHooksForTest({
      pixabay: async () => {
        throw new Error("pixabay 500");
      },
      unsplash: async () => ({ hits: [PX_HIT] }),
    });
    const md = await facade.maybeEnrich({ ...CHAT });
    if (!md) throw new Error("fallback delivery must survive pixabay throw");
    if (!md.includes("Photo by")) throw new Error("delivery missing credit: " + md);
    const stats = telemetry.getStats();
    if (stats.byReason.error !== 1) {
      throw new Error("pixabay throw must count exactly 1 error, got: " + JSON.stringify(stats.byReason));
    }
    if (stats.byReason["no-hits"]) {
      throw new Error("throw+fallback-delivery must not record no-hits: " + JSON.stringify(stats.byReason));
    }
  });

  it("3. unsplash search throw: recorded as 'error' with provider tag (terminal zero stays no-hits)", async () => {
    process.env.PIXABAY_API_KEY = "k";
    process.env.UNSPLASH_ACCESS_KEY = "u"; // key must resolve or unsplash is skipped entirely
    facade._setSearchHooksForTest({
      pixabay: async () => ({ hits: [] }),
      unsplash: async () => {
        throw new Error("unsplash 429");
      },
    });
    await facade.maybeEnrich({ ...CHAT });
    const stats = telemetry.getStats();
    if (stats.byReason.error !== 1) {
      throw new Error("unsplash throw must count exactly 1 error, got: " + JSON.stringify(stats.byReason));
    }
    if (stats.byReason["no-hits"] !== 1) {
      throw new Error("terminal zero must stay no-hits, got: " + JSON.stringify(stats.byReason));
    }
  });

  it("4. telemetry log write failure: warns once, in-process counters keep counting", () => {
    const roDir = path.join(os.tmpdir(), "laneb-telemetry-ro-" + Date.now());
    fs.mkdirSync(roDir, { recursive: true });
    fs.chmodSync(roDir, 0o500); // read-only for owner → append EACCES
    process.env.YOY_IMAGE_UX_LOG_DIR = roDir;
    const wasVitest = process.env.VITEST;
    delete process.env.VITEST; // _isTest() gate: allow the real append path
    const w = captureWarn();
    try {
      telemetry.recordZeroImage("no-key", "chat", "disk-full probe");
      telemetry.recordZeroImage("no-key", "chat", "disk-full probe 2");
    } finally {
      w.restore();
      process.env.VITEST = wasVitest;
      fs.chmodSync(roDir, 0o700);
    }
    const hits = w.lines.filter((l) => l.includes("telemetry log write failed"));
    if (hits.length !== 1) {
      throw new Error("warn-once expected exactly 1, got " + hits.length + ": " + w.joined());
    }
    const stats = telemetry.getStats();
    if (stats.byReason["no-key"] !== 2) {
      throw new Error("counters must keep counting under VITEST gate, got: " + JSON.stringify(stats.byReason));
    }
    fs.rmSync(roDir, { recursive: true, force: true });
  });

  it("5. unsplash key-file unreadable: warns, returns null (fail-open 'no key' unchanged)", () => {
    const fakeFs = {
      existsSync: () => true,
      readFileSync: () => {
        throw Object.assign(new Error("EACCES: key file locked"), { code: "EACCES" });
      },
    };
    const provider = createUnsplashProvider({
      https: {},
      fs: fakeFs,
      path,
      CFG: { CANDIDATES: 8, TIMEOUT_MS: 4000 },
    });
    const w = captureWarn();
    const key = provider.resolveUnsplashKey();
    w.restore();
    if (key !== null) throw new Error("expected null key, got: " + key);
    if (!w.joined().includes("key file unreadable")) {
      throw new Error("missing key-file warn: " + w.joined());
    }
  });

  it("6. cold-start-guard: broken onFailoverHint warns but sentinel STILL throws (failover cascade pinned)", () => {
    const w = captureWarn();
    let threw = null;
    try {
      raiseColdStartEmptyCompletion({
        ctx: {
          onFailoverHint: () => {
            throw new Error("hint cb dead");
          },
        },
        selected: { label: "TestProvider" },
        provider: "t",
        modelName: "m",
      });
    } catch (e) {
      threw = e;
    }
    w.restore();
    if (!threw || !String(threw.message).includes("empty_completion_cold_start")) {
      throw new Error("sentinel must still throw, got: " + threw);
    }
    if (!w.joined().includes("onFailoverHint callback threw")) {
      throw new Error("missing hint-callback warn: " + w.joined());
    }
  });
});
