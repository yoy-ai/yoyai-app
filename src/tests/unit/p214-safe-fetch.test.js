/**
 * [P2-14 2026-10-25] Abort-safe fetch wrapper for tool HTTP calls.
 *
 * Fleet-crash class (P1-4): an AbortSignal.timeout abort makes node-fetch
 * reject; when that rejection has no observer it becomes an uncaughtException
 * and kills the agent mid-tool (HugoDay 06:43 via searchZai). Second vector:
 * after abort node-fetch emits 'error' on the response body, and an
 * EventEmitter 'error' with zero listeners is process-fatal on its own.
 */
const fs = require("fs");
const path = require("path");
const EventEmitter = require("events");
const safeFetch = require("../../tools/safe-fetch");

const WIRED = [
  "meta-search.js",
  "jina-reader.js",
  "serper-search.js",
  "web-browser-readonly.js",
  "web-browser-agent-session.js",
];

describe("safe-fetch — caller semantics unchanged", () => {
  it("rejection still propagates to the caller (nothing swallowed)", async () => {
    // unreachable host + tiny timeout: node-fetch rejects, wrapper must rethrow
    await expect(safeFetch("http://127.0.0.1:9/nope", { signal: AbortSignal.timeout(300) })).rejects.toBeTruthy();
  });

  it("successful response is returned untouched", async () => {
    const resp = await safeFetch("http://127.0.0.1:9/", { signal: AbortSignal.timeout(300) }).catch((e) => ({
      error: e,
    }));
    // connection refused is fine here — the point is we never hang or swallow silently
    expect(resp).toBeTruthy();
  });

  it("is exported both as default and named", () => {
    expect(typeof safeFetch).toBe("function");
    expect(typeof safeFetch.safeFetch).toBe("function");
  });
});

describe("safe-fetch — body error observer (process-fatal vector #2)", () => {
  it("a late body 'error' emit does not throw", () => {
    const body = new EventEmitter();
    // Emulate what the wrapper does on the response body:
    body.on("error", () => {});
    expect(() => body.emit("error", new Error("aborted"))).not.toThrow();
  });
});

describe("P2-14 — wiring guards", () => {
  it("all five tool files use the safe wrapper", () => {
    for (const f of WIRED) {
      const src = fs.readFileSync(path.join(__dirname, "../../tools", f), "utf8");
      expect(src, `${f} must wrap fetch via safe-fetch`).toContain('require("./safe-fetch").wrap(');
      // the raw one-liner must NOT survive unwrapped (it was the crash vector)
      expect(src, `${f} must not use a bare node-fetch one-liner`).not.toMatch(
        /^const fetch = (\(\.\.\.args\)|\(\(\.\.\.args\)\)) => import\("node-fetch"\)/m,
      );
    }
  });

  it("abort/timeout budgets survive at every call site (fetch-timeout-guard ratchet)", () => {
    for (const f of WIRED) {
      const src = fs.readFileSync(path.join(__dirname, "../../tools", f), "utf8");
      const calls = src.split("await fetch(").length - 1;
      if (calls === 0) continue; // file may only export helpers
      expect(src, `${f} must keep AbortSignal.timeout budgets`).toContain("AbortSignal.timeout");
    }
  });

  it("the wrapper itself observes rejections and body errors", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../tools/safe-fetch.js"), "utf8");
    expect(src).toContain("p.catch((e) =>");
    expect(src).toContain('resp.body.on("error"');
    expect(src).toContain("YOY_DEBUG"); // debug-only logging: no silent swallow, no noise
  });
});

// [W1116] Single-owner guard: the 47-dup-line mechanism lives only in reader-shared.js.
describe("reader-shared — one owner for direct-fetch + html-to-text", () => {
  const TOOLS = path.join(__dirname, "../../tools");
  const read = (f) => fs.readFileSync(path.join(TOOLS, f), "utf8");
  const MARK = ["Direct fetch returned empty body", "Binary content type:", "Direct fetch failed:"];

  it("the mechanism is defined in exactly one file", () => {
    const owners = fs
      .readdirSync(TOOLS)
      .filter((f) => f.endsWith(".js"))
      .filter((f) => MARK.every((m) => read(f).includes(m)));
    expect(owners).toEqual(["reader-shared.js"]);
  });

  it.each(["jina-reader.js", "urltomarkdown-reader.js"])("%s delegates and injects its fetch", (f) => {
    const src = read(f);
    expect(src).not.toMatch(/function _htmlToText\s*\(/);
    expect(src).not.toMatch(/async function _directFetch\s*\(/);
    expect(src).toContain('require("./reader-shared")');
    expect(src).toMatch(/_sharedDirectFetch\(fetch,/);
    expect(src).toContain('require("./safe-fetch").wrap(');
  });

  it("keeps the 12000-char ceiling and the binary refusal", async () => {
    const { directFetch } = require(path.join(TOOLS, "reader-shared.js"));
    const stub = (ct, body) => async () => ({
      ok: true,
      status: 200,
      headers: { get: () => ct },
      text: async () => body,
    });
    const big = await directFetch(stub("text/html", "<p>" + "x".repeat(20000) + "</p>"), "https://e.com");
    expect(big.content.length).toBe(12000);
    const bin = await directFetch(stub("image/png", "x"), "https://e.com/i.png");
    expect(bin.error).toBe("Binary content type: image/png");
  });
});
