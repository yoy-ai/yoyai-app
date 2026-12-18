/**
 * U2 (2026-11-06 AME Image-UX): zero-image telemetry — Boss wants the
 * "寧願冇圖，零圖合法" policy MEASURABLE. Every suppressed image must count
 * WHY (work-content / topic-miss / no-vision-proof / no-tag-evidence / …)
 * and every delivered image is counted too, per surface (chat / doc).
 * Under vitest the telemetry module skips file appends and reads the
 * in-process counters, so these tests are deterministic and never touch
 * the per-user <data dir>/logs/image-ux/.
 */
import { describe, it, beforeEach } from "vitest";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const facade = require2("../../ai/image-enrichment.js");
const telemetry = require2("../../ai/image-enrichment/telemetry.js");
const docFactory = require2("../../ai/image-enrichment/document-images.js");
const httpsMod = require2("https");
const path = require2("path");
const fsMod = require2("fs");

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

describe("U2 zero-image telemetry (chat path)", () => {
  beforeEach(() => {
    telemetry._resetForTest();
    facade.resetState();
    delete process.env.PIXABAY_API_KEY;
  });

  it("counts work-content suppression (Boss: git/report replies get no image)", () => {
    const out = facade.maybeEnrich({
      replyText: "git log shows the last 5 commits on the branch, HEAD is clean.",
      userText: "睇下 git log",
    });
    // async fn returns a promise; await it
    return Promise.resolve(out).then((md) => {
      if (md) throw new Error("expected suppression");
      const s = telemetry.getStats();
      if ((s.byReason["work-content"] || 0) !== 1)
        throw new Error("work-content not counted: " + JSON.stringify(s.byReason));
      if (s.bySurface.chat !== 1) throw new Error("surface not chat");
    });
  });

  it("counts topic-miss for casual non-topic replies", async () => {
    const md = await facade.maybeEnrich({
      replyText: "好，我已經記低咗，仲有咩想加落去？",
      userText: "加埋呢句",
    });
    if (md) throw new Error("expected suppression");
    const s = telemetry.getStats();
    if (!s.byReason["topic-miss"]) throw new Error("topic-miss not counted: " + JSON.stringify(s.byReason));
  });

  it("counts frequency guard for image-y topic below the 5-reply cadence", async () => {
    const md = await facade.maybeEnrich({
      replyText: "Mount Fuji 同河口湖係經典行程，溫泉酒店可以住一晚。",
      userText: "日本行程點排好",
    });
    if (md) throw new Error("expected frequency suppression on fresh state");
    const s = telemetry.getStats();
    if (!s.byReason["frequency"]) throw new Error("frequency not counted: " + JSON.stringify(s.byReason));
  });

  it("counts cooldown while cooling down", async () => {
    const st = facade._createState();
    st.cooldownUntil = Date.now() + 60_000;
    facade._setState(st);
    const md = await facade.maybeEnrich({
      replyText: "Tokyo ramen street food is amazing, the restaurant district is great.",
      userText: "食乜好",
    });
    if (md) throw new Error("expected suppression");
    const s = telemetry.getStats();
    if (!s.byReason["cooldown"]) throw new Error("cooldown not counted: " + JSON.stringify(s.byReason));
  });

  it("counts user-opt-out and persists the opt-out for the session", async () => {
    const md = await facade.maybeEnrich({
      replyText: "京都紅葉季節啱啱好，庭園夜景一流。",
      userText: "唔好再出圖，唔使配圖",
    });
    if (md) throw new Error("expected suppression");
    const s = telemetry.getStats();
    if (!s.byReason["user-opt-out"]) throw new Error("user-opt-out not counted");
    // second call → opted-out state, still zero images
    const md2 = await facade.maybeEnrich({
      replyText: "北海道滑雪場雪質一流。",
      userText: "仲有冇雪場?",
    });
    if (md2) throw new Error("opt-out must persist");
    const s2 = telemetry.getStats();
    if (!s2.byReason["opted-out"]) throw new Error("opted-out not counted");
  });

  it("counts a cache-hit DELIVERY per surface", async () => {
    process.env.PIXABAY_API_KEY = "test-key";
    const st = facade._createState();
    st.replyCount = 9; // past the 5-reply cadence
    st.cache.set("mount fuji", { md: "\n\n![Mount Fuji](/tmp/fuji.jpg)\n📷 Photo by x (Pixabay)", ts: Date.now() });
    facade._setState(st);
    const md = await facade.maybeEnrich({
      replyText: "行程最尾兩日去 Mount Fuji 同河口湖影相。",
      userText: "日本行程點排好",
    });
    if (!md || !md.includes("/tmp/fuji.jpg")) throw new Error("cache-hit should deliver");
    const s = telemetry.getStats();
    if (s.delivered.chat !== 1) throw new Error("delivered not counted: " + JSON.stringify(s.delivered));
  });

  it("facade.resetState does NOT wipe telemetry (durable across image-state resets)", () => {
    facade.maybeEnrich({ replyText: "git status is clean", userText: "git status" });
    facade.resetState();
    const s = telemetry.getStats();
    if (!s.byReason["work-content"]) throw new Error("telemetry must survive image-state reset");
  });
});

describe("U2 zero-image telemetry (doc path)", () => {
  beforeEach(() => {
    telemetry._resetForTest();
    process.env.PIXABAY_API_KEY = "test-key";
  });

  it("counts abstract-subject when the query is a report concept", async () => {
    const r = makeResolver({ hits: [hit("a", "business meeting, office")] });
    // every token must hit _ABSTRACT_QUERY ("quarterly" would slip through as concrete)
    const out = await r.resolveDocImages("Report\n\nIMAGE_QUERY[summary report overview data]\n\nEnd");
    if (out.includes("IMAGE_QUERY[")) throw new Error("placeholder must be stripped");
    if (out.includes("!([")) throw new Error("no image expected");
    const s = telemetry.getStats();
    if (!s.byReason["abstract-subject"]) throw new Error("abstract-subject not counted: " + JSON.stringify(s.byReason));
    if (s.bySurface.doc !== 1) throw new Error("surface not doc");
  });

  it("counts no-tag-evidence when zero tag overlap with the query tokens", async () => {
    const r = makeResolver({ hits: [hit("b", "sunset, beach, ocean")] });
    const out = await r.resolveDocImages("Doc\n\nIMAGE_QUERY[quantum entanglement laboratory]\n\nEnd");
    if (out.includes("IMAGE_QUERY[")) throw new Error("placeholder must be stripped");
    const s = telemetry.getStats();
    if (!s.byReason["no-tag-evidence"]) throw new Error("no-tag-evidence not counted: " + JSON.stringify(s.byReason));
  });

  it("counts DELIVERED when tag evidence passes the relevance gate", async () => {
    const r = makeResolver({ hits: [hit("c", "mount fuji, japan, mountain")] });
    const out = await r.resolveDocImages("Trip\n\nIMAGE_QUERY[mount fuji japan]\n\nEnd");
    if (!out.includes("fake-c.jpg")) throw new Error("expected embed, got: " + out);
    const s = telemetry.getStats();
    if (s.delivered.doc !== 1) throw new Error("delivered.doc not counted: " + JSON.stringify(s.delivered));
  });

  it("counts error when the provider explodes (fail-closed = zero image)", async () => {
    const r = makeResolver({ searchThrows: true });
    const out = await r.resolveDocImages("Doc\n\nIMAGE_QUERY[mount fuji japan]\n\nEnd");
    if (out.includes("IMAGE_QUERY[")) throw new Error("placeholder must be stripped");
    const s = telemetry.getStats();
    if (!s.byReason["error"]) throw new Error("error not counted: " + JSON.stringify(s.byReason));
  });

  it("counts no-key without touching the provider", async () => {
    delete process.env.PIXABAY_API_KEY;
    // sandbox HOME: this machine has a real ~/.env.pixabay that _resolveDocKey
    // would otherwise pick up — hide it so the no-key path actually fires.
    const oldHome = process.env.HOME;
    const sandbox = fsMod.mkdtempSync("/tmp/u2-nokey-home-");
    process.env.HOME = sandbox;
    try {
      const r = makeResolver({ hits: [hit("d", "mount fuji")] });
      const out = await r.resolveDocImages("Doc\n\nIMAGE_QUERY[mount fuji japan]\n\nEnd");
      if (out.includes("IMAGE_QUERY[")) throw new Error("placeholder must be stripped");
      const s = telemetry.getStats();
      if (!s.byReason["no-key"]) throw new Error("no-key not counted: " + JSON.stringify(s.byReason));
    } finally {
      process.env.HOME = oldHome;
      try {
        fsMod.rmSync(sandbox, { recursive: true, force: true });
      } catch (e) {
        // Bounded note, not a guard: cleanup is best-effort by contract, but a
        // failed rmSync must not vanish silently (it would leak a /tmp sandbox)
        // and must not mask the assertion above — `force` already covers ENOENT.
        console.warn("[fay-image-ux-telemetry] sandbox cleanup failed: " + String(e && e.message).slice(0, 120));
      }
    }
  });
});

describe("U2 telemetry.getStats shape", () => {
  beforeEach(() => telemetry._resetForTest());

  it("aggregates totals across surfaces and days", () => {
    telemetry.recordZeroImage("work-content", "chat", "t1");
    telemetry.recordZeroImage("no-tag-evidence", "doc", "t2");
    telemetry.recordImageDelivered("chat");
    const s = telemetry.getStats();
    if (s.totalZero !== 2) throw new Error("totalZero=" + s.totalZero);
    if (s.totalDelivered !== 1) throw new Error("totalDelivered=" + s.totalDelivered);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date)) throw new Error("bad date shape: " + s.date);
    if (Object.keys(telemetry.REASONS).length < 19) throw new Error("reason taxonomy shrunk");
  });
});
