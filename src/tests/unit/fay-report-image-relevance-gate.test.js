/**
 * 2026-11-06 Boss "就冇圖" — report image relevance gate.
 * resolveDocImages used to pick `0.66 + favorites` with ZERO relevance evidence,
 * so the most popular unrelated photo shipped into reports. Now a candidate must
 * prove relevance via Pixabay tag overlap with the query, else zero image.
 */
import { describe, it, beforeEach } from "vitest";
import path from "path";
import fs from "fs";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const factory = require2("../../ai/image-enrichment/document-images.js");
const httpsMod = require2("https");

function makeResolver(hits) {
  return factory.createDocumentImageResolver({
    fs,
    https: httpsMod,
    path,
    pixabaySearch: async () => ({ hits }),
    hardFilter: (h) => Boolean(h && h.webformatURL),
    downloadToTemp: async (u) => "/tmp/fake-" + String(u).split("/").pop(),
  });
}

const hit = (id, tags) => ({
  id,
  tags,
  webformatURL: "https://cdn.pixabay.com/x/" + id + ".jpg",
  imageWidth: 1200,
  imageHeight: 800,
  favorites: 10,
  user: "tester",
  pageURL: "https://pixabay.com/photos/" + id,
});

describe("resolveDocImages relevance gate (2026-11-06)", () => {
  beforeEach(() => {
    process.env.PIXABAY_API_KEY = "test-key";
  });

  it("embeds an image when tags evidence relevance", async () => {
    const r = makeResolver([hit("a", "mount fuji, japan, mountain, lake")]);
    const out = await r.resolveDocImages("Intro\n\nIMAGE_QUERY[mount fuji japan]\n\nEnd");
    expect(out).toContain("![");
    expect(out).not.toContain("IMAGE_QUERY[");
    expect(out).toContain("fake-a.jpg");
  });

  it("ships ZERO image when the top hit is unrelated", async () => {
    const r = makeResolver([hit("b", "office desk, laptop, business meeting")]);
    const out = await r.resolveDocImages("Intro\n\nIMAGE_QUERY[mount fuji japan]\n\nEnd");
    expect(out).not.toContain("!["); // no image at all
    expect(out).not.toContain("IMAGE_QUERY[");
    expect(out).toContain("Intro");
    expect(out).toContain("End");
  });

  it("picks the relevant hit, not the most popular one", async () => {
    const popularUnrelated = { ...hit("pop", "dog, puppy, pet"), favorites: 9999 };
    const relevant = { ...hit("rel", "kyoto temple, japan, shrine"), favorites: 1 };
    const r = makeResolver([popularUnrelated, relevant]);
    const out = await r.resolveDocImages("IMAGE_QUERY[kyoto temple japan]");
    expect(out).toContain("fake-rel.jpg");
    expect(out).not.toContain("fake-pop.jpg");
  });

  it("ships ZERO image for abstract report concepts", async () => {
    const r = makeResolver([hit("graph", "business, analytics, chart, dashboard")]);
    const out = await r.resolveDocImages("IMAGE_QUERY[budget overview]");
    expect(out).not.toContain("![");
    expect(out).not.toContain("IMAGE_QUERY[");
  });

  it("ships ZERO image for a CJK-only query (no verifiable tag evidence)", async () => {
    const r = makeResolver([hit("c", "mount fuji, japan, mountain")]);
    const out = await r.resolveDocImages("IMAGE_QUERY[富士山風景]");
    expect(out).not.toContain("![");
    expect(out).not.toContain("IMAGE_QUERY[");
  });

  it("strips the placeholder even when the query yields no usable hits", async () => {
    const r = makeResolver([]);
    const out = await r.resolveDocImages("A\n\nIMAGE_QUERY[mount fuji japan]\n\nB");
    expect(out).not.toContain("!["); // no image
    expect(out).not.toContain("IMAGE_QUERY["); // no leftover placeholder
  });
});
