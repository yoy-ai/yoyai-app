/**
 * C2 (2026-11-06 AME Image-UX): end-to-end smoke of the three Boss scenarios
 * through the REAL maybeEnrich pipeline (intent gate → query build → provider
 * → vision proof → deliver), not just unit-level gateIntent.
 *
 *   ① casual 「今晚食乜好」 — image-worthy topic past the gate → exactly one
 *     image DELIVERED (explicit user ask; vision proof unavailable so the only
 *     legal ship path is the hinted curated top hit per Boss rule G3), with
 *     U4 attribution and telemetry delivered count.
 *   ② 「幫我睇 git log」 — work-content hard block → ZERO image; the provider
 *     must not even be called (Boss: 「就冇圖」).
 *   ③ Tokyo travel reply — provider returns hits but there is NO vision proof
 *     and NO user ask → fail-closed ZERO image (寧缺勿濫, 零圖合法).
 *
 * Determinism (zero network, zero real-cache writes):
 *   - Pixabay/Unsplash via the module test hook (_setSearchHooksForTest)
 *   - vision-client stubbed via require cache BEFORE first facade require
 *     (same seam proven in fay-image-ux-attribution.test.js)
 *   - download URL is http://127.0.0.1:1/... (port 1 → instant ECONNREFUSED,
 *     so _downloadToCache fails fast and no file ever lands in ~/.img-cache)
 */
import { describe, it, beforeEach, afterAll } from "vitest";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);

const facadePath = require2.resolve("../../ai/image-enrichment.js");
const telemetryPath = require2.resolve("../../ai/image-enrichment/telemetry.js");
const vcPath = require2.resolve("../../tools/vision-client.js");

// Stub the vision client BEFORE first facade require so visionScore always
// returns null (no relevance proof available in this smoke).
const VISION_STUB = {
  analyzeImageUrls: async () => {
    throw new Error("vision unavailable in C2 smoke");
  },
};
require2.cache[vcPath] = {
  id: vcPath,
  filename: vcPath,
  loaded: true,
  exports: VISION_STUB,
};

const facade = require2(facadePath);
const telemetry = require2(telemetryPath);

const DEAD_URL = "http://127.0.0.1:1/c2-smoke-dead.jpg"; // port 1 → instant refuse
const HIT = {
  id: "c2-hit-1",
  tags: "ramen noodle tokyo street food japan",
  webformatURL: DEAD_URL,
  imageWidth: 1200,
  imageHeight: 800,
  favorites: 42,
  user: "c2photographer",
  pageURL: "https://pixabay.com/photos/c2-smoke/",
};

let searchCalls = 0;
function stubPixabay() {
  facade._setSearchHooksForTest({
    pixabay: async () => {
      searchCalls++;
      return { hits: [HIT] };
    },
    unsplash: async () => ({ hits: [] }),
  });
}

function statePastFrequency() {
  const st = facade._createState();
  st.replyCount = 9; // ≥ CFG.EVERY_N-1 → past the 1-per-5-replies cadence
  facade._setState(st);
  return st;
}

describe("C2 E2E smoke — three Boss scenarios through the real chat pipeline", () => {
  beforeEach(() => {
    telemetry._resetForTest();
    facade.resetState();
    facade._setSearchHooksForTest({ pixabay: null, unsplash: null });
    // 2026-11-06: maybeEnrich resolves the key BEFORE the hook seam, so an
    // absent key short-circuits with reason "no-key" and the stubbed provider is
    // never reached. A dummy key satisfies the gate only — the hook still owns
    // every network call, so this stays zero-network.
    process.env.PIXABAY_API_KEY = "c2-smoke-dummy-key";
    searchCalls = 0;
  });

  afterAll(() => {
    delete process.env.PIXABAY_API_KEY;
  });

  it("scenario ① casual dinner talk + user ask → one image DELIVERED with attribution", async () => {
    stubPixabay();
    statePastFrequency();
    const md = await facade.maybeEnrich({
      replyText: "今晚食 ramen 好，Tokyo 嘅深夜拉麵檔最正，湯底濃郁。",
      userText: "今晚食乜好？俾張圖我睇下",
    });
    if (!md) throw new Error("casual food talk with explicit ask should deliver");
    if (searchCalls !== 1) throw new Error("provider should be called exactly once: " + searchCalls);
    if (md.includes("IMAGE_QUERY[")) throw new Error("no placeholder may leak into chat");
    if (!md.includes("Photo by") || !md.includes("Pixabay"))
      throw new Error("U4 attribution missing in delivered md: " + md);
    const s = telemetry.getStats();
    if ((s.delivered.chat || 0) !== 1) throw new Error("delivered.chat not counted: " + JSON.stringify(s.delivered));
  });

  it("scenario ② git log request → work-content hard block → ZERO image, provider untouched", async () => {
    stubPixabay();
    statePastFrequency();
    const md = await facade.maybeEnrich({
      replyText: "搞掂，git log 有 3 個 commit，全部已 push，vitest 全綠。",
      userText: "幫我睇下 git log",
    });
    if (md) throw new Error("work-content must NEVER ship an image (Boss 「就冇圖」)");
    if (searchCalls !== 0) throw new Error("provider must not even be called on work-content: " + searchCalls);
    const s = telemetry.getStats();
    if ((s.byReason["work-content"] || 0) !== 1)
      throw new Error("work-content not counted: " + JSON.stringify(s.byReason));
  });

  it("scenario ③ Tokyo travel reply, hits exist but no vision proof → fail-closed ZERO", async () => {
    stubPixabay(); // plenty of tokyo hits — still must NOT deliver
    statePastFrequency();
    const md = await facade.maybeEnrich({
      replyText: "Tokyo Tower 夜景一流，Shibuya 行完可以去淺草寺，行程好順。",
      userText: "日本旅行啱啱出發，有咩推介？",
    });
    if (md) throw new Error("no vision proof must fail closed — 零圖合法");
    const s = telemetry.getStats();
    if ((s.byReason["no-vision-proof"] || 0) !== 1)
      throw new Error("no-vision-proof not counted: " + JSON.stringify(s.byReason));
    if ((s.delivered.chat || 0) !== 0) throw new Error("nothing should be delivered: " + JSON.stringify(s.delivered));
  });
});
