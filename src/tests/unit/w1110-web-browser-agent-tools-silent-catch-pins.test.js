/**
 * [2026-11-10] web-browser-agent-tools silent-catch answers — pin test (07:40 tick)
 *
 * Locks the five audit-cleared sites in src/tools/web-browser-agent-tools.js
 * (census 1292→1287, file 5→0):
 *   1-3. web_agent_start teardown trio → ONE owner `_dropAgentSession(why)` (beat 11:29)
 *   4. web_agent_start CDP port scan        → expected sentinel (port refused, tries next)
 *   5. web_agent_type heal fall-through     → expected sentinel (original error returned below)
 *
 * All five are intentional swallows (cleanup paths / scan-loop mechanics /
 * heal fall-through where the ORIGINAL error is returned to the caller).
 * Convention: globals style — no vitest import, vi.* NOT jest.* (r110 lesson).
 *
 * Anti-neutering: each assertion requires the full sentinel comment text, not
 * just a catch keyword — reverting any body back to a bare `/* ignore *​/`
 * or `/* try next port *​/` comment fails the pin.
 */
// [hugo debt 2026-11-20] the local reader (fs + path + SRC const + function src)
// was byte-identical across the w1110 pin trio (tools/tasks/readonly) — a
// debt-scan dup family. Single owner: helpers/repo-file-reader.js read()
// (r11x precedent, 2026-11-19). Siblings migrate one file per tick
// (r102-lift policy). src() call sites stay byte-identical via one binding.
const { read } = require("./helpers/repo-file-reader");
const src = () => read("src/tools/web-browser-agent-tools.js");

describe("w1110 web-browser-agent-tools silent-catch pins (5 sites)", () => {
  test("teardown trio shares ONE owner that bounds-log close failures", () => {
    const s = src();
    expect(s).toMatch(/async function _dropAgentSession\(why\) \{/);
    expect(s).toMatch(/catch \(e\) \{\s*_warnAgent\("close:" \+ why/);
    expect(s).toMatch(/makeWarnOnce\("lane-b"\)/);
    expect(s).toMatch(/await _dropAgentSession\("reuse-fail"\)/);
    expect(s).toMatch(/await _dropAgentSession\("tier-switch"\)/);
    expect(s).toMatch(/await _dropAgentSession\("dead-handle"\)/);
  });

  test("anti-neutering: the copy-pasted teardown blocks did not come back", () => {
    const s = src();
    // [BU-gap U2 re-anchor 2026-11-29] teardown trio now routes the page-drop
    // through _setAgentPage(null) (download-ledger arming wrapper, G11) — the
    // single-owner contract is intact, only the source shape moved:
    //   S._agentBrowser = null; _setAgentPage(null); S._agentTier = null;
    // must appear EXACTLY once (inside _dropAgentSession), and a direct
    // `S._agentPage =` write may exist ONLY inside _setAgentPage itself —
    // a returning copy-pasted teardown block would trip one of both.
    expect((s.match(/S\._agentBrowser = null;\s*_setAgentPage\(null\);\s*S\._agentTier = null;/g) || []).length).toBe(
      1,
    );
    expect((s.match(/S\._agentPage =/g) || []).length).toBe(1); // sole direct write: inside _setAgentPage
    expect((s.match(/_setAgentPage\(/g) || []).length).toBe(5); // def + 4 call sites (teardown/reconcile x2/isolated)
  });

  test("CDP port-scan refusal carries an 'expected' sentinel", () => {
    const s = src();
    expect(s).toMatch(/catch \(e\) \{\s*\/\* expected: port refused — CDP scan tries next port \*\/\s*\}/);
  });

  test("type heal fall-through carries an 'expected' sentinel and still returns the original error", () => {
    const s = src();
    expect(s).toMatch(
      /catch \{\s*\/\* expected: heal failed — original error returned to caller below \(non-fatal to flow\) \*\/\s*\}\s*return \{ ok: false, error: `Type failed on/,
    );
  });

  test("anti-neutering: no bare '/* ignore */' catch remains in the swept start/teardown zones", () => {
    const s = src();
    // the three pre-fix EMPTY bodies were literally `/* ignore */` inside web_agent_start teardown
    const zone = s.slice(s.indexOf("web_agent_start"), s.indexOf("web_agent_confirm"));
    expect(zone).not.toMatch(/catch \(e2?\) \{\s*\/\* ignore \*\/\s*\}/);
    expect(zone).not.toMatch(/catch \(e\) \{\s*\/\* try next port \*\/\s*\}/);
  });
});
