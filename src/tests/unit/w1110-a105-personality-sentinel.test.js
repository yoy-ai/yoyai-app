/**
 * W1110-A105 — personality-handlers silent-catch sentinel (pin test)
 * [2026-11-14 re-pin] best-effort side effects (system-prompt flush,
 * provider cache clear, ollama pull progress push) were consolidated into
 * the safely() single owner — its catch carries a bounded logger.warn
 * (never silent, never throws), so no inline catch remains at the call
 * sites. Pins now assert each marker runs through the owner. A105-4 keeps
 * its inline sentinel (stdout JSON.parse comment+catch unchanged).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../ipc/personality-handlers.js");
const src = fs.readFileSync(FILE, "utf-8");
const lines = src.split("\n");

const SENTINEL = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;

function catchHasInnerSentinel(marker) {
  const idx = lines.findIndex((x) => x.includes(marker));
  if (idx === -1) return { found: false, ok: false };
  // catch may sit on the marker line OR the next line (multi-line try body)
  const seg = lines.slice(idx, idx + 2).join("\n");
  const m = seg.match(/catch\s*\([^)]*\)\s*\{([^}]*)\}/);
  const ok = !!m && SENTINEL.test(m[1]);
  return { found: true, ok, line: idx + 1, body: m ? m[1] : "(no catch nearby)" };
}

// [2026-11-14 re-pin] owner-shape check: marker call sits inside safely("…", fn)
// whose catch carries the bounded logger.warn — sentinel semantics live in the
// single owner now, not at the call site.
function runsThroughSafelyOwner(marker) {
  const idx = lines.findIndex((x) => x.includes(marker));
  if (idx === -1) return { found: false, ok: false, line: 0, body: "(marker absent)" };
  const back = lines.slice(Math.max(0, idx - 4), idx + 1).join("\n");
  const ownerCall = /safely\(/.test(back);
  const owner = src.match(/function safely\(label, fn\)\s*\{([\s\S]*?)\n\}/);
  const boundedWarn = !!owner && /logger\.warn\(`\[Personality\] \$\{label\} skipped/.test(owner[1]);
  return {
    found: true,
    ok: ownerCall && boundedWarn,
    line: idx + 1,
    body: ownerCall ? "safely() owner (bounded warn)" : "(no safely owner nearby)",
  };
}

describe("W1110-A105 personality-handlers silent-catch sentinels", () => {
  it("A105-1: system-prompt cache flush runs through the safely() single owner (bounded best-effort warn)", () => {
    const r = runsThroughSafelyOwner("_flushSystemPromptCache();");
    expect(r.found).toBe(true);
    expect(r.ok, `L${r && r.line} body=${r && r.body}`).toBe(true);
  });

  it("A105-2: provider cache clear runs through the safely() single owner (bounded best-effort warn)", () => {
    const r = runsThroughSafelyOwner("clearProviderCache()");
    expect(r.found).toBe(true);
    expect(r.ok, `L${r && r.line} body=${r && r.body}`).toBe(true);
  });

  it("A105-3: ollama-pull progress push runs through the safely() single owner (bounded best-effort warn)", () => {
    const r = runsThroughSafelyOwner('"ollama-pull-progress"');
    expect(r.found).toBe(true);
    expect(r.ok, `L${r && r.line} body=${r && r.body}`).toBe(true);
  });

  it("A105-4: stdout JSON.parse catch stays bounded (sentinel comment + logger, never silent)", () => {
    const idx = lines.findIndex((x) => x.includes("JSON.parse(trimmed)"));
    expect(idx, "stdout JSON.parse site must exist").toBeGreaterThan(-1);
    const near = lines.slice(idx, idx + 14).join("\n");
    expect(/catch/.test(near), "a catch must sit near the stdout JSON.parse").toBe(true);
    expect(/not every ollama stdout line is JSON/.test(near), "sentinel comment must travel with the catch").toBe(true);
    expect(/logger\.(warn|debug)/.test(near), "catch must route to the bounded logger (not silent)").toBe(true);
  });

  it("A105-5: module surface + handler registrations intact", () => {
    expect(src).toMatch(/module\.exports\s*=\s*function\s+registerPersonalityHandlers\s*\(/);
    for (const ch of ["save-personality", "ollama-pull"]) {
      expect(src).toMatch(new RegExp(`ipcMain\\.handle\\(\\s*["']${ch}["']`));
    }
  });
});
