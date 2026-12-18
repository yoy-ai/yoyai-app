/**
 * U4 (2026-11-06 AME Image-UX): attribution — Boss requires every delivered
 * photo to carry its author credit "Photo by <author> (Pixabay/Unsplash)",
 * on BOTH surfaces (chat reply + report DOCX). Unsplash additionally requires
 * the download-trigger event to fire (Unsplash API guidelines).
 *
 * Determinism: provider search is stubbed via _setSearchHooksForTest; the
 * vision client is stubbed to throw (→ null scores → hinted 0.7 path); the
 * image download URL points at 127.0.0.1:1 (instant refuse, no network).
 * Never touches real providers or ~/. workspace files.
 */
import { describe, it, beforeEach } from "vitest";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const facade = require2("../../ai/image-enrichment.js");
const telemetry = require2("../../ai/image-enrichment/telemetry.js");
const docFactory = require2("../../ai/image-enrichment/document-images.js");
const providerFactory = require2("../../ai/image-enrichment/unsplash-provider.js");
const visionClient = require2("../../tools/vision-client.js");
const httpsMod = require2("https");
const path = require2("path");
const fsMod = require2("fs");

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

const U_HIT = {
  id: 222,
  tags: "mount fuji sunrise japan",
  webformatURL: "http://127.0.0.1:1/u-222.jpg", // instant connection-refused
  imageWidth: 1200,
  imageHeight: 800,
  favorites: 10,
  user: "Aya Suzuki",
  pageURL: "https://unsplash.com/photos/222",
  _provider: "unsplash",
};

function makeResolver({ hits, searchThrows } = {}) {
  return docFactory.createDocumentImageResolver({
    fs: fsMod,
    https: httpsMod,
    path,
    pixabaySearch: searchThrows
      ? async () => {
          throw new Error("pixabay down");
        }
      : async () => ({ hits: hits || [] }),
    hardFilter: (h) => Boolean(h && h.webformatURL),
    downloadToTemp: async (u) => "/tmp/fake-" + String(u).split("/").pop(),
  });
}

function setHooks({ pixabay, unsplash } = {}) {
  facade._setSearchHooksForTest({
    pixabay: pixabay ? async () => ({ hits: pixabay }) : null,
    unsplash: unsplash ? async () => ({ hits: unsplash }) : null,
  });
}

const CHAT = {
  replyText: "行程最尾兩日去 Mount Fuji 同河口湖影相。",
  userText: "俾張富士山圖我", // HINT_PAT (俾…圖) without HINT_META → hinted
};

describe("U4 attribution (chat path)", () => {
  beforeEach(() => {
    telemetry._resetForTest();
    facade.resetState();
    facade._setSearchHooksForTest({ pixabay: null, unsplash: null });
    delete process.env.PIXABAY_API_KEY;
    delete process.env.UNSPLASH_ACCESS_KEY;
  });

  it("Pixabay delivery credits 'Photo by <author> (Pixabay)'", async () => {
    process.env.PIXABAY_API_KEY = "test-key";
    setHooks({ pixabay: [PX_HIT] });
    const md = await facade.maybeEnrich({ ...CHAT });
    if (!md) throw new Error("expected delivery (hinted path)");
    if (!md.includes("Photo by ")) throw new Error("missing 'Photo by' credit: " + md);
    if (!md.includes("Hiro Tanaka")) throw new Error("missing author name: " + md);
    if (!md.includes("via Pixabay")) throw new Error("missing source: " + md);
  });

  it("Unsplash delivery credits 'Photo by <author> (Unsplash)'", async () => {
    process.env.PIXABAY_API_KEY = "test-key";
    process.env.UNSPLASH_ACCESS_KEY = "test-unsplash-key"; // deterministic provider switch
    setHooks({ pixabay: [], unsplash: [U_HIT] }); // Pixabay zero hits → Unsplash fallback
    const md = await facade.maybeEnrich({ ...CHAT });
    if (!md) throw new Error("expected delivery via Unsplash fallback");
    if (!md.includes("Photo by ")) throw new Error("missing 'Photo by' credit: " + md);
    if (!md.includes("Aya Suzuki")) throw new Error("missing author name: " + md);
    if (!md.includes("via Unsplash")) throw new Error("missing source: " + md);
  });
});

describe("U4 attribution (doc path)", () => {
  beforeEach(() => {
    telemetry._resetForTest();
  });

  it("DOCX embed caption carries '— Photo by <author> (Pixabay)'", async () => {
    const resolve = makeResolver({ hits: [{ ...PX_HIT, webformatURL: "https://cdn.pixabay.com/x/111.jpg" }] });
    const out = await resolve.resolveDocImages("body text\n\nIMAGE_QUERY[Mount Fuji]\n\nend");
    const m = out.match(/!\[([^\]]*)\]/);
    if (!m) throw new Error("no image embed emitted: " + out);
    const alt = m[1];
    if (!alt.includes("Photo by Hiro Tanaka")) throw new Error("doc caption lacks author credit: " + alt);
    if (!alt.includes("(Pixabay)")) throw new Error("doc caption lacks source: " + alt);
  });
});

describe("U4 Unsplash download-trigger (static contract)", () => {
  beforeEach(() => {
    facade._setSearchHooksForTest({ pixabay: null, unsplash: null });
    delete process.env.UNSPLASH_ACCESS_KEY;
  });

  it("facade exposes the trigger log (provable attribution)", () => {
    const log = facade._unsplashTrackLog;
    if (!Array.isArray(log)) throw new Error("_unsplashTrackLog must be an array");
  });

  it("provider factory wires the injected https into search (guideline trigger path)", () => {
    const sentinel = {};
    const provider = providerFactory({ https: sentinel, fs: fsMod, path, CFG: {} });
    if (provider._httpsRef() !== sentinel) throw new Error("injected https not wired into provider");
  });

  it("trigger log stays empty in tests (no key, no dlLocation → no fire)", async () => {
    if (process.env.UNSPLASH_ACCESS_KEY) throw new Error("env leaked into test");
    const before = facade._unsplashTrackLog.length;
    await facade.maybeEnrich({ replyText: "git status is clean", userText: "git status" });
    if (facade._unsplashTrackLog.length !== before) throw new Error("trigger fired without key");
  });
});
