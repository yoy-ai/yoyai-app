"use strict";

/**
 * W1109 — relay-pm-stream silent-catch pins (AME heartbeat 2026-11-09 20:26).
 *
 * Two EMPTY catch bodies in the live-stream family swallowed failures with zero
 * trace:
 *   L100 `catch (_) { /* checkpoint 係加分項 *\/ }`  — a throwing step payload
 *        killed step-progress UI silently (no log line, no user signal).
 *   L211 `catch (_se) { /* ignore stream errors *\/ }` — the OUTERMOST guard for
 *        every live chunk. A throw here froze the user's bubble mid-turn with
 *        nothing in the logs, making "stream died" undebuggable.
 *
 * Contract pinned here:
 *   A. census contract — the file has ZERO EMPTY catch bodies (same rule the
 *      audit script enforces, evaluated with espree on the real source).
 *   B. a throwing step payload is logged (logger.debug) and never propagates
 *      out of the step handler.
 *   C. a throwing window/IPC layer during a chunk is logged (logger.warn) and
 *      never propagates out of the chunk handler.
 *   D. the happy paths are untouched: a normal chunk still emits stream-chunk
 *      with isFirst true→false, and a null chunk still marks stream-done.
 *
 * Behaviour-only assertions on D prove the fix is observability-only.
 */

const fs = require("fs");
const path = require("path");
const espree = require("espree");

const REPO = path.join(__dirname, "..", "..", "..");
const TARGET = path.join(REPO, "src", "chatroom", "relay-pm-stream.js");
const src = fs.readFileSync(TARGET, "utf8");

// ── electron stub, injected BEFORE the module under test loads ──────────────
// relay-pm-stream is CJS and does `require("electron")`; the npm package only
// exports a binary path under plain node, so BrowserWindow is undefined. We
// pre-seed the module cache with a controllable stub so both the happy path and
// the throw path are deterministic (no reliance on Node/Electron internals).
const electronPath = require.resolve("electron");
const bw = { getAllWindows: () => [] };
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: { BrowserWindow: bw },
};

const logger = require("../../runtime/logger");
const { createPmStreamHandlers } = require("../../chatroom/relay-pm-stream");

/** Minimal relay instance — handlers are invoked with `this` = relay. */
const makeRelay = (sent) => ({
  yoyLinkRef: null,
  telegramRef: null,
  _sent: sent,
});

/** Fake BrowserWindow that records stream-chunk IPC payloads. */
function installWindow(sent, { throwOnGet = false } = {}) {
  const win = { webContents: { send: (ch, payload) => sent.push({ ch, payload }) } };
  bw.getAllWindows = () => {
    if (throwOnGet) throw new Error("boom-window");
    return [win];
  };
  return win;
}

describe("W1109 relay-pm-stream silent catches", () => {
  // ── A. census contract ────────────────────────────────────────────────────
  test("A1: no EMPTY catch body remains in relay-pm-stream.js", () => {
    const ast = espree.parse(src, {
      ecmaVersion: "latest",
      sourceType: "script",
      loc: true,
      range: true,
    });
    const empty = [];
    (function walk(node) {
      if (!node || typeof node.type !== "string") return;
      if (node.type === "CatchClause") {
        const body = node.body && node.body.body ? node.body.body : [];
        if (body.length === 0) empty.push(node.loc.start.line);
      }
      for (const k of Object.keys(node)) {
        if (k === "parent") continue;
        const v = node[k];
        if (Array.isArray(v))
          for (const c of v)
            if (c && c.type) walk(c);
            else if (v && typeof v.type === "string") walk(v);
      }
    })(ast);
    expect(empty).toEqual([]);
  });

  test("A2: both trails exist in source (debug for step, warn for stream)", () => {
    expect(src).toContain("[Relay] step checkpoint skipped, main flow unaffected:");
    expect(src).toContain("[Relay] stream chunk handler error (turn continues, stream may stall):");
    expect(src).not.toContain("/* ignore stream errors */");
    expect(src).not.toContain("/* checkpoint 係加分項，絕唔可以炸主流程 */");
  });

  // ── B. step checkpoint failure is traced, not swallowed ───────────────────
  test("B1: throwing step payload logs debug and does not propagate", () => {
    const spy = vi.spyOn(logger, "debug").mockImplementation(() => {});
    const h = createPmStreamHandlers.call(makeRelay([]), "topic-1");
    const hostile = {
      get stepNumber() {
        throw new Error("boom-step");
      },
    };
    expect(() => h._yarOnStep(hostile)).not.toThrow();
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls.some((c) => String(c[0]).includes("boom-step"))).toBe(true);
    spy.mockRestore();
  });

  // ── C. outermost stream guard is traced ───────────────────────────────────
  test("C1: throwing window layer during a chunk logs warn and does not propagate", () => {
    const sent = [];
    installWindow(sent, { throwOnGet: true });
    const spy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const h = createPmStreamHandlers.call(makeRelay(sent), "topic-2");
    expect(() => h._yarOnStream("hello boss")).not.toThrow();
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.calls.some((c) => String(c[0]).includes("boom-window"))).toBe(true);
    spy.mockRestore();
  });

  // ── D. happy paths unchanged (fix is observability-only) ──────────────────
  test("D1: normal chunk still emits stream-chunk with isFirst true then false", () => {
    const sent = [];
    installWindow(sent);
    const h = createPmStreamHandlers.call(makeRelay(sent), "topic-3");
    h._yarOnStream("第一段");
    h._yarOnStream("第二段");
    const chunks = sent.filter((e) => e.ch === "stream-chunk");
    expect(chunks.length).toBe(2);
    expect(chunks[0].payload.isFirst).toBe(true);
    expect(chunks[1].payload.isFirst).toBe(false);
    expect(chunks[0].payload.topicId).toBe("topic-3");
    expect(chunks.map((c) => c.payload.chunk).join("")).toBe("第一段第二段");
    // topic:status streaming fires exactly once, on the first chunk
    expect(sent.filter((e) => e.ch === "topic:status").length).toBe(1);
  });

  test("D2: null chunk still marks stream-done", () => {
    const sent = [];
    installWindow(sent);
    const h = createPmStreamHandlers.call(makeRelay(sent), "topic-4");
    expect(h._yarStreamDone).toBe(false);
    h._yarOnStream(null);
    expect(h._yarStreamDone).toBe(true);
  });

  test("D3: internal-memory leak suppression still works (no regression)", () => {
    const sent = [];
    installWindow(sent);
    const h = createPmStreamHandlers.call(makeRelay(sent), "topic-5");
    h._yarOnStream("正常開頭。");
    h._yarOnStream("RELEVANT FACTS: secret");
    const reset = sent.filter((e) => e.ch === "stream-chunk" && e.payload.reset === true);
    expect(reset.length).toBe(1);
    expect(reset[0].payload.chunk).toBe("");
    // everything after the signature is suppressed
    const after = sent.slice(sent.indexOf(reset[0]) + 1);
    expect(after.filter((e) => e.ch === "stream-chunk").length).toBe(0);
  });
});
