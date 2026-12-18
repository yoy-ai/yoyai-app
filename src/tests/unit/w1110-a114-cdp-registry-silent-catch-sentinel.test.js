/**
 * [W1110-A114] Pin test — cdp-registry silent-catch sentinels
 *
 * Lane: fix/cdp-registry-silent-catch-w1110
 * Re-pinned 2026-11-14 (red-test sweep): 42eb8bab8 (#2490) routed 5 of the 6
 * silent fail-open catches through the single _noteFailOpen(label, error)
 * owner; the sentinel vocabulary (best-effort / non-fatal / probe labels) now
 * lives in the _FAILOPEN_SITES table, the favicon site keeps its inline
 * comment sentinel, and the dead log-sink try shell was removed (logger.js
 * already guards). Guards re-anchored: regex pins the call-site wiring, vocab
 * assertions moved to the table entries, control-flow byte-pins unchanged.
 * Guards: evidence URL/title/shot probes, html-fallback fall-through,
 * login-poll, favicon origin derivation must stay fail-open on census
 * vocabulary, while the surrounding control flow (evidence assembly,
 * screenshot disk write, hard-error fall-through, stale-client state nulling,
 * favicon/authHint heuristics) is preserved.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tools", "cdp-registry.js");
const src = readFileSync(FILE, "utf8");

describe("[W1110-A114] cdp-registry silent-catch pins", () => {
  it("A114-0 file surface: function inventory intact", () => {
    for (const fn of [
      "captureFailureEvidence",
      "getPageRepresentation",
      "clickLoginButtonViaAX",
      "_isConnError",
      "_resetClient",
      "listTabs",
      "getActiveUrl",
    ]) {
      expect(src).toContain(`function ${fn}`);
    }
    // stale-client resilience marker comment preserved
    expect(src).toContain("Stale-client resilience");
    // single fail-open owner still defined exactly once
    expect((src.match(/function _noteFailOpen/g) || []).length).toBe(1);
  });

  it("A114-1 evidence URL probe: fail-open wired to the evidence-url entry", () => {
    const m = src.match(
      /try \{\s*\n\s*const u = await getActiveUrl\(\);\s*\n\s*if \(u && u\.ok\) evidence\.url = u\.url;\s*\n\s*\} catch \(e\) \{\s*\n\s*_noteFailOpen\("evidence-url", e\);\s*\n\s*\}/,
    );
    expect(m).not.toBeNull();
    // [RE-PIN 2026-11-14] #2927 reflowed the owner call onto its own line —
    // same wiring, multi-line shape.
    // census vocabulary moved into the site table by #2490 — pinned there
    expect(src).toContain('"evidence-url": { label: "getActiveUrl", effect: "evidence ships without url" }');
  });

  it("A114-2 evidence title probe: fail-open wired to the evidence-title entry", () => {
    const m = src.match(
      /try \{\s*\n\s*const t = await getTitle\(\);\s*\n\s*if \(t && t\.ok\) evidence\.title = t\.title;\s*\n\s*\} catch \(e\) \{\s*\n\s*_noteFailOpen\("evidence-title", e\);\s*\n\s*\}/,
    );
    expect(m).not.toBeNull();
    expect(src).toContain('"evidence-title": { label: "getTitle", effect: "evidence ships without title" }');
  });

  it("A114-3 html-fallback: fall-through sentinel preserved", () => {
    const m = src.match(
      /\} catch \(_fbErr\) \{\s*\n\s*_noteFailOpen\("html-fallback", _fbErr\); \/\/ falls through to the hard error below\s*\n\s*\}\s*\n\s*return \{ ok: false, error: "CDP page evaluate failed: "/,
    );
    expect(m).not.toBeNull();
    expect(m[0]).toContain("falls through");
    expect(src).toContain('"html-fallback": { label: "html-fallback extractor", effect: "degrades to hard error" }');
    // hard-error return preserved byte-for-byte after the sentinel
    expect(src).toContain("msg.slice(0, 300) }");
  });

  it("A114-4 nav poll fail-open + reset warn line (sink guarded upstream)", () => {
    const poll = src.match(
      /const pg = await getPageRepresentation\(\);[\s\S]{0,340}?\} catch \(e\) \{\s*\n\s*_noteFailOpen\("login-poll", e\);\s*\n\s*\}/,
    );
    expect(poll).not.toBeNull();
    expect(src).toContain('"login-poll": { label: "getPageRepresentation", effect: "poll continues until deadline" }');
    // dead try shell removed by #2490 — the warn line + upstream-guard marker remain
    const sink = src.match(/logger\?\.warn\?\.\(`\[cdp\] resetting stale client:[\s\S]{0,160}?sink already guards/);
    expect(sink).not.toBeNull();
    expect(sink[0]).toContain("resetting stale client");
    expect(sink[0]).toContain("sink already guards");
  });

  it("A114-5 favicon origin derivation: fail-open routed to bounded once-log owner", () => {
    // [RE-PIN 2026-11-17 beat-0326] #3356 (a6264fa5b) converted this
    // comment-only swallow to the bounded once-log owner. The old inline
    // sentinel comment is gone BY DESIGN, not by regression: a comment-only
    // body scores EMPTY in the audit and destroys the error. Behaviour is
    // unchanged — still fail-open, still "no origin => no favicon" — and the
    // miss is now traced once-per-site so an unparseable tab URL stays visible
    // without letting a hostile page flood the log.
    const m = src.match(/catch \(e\) \{[\s\S]{0,260}?noteOnce\("cdp-registry:listTabs:urlOrigin", e\);\s*\n\s*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("favicon");
    // http(s)-only origin heuristic preserved
    expect(src).toContain("origin = u17.origin;");
    // the old comment-only swallow must not come back
    expect(src).not.toMatch(/catch \(_\) \{\s*\n\s*\/\* plain URL parse miss/);
  });

  it("A114-6 regression: zero empty catches + single owner + control flow intact", () => {
    // no bare empty catch remains (every catch body routes or comments)
    const bare = src.match(/\} catch \((?:_|_fbErr|e)\) \{\s*\}/g);
    expect(bare).toBeNull();
    // warn-once semantics of the single owner preserved
    expect(src).toContain("further failures counted silently");
    // screenshot disk-write path preserved (evidence capture is best-effort but wired)
    expect(src).toContain('path.join(os.tmpdir(), "yoy-browser-evidence")');
    expect(src).toContain('Buffer.from(shot.screenshot, "base64")');
    // _resetClient still nulls all five stale handles (the actual reconnect lever)
    for (const key of ['"_client"', '"_activeTargetId"', '"_cdpPage"', '"_cdpRuntime"', '"_cdpDOM"', '"_cdpInput"']) {
      expect(src).toContain(`cdpState.set(${key}, null)`);
    }
    // evidence object assembly preserved
    expect(src).toContain("const evidence = { step, ts: Date.now() };");
    expect(src).toContain("if (extra) evidence.detail = extra;");
  });
});
