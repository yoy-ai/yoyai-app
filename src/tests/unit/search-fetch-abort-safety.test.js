/**
 * P1-4 abort-safety regression (2026-10-25)
 * Fleet crash class: HugoDay died 06:43:58 (uncaughtException AbortError) when
 * a 15s AbortSignal.timeout fired on a searchZai fetch — the rejection escaped
 * every caller try/catch and killed the agent; keep-agents revived it 16s later.
 * Second vector: node-fetch's abort listener emits 'error' on the response body
 * (index.js:77); an EventEmitter 'error' with zero listeners is process-fatal.
 *
 * These tests pin BOTH guards on the shared module fetch wrapper:
 *   G1 — a mid-flight abort still rejects into the caller's catch (cascade
 *        semantics unchanged) AND raises zero process-level fatal events.
 *   G2 — a response whose body is never consumed (non-ok → `continue` path)
 *        survives a late body 'error' emit.
 *   G3 — a fully-consumed response (json() finished, pipeline detached) also
 *        survives a late body 'error' emit (the exact 06:43 signature).
 *   G4 — searchZai returns null (not a throw) when its provider fetch rejects,
 *        so tieredSearch cascades to the next key/endpoint.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fetch as safeFetch, searchZai } from "../../tools/search-tiered-providers.js";

let srv;
let hangUrl; // never responds → fetch pending until abort
let okUrl; // 200 + complete JSON body
let nonOkUrl; // 429 + body (the discarded non-ok path)

const fatalEvents = [];
const onUncaught = (e) => fatalEvents.push(`UNCAUGHT:${e && e.message}`);
const onUnhandled = (e) => fatalEvents.push(`UNHANDLED:${e && (e.message || e)}`);
const grace = (ms = 200) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  srv = http.createServer((req, res) => {
    if (req.url === "/ok") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ search_result: [{ title: "t", link: "https://example.com", content: "c" }] }));
    } else if (req.url === "/nonok") {
      res.writeHead(429, { "content-type": "text/plain" });
      res.end("rate limited");
    } // else: hang forever — no response
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  hangUrl = `${base}/hang`;
  okUrl = `${base}/ok`;
  nonOkUrl = `${base}/nonok`;
});

afterAll(async () => {
  await new Promise((r) => srv.close(r));
});

beforeEach(() => {
  fatalEvents.length = 0;
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUnhandled);
});

afterEach(async () => {
  await grace();
  process.off("uncaughtException", onUncaught);
  process.off("unhandledRejection", onUnhandled);
  vi.restoreAllMocks();
});

describe("P1-4 search fetch abort-safety (HugoDay 2026-10-25 06:43 crash class)", () => {
  it("G1: wrapper carries both source-level observers (structural pin — r35 house style)", async () => {
    // Plain Node cannot reproduce the Electron 06:43 semantics (awaited
    // rejections stayed handled in every repro). What CAN be pinned: the two
    // guards exist at the wrapper source — (1) the internal fetch promise is
    // marked handled at creation, (2) the response body gets an error
    // listener before callers see it. G2/G3/G5 pin the behaviour these enable.
    const src = fs.readFileSync(path.join(__dirname, "../../tools/search-tiered-providers.js"), "utf8");
    expect(src).toContain("p.catch((e) => {");
    expect(src).toContain('resp.body.on("error", (e) => {');
    expect(src.indexOf("p.catch((e) => {")).toBeLessThan(src.indexOf("const resp = await p;")); // observer attaches BEFORE await
  });

  it("G5: caller-visible rejection contract — awaited abort still rejects into the caller's catch", async () => {
    // Cascade semantics unchanged: searchZai's try/catch still receives the
    // AbortError and continues to the next endpoint (pinned end-to-end in G4).
    let caught = null;
    try {
      await safeFetch(hangUrl, { signal: AbortSignal.timeout(60) });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect(String(caught && caught.message)).toMatch(/abort|time/i);
    await grace(300);
    expect(fatalEvents).toEqual([]);
  });

  it("G2: non-ok response body left unconsumed survives a late abort's body 'error' emit", async () => {
    const resp = await safeFetch(nonOkUrl);
    expect(resp.status).toBe(429);
    // body deliberately NOT consumed — mirrors searchZai's `!resp.ok → continue`
    resp.body.emit("error", Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
    await grace();
    expect(fatalEvents).toEqual([]);
  });

  it("G3: fully-consumed response survives a late abort's body 'error' emit (exact 06:43 signature)", async () => {
    const resp = await safeFetch(okUrl);
    const data = await resp.json();
    expect(data.search_result).toHaveLength(1);
    // json() has finished; node-fetch's abort() would now emit 'error' on the
    // detached body — with zero listeners that is an uncaughtException.
    resp.body.emit("error", Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
    await grace();
    expect(fatalEvents).toEqual([]);
  });

  it("G4: searchZai returns null (no throw) when its provider fetch aborts — cascade continues", async () => {
    // Mock node-fetch at the dynamic-import seam the wrapper uses, so searchZai's
    // hardcoded 15s timeout can be simulated instantly.
    const abortErr = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    vi.doMock("node-fetch", () => ({
      default: vi.fn(() => new Promise((_, rej) => setTimeout(() => rej(abortErr), 20))),
    }));
    vi.resetModules();
    const { searchZai: freshZai } = await import("../../tools/search-tiered-providers.js");
    const out = await freshZai("probe query", "test-key", 5);
    expect(out).toBeNull(); // caught → endpoints exhausted → null → next key in tier
    await grace();
    expect(fatalEvents).toEqual([]);
    vi.doUnmock("node-fetch");
  });

  it("G6: zai-coding keys hit the CODING endpoint first (2026-11-08 P0 routing fix)", async () => {
    // Boss directive 2026-11-08: every saved key must be used at ITS OWN
    // provider endpoint. Old fixed order [standard, coding] sent coding-plan
    // keys to the standard endpoint first — a doomed request every search.
    const ok = { search_result: [{ title: "t", link: "https://example.com", content: "c" }] };
    const calls = [];
    vi.doMock("node-fetch", () => ({
      default: vi.fn(async (url) => {
        calls.push(String(url));
        return { ok: true, status: 200, json: async () => ok };
      }),
    }));
    vi.resetModules();
    const { searchZai: freshZai } = await import("../../tools/search-tiered-providers.js");

    await freshZai("probe", "coding-key", 5, { provider: "zai-coding" });
    expect(calls[0]).toContain("/api/coding/paas/v4/web_search");

    calls.length = 0;
    await freshZai("probe", "std-key", 5, { provider: "zai" });
    expect(calls[0]).toContain("/api/paas/v4/web_search");
    expect(calls[0]).not.toContain("/coding/");
    vi.doUnmock("node-fetch");
  });

  it("G7: Qwen honours the saved DashScope endpoint (2026-11-08 P1 endpoint fix)", async () => {
    // Old code hardcoded dashscope-intl, silently ignoring China-region /
    // custom workspace baseURLs saved with the key. Now entry.endpoint wins.
    const ok = { choices: [{ message: { content: "answer" } }] };
    const calls = [];
    vi.doMock("node-fetch", () => ({
      default: vi.fn(async (url) => {
        calls.push(String(url));
        return { ok: true, status: 200, json: async () => ok };
      }),
    }));
    vi.resetModules();
    const { searchQwen: freshQwen } = await import("../../tools/search-tiered-providers.js");

    await freshQwen("probe", "key", 5, { endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1" });
    expect(calls[0]).toBe("https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");

    calls.length = 0;
    await freshQwen("probe", "key", 5, { endpoint: "https://api.example.cn" });
    expect(calls[0]).toBe("https://api.example.cn/compatible-mode/v1/chat/completions");

    calls.length = 0;
    await freshQwen("probe", "key", 5, null); // no saved endpoint → intl default
    expect(calls[0]).toContain("dashscope-intl.aliyuncs.com");
    vi.doUnmock("node-fetch");
  });
});
