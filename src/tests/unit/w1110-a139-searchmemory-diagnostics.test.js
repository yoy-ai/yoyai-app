// w1110-a139-searchmemory-diagnostics.test.js — [2026-11-10] W1110-A139
//
// WHY THIS EXISTS — sibling-path parity gap inside ONE file:
//   src/main/ai-chat-helpers.js exports loadMemory() and searchMemory().
//   loadMemory() got the W58 per-file tolerance + diagnostics (corrupt counter,
//   per-file console.warn naming the file, summary warn). searchMemory() — the
//   OTHER reader of the exact same MEMORY_DIR — kept a bare, comment-only empty
//   catch plus an outer catch that swallowed the error and returned [].
//
//   Consequence before this fix: a memory search that returned nothing was
//   indistinguishable from "all memory files are torn", with ZERO forensic
//   trail — the precise failure class W58 was written to kill, left open on the
//   sibling path. Memory search feeds recall_context / DCI, so a silent [] reads
//   as "the user has no memories" rather than "memory is broken".
//
// WHAT THIS GUARDS (A139-1..7) — behaviour is UNCHANGED; only observability:
//   1. returns the same matching payloads as before (no behaviour drift)
//   2. clean directory => zero console.warn noise (no chatty hot path)
//   3. one corrupt file => the surviving match is still returned (tolerance)
//   4. the per-file warn names the offending file + carries the reason
//   5. a corrupt summary warn reports corrupt/total (W58 shape parity)
//   6. unreadable MEMORY_DIR => still returns [] but is NO LONGER SILENT
//   7. a hostile query (non-string) still never throws out of searchMemory
//
// Contract note: searchMemory must never throw — callers treat [] as "no hits".

const fs = require("fs");
const os = require("os");
const path = require("path");
// vitest globals:true (vitest.config.js L61) — no `require("vitest")`; that
// throws "Vitest cannot be imported in a CommonJS module using require()".
const registerAiChatHelpers = require("../../main/ai-chat-helpers");

function makeCtx(memoryDir) {
  return {
    loadConfig: () => ({}),
    performAPIRequest: async () => ({}),
    relayState: {},
    fs,
    path,
    MEMORY_DIR: memoryDir,
  };
}

// single owner for "drop bytes into MEMORY_DIR" — writeJson and the deliberately
// torn fixtures below are the same act with a different encoder.
const writeRaw = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text, "utf8");

function writeJson(dir, name, value) {
  writeRaw(dir, name, JSON.stringify(value));
}

describe("W1110-A139 — searchMemory diagnostics parity with loadMemory (W58)", () => {
  let dir;
  let ctx;
  let warn;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "a139-mem-"));
    ctx = makeCtx(dir);
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.warn("[w1110-a139] teardown rm failed:", err && err.message);
    }
  });

  function helpers() {
    return registerAiChatHelpers(ctx);
  }

  // single owner for "what searchMemory actually said" — was 3 copies of the
  // same warn.mock.calls.map(...) ritual, which drifted apart on each edit.
  const warned = () => warn.mock.calls.map((c) => String(c[0]));

  it("A139-1: returns the same matching payloads as before (no behaviour drift)", () => {
    writeJson(dir, "conversation-a.json", { note: "boss likes 廣東話" });
    writeJson(dir, "conversation-b.json", { note: "unrelated topic" });
    writeJson(dir, "conversation-c.json", { note: "boss said 廣東話 again" });

    const out = helpers().searchMemory("廣東話");
    expect(Array.isArray(out)).toBe(true);
    expect(out).toHaveLength(2);
    expect(out).toEqual([{ note: "boss likes 廣東話" }, { note: "boss said 廣東話 again" }]);
  });

  it("A139-2: a clean directory produces zero console.warn noise", () => {
    writeJson(dir, "conversation-a.json", { note: "hello" });
    helpers().searchMemory("hello");
    expect(warn).not.toHaveBeenCalled();
  });

  it("A139-3: one corrupt file does not kill the surviving match", () => {
    writeJson(dir, "conversation-good.json", { note: "keep me 廣東話" });
    // NOTE: searchMemory only parses a file when its RAW text matches the query,
    // so a torn file can only be seen (and dropped) on a query it would have
    // matched — which is exactly the dangerous case: a real hit silently lost.
    writeRaw(dir, "conversation-torn.json", '{"note":"also 廣東話 but truncated"');

    const out = helpers().searchMemory("廣東話");
    expect(out).toEqual([{ note: "keep me 廣東話" }]);
  });

  it("A139-4: the per-file warn NAMES the offending file and carries the reason", () => {
    writeRaw(dir, "conversation-torn.json", '{"note":"anything but truncated"');
    helpers().searchMemory("anything");

    const perFile = warned().find((m) => m.includes("conversation-torn.json"));
    expect(perFile).toBeTruthy();
    expect(perFile).toContain("[memory] searchMemory skipped");
    // the reason is carried, not just the filename — read the tail after the
    // separator instead of pinning a byte count that any rewording breaks.
    const reason = perFile.slice(perFile.indexOf(": ") + 2).trim();
    expect(reason).not.toBe("");
  });

  it("A139-5: corrupt summary reports corrupt/total (W58 shape parity)", () => {
    writeJson(dir, "conversation-ok.json", { note: "fine" });
    writeRaw(dir, "conversation-torn.json", '{"note":"fine but truncated"');

    helpers().searchMemory("fine");

    expect(warned().some((m) => m.includes("searchMemory skipped 1/2 file(s)"))).toBe(true);
  });

  it("A139-6: an unreadable MEMORY_DIR still returns [] but is NO LONGER silent", () => {
    ctx.MEMORY_DIR = path.join(dir, "does-not-exist");

    const out = helpers().searchMemory("anything");
    expect(out).toEqual([]);

    expect(warned().some((m) => m.includes("[memory] searchMemory failed"))).toBe(true);
  });

  it("A139-7: a hostile/non-string query never throws out of searchMemory", () => {
    writeJson(dir, "conversation-a.json", { note: "hello" });

    const h = helpers();
    expect(() => h.searchMemory(null)).not.toThrow();
    expect(() => h.searchMemory(undefined)).not.toThrow();
    expect(Array.isArray(h.searchMemory(null))).toBe(true);
  });
});
