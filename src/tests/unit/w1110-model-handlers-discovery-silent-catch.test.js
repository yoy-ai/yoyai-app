/**
 * W1110 pin — model-handlers discovery catches must never be bare EMPTY.
 *
 * A failed discovery (bad baseURL / DNS / TLS / 5s timeout) collapsed into the
 * same "not running" copy as "server is off", with zero diagnostics — a URL typo
 * is indistinguishable from server-off for user and support alike. Behaviour is
 * intentionally unchanged, visibility only; which swallows must be covered and
 * the one-warn-per-source bound are owned by the assertions below, not prose.
 */
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "ipc", "model-handlers.js");
const src = fs.readFileSync(SRC, "utf8");

// One owner for literal pins: omit `times` for "at least once", pass n for exact.
function expectPinned(literal, times) {
  const n = src.split(literal).length - 1;
  if (times === undefined) expect(n).toBeGreaterThan(0);
  else expect(n).toBe(times);
}

describe("W1110 model-handlers discovery catches", () => {
  it("has zero bare `catch (_) {}` swallows left in the file", () => {
    expect(src).not.toMatch(/catch\s*\(\s*_\s*\)\s*\{\s*\}/);
  });

  it("defines the warn-once helper once and routes all three swallows through it", () => {
    expectPinned("function _warnDiscoveryOnce(", 1);
    expectPinned("const _discoveryWarned = new Set();");
    expectPinned("if (_discoveryWarned.has(source)) return;");
    for (const s of ["ollama-discovery", "lmstudio-discovery", "canonical-realpath"]) {
      expectPinned(`_warnDiscoveryOnce("${s}", e)`);
    }
  });

  it("keeps every user-facing discovery message byte-identical", () => {
    for (const msg of [
      "Ollama not running or not reachable — start Ollama and try again",
      "LM Studio not running or server not started — enable the server in LM Studio and try again",
    ])
      expectPinned(msg);
  });
});

describe("W1110 model-handlers discovery warning is real and bounded", () => {
  it("warns ONCE for a failing ollama discovery and still returns the same copy", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const handlers = new Map();
      const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
      const register = require(SRC);
      register(ipcMain, { chatWithAI: async () => ({ success: false }), modelProbe: null });
      const fn = handlers.get("fetch-models");
      // Port 1 refuses instantly — exercises the failure catch, not the happy
      // path — and the repeat is what makes the warn-once bound provable.
      const call = () => fn({}, { provider: "ollama", apiKey: "", baseURL: "http://127.0.0.1:1" });
      const results = [await call(), await call()];
      for (const r of results) expect(r.success).toBe(false);
      expect(results[0].error).toContain("Ollama not running");
      const discoveryWarns = warn.mock.calls.filter((c) => String(c[0]).includes("ollama-discovery"));
      expect(discoveryWarns).toHaveLength(1); // bounded, not per-call spam
    } finally {
      warn.mockRestore();
    }
  });
});
