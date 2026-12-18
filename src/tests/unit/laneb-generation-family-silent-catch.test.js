/**
 * [LaneB 2026-11-09] Pin tests — generation family silent-catch fixes (Bible §5).
 *
 * Pins the warn-once/counter surfaces added this batch against regression:
 *   1. music-gen httpsGet/httpsPost: provider returns non-JSON body →
 *      resolves { status, body: raw } (fail-open UNCHANGED) + counter counts
 *      every hit + console.warn fires EXACTLY once per process.
 *   2. video-gen httpsGet/httpsPost: same contract on the video money path.
 *   3. video-gen localImageToDataURI: unreadable image → null (fail-open
 *      unchanged) + counter + warn-once.
 *   4. vision-client-http _httpsRequest: 2xx non-JSON body → raw-string
 *      resolve unchanged + counter + warn-once; non-2xx still REJECTS.
 *   5. vision-client-http _parseJsonResponse: brace-recovery give-up →
 *      { raw } return unchanged + counter + warn-once.
 *   6. Regression: VALID JSON bodies parse normally, counters untouched —
 *      the happy path pays no visibility tax.
 *
 * All tests drive the REAL functions. Only the https.request I/O boundary is
 * stubbed (fake res with crafted status/body) — no mocks of code under test.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { EventEmitter } from "node:events";

const require2 = createRequire(import.meta.url);
const https = require2("https");
const musicGen = require2("../../tools/music-gen.js");
const videoGen = require2("../../tools/video-gen.js");
const vchProto = require2("../../tools/vision-client-http.js");

// ── I/O boundary stub: https.request → fake res emitting a crafted body ─────
const realRequest = https.request;
function stubHttps(statusCode, body) {
  https.request = (opts, cb) => {
    const res = new EventEmitter();
    res.statusCode = statusCode;
    cb(res); // listeners attach synchronously
    queueMicrotask(() => {
      res.emit("data", Buffer.from(body));
      res.emit("end");
    });
    return { setTimeout() {}, on() {}, write() {}, end() {} };
  };
}

let warnLines;
let realWarn;
beforeEach(() => {
  // fresh warn-once + counter state per test (process-global by design)
  for (const k of [
    "__yoyMusicGenNonJsonWarned",
    "__yoyVideoGenNonJsonWarned",
    "__yoyVideoGenImageUriWarned",
    "__yoyVisionNonJson2xxWarned",
    "__yoyVisionParseGiveUpWarned",
  ])
    delete globalThis[k];
  musicGen.__laneBCounters.nonJsonProviderBody = 0;
  videoGen.__laneBCounters.nonJsonProviderBody = 0;
  videoGen.__laneBCounters.localImageToDataUriFailed = 0;
  vchProto.__setLaneBCountersForTest({ nonJson2xxBody: 0, unparseableJsonish: 0 });
  warnLines = [];
  realWarn = console.warn;
  console.warn = (...a) => warnLines.push(a.join(" "));
});
afterEach(() => {
  https.request = realRequest;
  console.warn = realWarn;
});

describe("[LaneB batch4] music-gen provider non-JSON body", () => {
  it("httpsGet: raw-body fail-open unchanged, counter counts every hit, warn fires once", async () => {
    stubHttps(502, "<html>Bad Gateway</html>");
    const r1 = await musicGen.__laneBHttpsGet("https://provider.example/poll");
    const r2 = await musicGen.__laneBHttpsGet("https://provider.example/poll");
    expect(r1).toEqual({ status: 502, body: "<html>Bad Gateway</html>" });
    expect(r2.status).toBe(502); // fail-open contract PINNED
    expect(musicGen.__laneBCounters.nonJsonProviderBody).toBe(2); // counts EVERY hit
    const warns = warnLines.filter((l) => l.includes("[MusicGen]"));
    expect(warns.length).toBe(1); // warn-once PINNED
    expect(warns[0]).toContain("non-JSON");
  });

  it("httpsPost: same contract on the POST money path", async () => {
    stubHttps(200, "upstream rate limited — try later");
    const r = await musicGen.__laneBHttpsPost("https://provider.example/gen", { q: "x" }, {});
    expect(r).toEqual({ status: 200, body: "upstream rate limited — try later" });
    expect(musicGen.__laneBCounters.nonJsonProviderBody).toBe(1);
    expect(warnLines.some((l) => l.includes("[MusicGen]") && l.includes("non-JSON"))).toBe(true);
  });

  it("regression: valid JSON body parses normally — counter untouched, no warn", async () => {
    stubHttps(200, JSON.stringify({ ok: true, audio: "mp3" }));
    const r = await musicGen.__laneBHttpsGet("https://provider.example/poll");
    expect(r.body).toEqual({ ok: true, audio: "mp3" });
    expect(musicGen.__laneBCounters.nonJsonProviderBody).toBe(0);
    expect(warnLines.length).toBe(0);
  });
});

describe("[LaneB batch4] video-gen money-path degrades", () => {
  it("httpsGet/httpsPost: non-JSON provider body → raw fallback + counter + warn-once", async () => {
    stubHttps(503, "<html>Service Unavailable</html>");
    const g = await videoGen.__laneBHttpsGet("https://provider.example/task");
    const p = await videoGen.__laneBHttpsPost("https://provider.example/gen", { prompt: "x" }, {});
    expect(g.body).toBe("<html>Service Unavailable</html>");
    expect(p.status).toBe(503); // fail-open contract PINNED
    expect(videoGen.__laneBCounters.nonJsonProviderBody).toBe(2);
    const warns = warnLines.filter((l) => l.includes("[VideoGen]"));
    expect(warns.length).toBe(1); // warn-once PINNED
  });

  it("localImageToDataURI: unreadable image → null (fail-open unchanged) + counter + warn-once", async () => {
    const r1 = await videoGen.__laneBLocalImageToDataURI("/nonexistent/yoy-laneb-test.png");
    const r2 = await videoGen.__laneBLocalImageToDataURI("/nonexistent/yoy-laneb-test2.png");
    expect(r1).toBe(null);
    expect(r2).toBe(null); // null return PINNED — generation continues text-only
    expect(videoGen.__laneBCounters.localImageToDataUriFailed).toBe(2);
    const warns = warnLines.filter((l) => l.includes("[VideoGen]") && l.includes("localImageToDataURI"));
    expect(warns.length).toBe(1);
  });

  it("regression: valid JSON body parses normally — no visibility tax on the happy path", async () => {
    stubHttps(200, JSON.stringify({ status: "succeeded", video: "mp4" }));
    const r = await videoGen.__laneBHttpsGet("https://provider.example/task");
    expect(r.body).toEqual({ status: "succeeded", video: "mp4" });
    expect(videoGen.__laneBCounters.nonJsonProviderBody).toBe(0);
    expect(warnLines.length).toBe(0);
  });
});

describe("[LaneB batch4] vision-client-http parse degrades", () => {
  function makeClient() {
    const c = Object.create(vchProto);
    c._timeout = 100;
    return c;
  }

  it("_httpsRequest: 2xx non-JSON body → raw-string resolve (fail-open unchanged) + counter + warn-once", async () => {
    stubHttps(200, "<html>gateway melted</html>");
    const r1 = await makeClient()._httpsRequest("https://vision.example/v1", { method: "POST", body: "{}" });
    const r2 = await makeClient()._httpsRequest("https://vision.example/v1", { method: "POST", body: "{}" });
    expect(r1).toBe("<html>gateway melted</html>");
    expect(r2).toBe("<html>gateway melted</html>"); // raw resolve PINNED
    const s = vchProto.__getLaneBCountersForTest();
    expect(s.nonJson2xxBody).toBe(2);
    const warns = warnLines.filter((l) => l.includes("[VisionHTTP]"));
    expect(warns.length).toBe(1); // warn-once PINNED
    expect(warns[0]).toContain("2xx body is not JSON");
  });

  it("_httpsRequest regression: non-2xx still REJECTS with HTTP status (fail-closed contract pinned)", async () => {
    stubHttps(500, "boom");
    await expect(
      makeClient()._httpsRequest("https://vision.example/v1", { method: "POST", body: "{}" }),
    ).rejects.toThrow("HTTP 500");
    expect(vchProto.__getLaneBCountersForTest().nonJson2xxBody).toBe(0);
    expect(warnLines.length).toBe(0);
  });

  it("_parseJsonResponse: brace-recovery give-up → { raw } return unchanged + counter + warn-once", () => {
    const c = makeClient();
    const text = '```json\n{"ok": truncated-oops}\n```';
    const r = c._parseJsonResponse(text);
    expect(r).toEqual({ raw: text }); // { raw } fail-open PINNED
    expect(vchProto.__getLaneBCountersForTest().unparseableJsonish).toBe(1);
    expect(warnLines.some((l) => l.includes("[VisionHTTP]") && l.includes("JSON-ish"))).toBe(true);
  });

  it("_parseJsonResponse regression: fenced JSON still recovers — no counter, no warn", () => {
    const c = makeClient();
    const r = c._parseJsonResponse('```json\n{"ok": true}\n```');
    expect(r).toEqual({ ok: true });
    expect(warnLines.length).toBe(0);
    expect(vchProto.__getLaneBCountersForTest().unparseableJsonish).toBe(0);
  });
});
