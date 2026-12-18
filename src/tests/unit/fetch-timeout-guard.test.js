import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { analyze } = require("../../../scripts/audit-fetch-timeout.cjs");

/**
 * [W49 2026-10-18] Ratchet: every plain `fetch()` in src/ must live inside a
 * function that has an abort/timeout budget (signal / AbortSignal.timeout /
 * AbortController / Promise.race / withTimeout).
 *
 * WHY THIS EXISTS: an unbounded outbound fetch does not throw on a stalled peer,
 * it just never settles — try/catch cannot see it, so the caller hangs silently.
 * Two real instances were found and fixed when this guard was written:
 *   - src/chatroom/telegram.js  _tgFetch had NO default timeout and two send
 *     call sites passed no signal at all -> Telegram send could hang forever x4.
 *   - src/tools/browser-tab-watcher.js  localhost CDP /json/list had no bound ->
 *     a hung browser stalls the watcher tick forever, tab events stop silently.
 *
 * SCOPE (deliberate): plain `fetch()` only. `x.fetch()` is excluded because it
 * also matches non-HTTP clients — e.g. imapflow's `client.fetch(searchCriteria)`
 * in src/email/gmail-sync.js, which is IMAP and has its own socket timeouts.
 * Including it would force a lying "fix" (adding a signal to an IMAP call).
 *
 * Floor assertions are mandatory (lesson 6a110d59): a scanner that silently
 * degrades to zero files must FAIL, never vacuously pass.
 */
describe("outbound fetch() timeout ratchet", () => {
  const r = analyze();

  it("parsed the whole source tree (scanner did not silently degrade)", () => {
    expect(r.parseErrors).toEqual([]);
    expect(r.filesScanned).toBeGreaterThan(600);
    expect(r.parsed).toBeGreaterThan(600);
    // If this drops, the scanner broke — not "the codebase got smaller".
    expect(r.totalPlainFetch).toBeGreaterThan(150);
  });

  it("has zero plain fetch() calls without an abort/timeout budget", () => {
    const bad = r.sites.filter((s) => s.callee === "fetch").map((s) => `${s.file}:${s.line}  ${s.snippet}`);
    expect(bad, `unguarded fetch():\n${bad.join("\n")}`).toEqual([]);
    expect(r.unguardedPlain).toBe(0);
  });

  it("keeps coverage high (guarded plain fetch count does not collapse)", () => {
    expect(r.guardedPlainFetch).toBe(r.totalPlainFetch);
    expect(r.guardedPlainFetch).toBeGreaterThan(150);
  });
});
