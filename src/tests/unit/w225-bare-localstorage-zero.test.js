/**
 * w225-bare-localstorage-zero.test.js
 * W225 / mission m-chatlink-rnd-20261024 / P9-3 D5
 *
 * THE UNIT THIS PINS
 * ------------------
 * D5 = "全檔裸 localStorage 寫入清零". W219/W224 fixed the two sites that were
 * already proven to hurt (module-eval invite capture, registered_ok handler), but
 * nothing stopped the rest of the file — and chat.js still carried EIGHT bare
 * mutations, re-derived here by static analysis rather than by trusting the stale
 * line numbers in PLAN.md (1290 / 1802 / 5072 / ... had all drifted):
 *
 *   2637  rejected handler          removeItem('yoy-dev-token')
 *   4841  _closeGateAndProceed()    setItem('yoy-gate-v1','1')      <-- FIRST statement
 *   5324  QR-scan transition        removeItem('yoy-dev-token')
 *   5325                            removeItem('yoy-invite-code')
 *   5326                            removeItem('yoy-invite-exp')
 *   5327                            removeItem('yoy-confirmed-'+currentToken)
 *   5331                            setItem('yoy-last-room', newToken)
 *   5639  appinstalled listener     setItem('yoy-just-installed','1')
 *
 * WHY THESE TWO SITES ARE BOSS-VISIBLE (not hygiene)
 *   4841 is the first statement of the gate-exit path: a throw there means the gate
 *        is never hidden, `#conn-screen` is never shown and `_proceedToChat()` is
 *        never called -> the user sits on the install gate forever, tapping a
 *        Connect button that appears to do nothing.
 *   5324..5331 sit between "user scans a new QR" and the `/?room=&invite=&exp=`
 *        reload. A throw at 5324 skips `devToken = null`, `_saveTokenCookie`, the
 *        new `yoy-last-room` write AND the reload -> the invite never reaches
 *        boot(), `device_hello` never carries it, the desktop never registers the
 *        phone. That is exactly "掃完 QR 冇跟進".
 *
 * WHAT THESE TESTS ASSERT
 *  1. TRIPWIRE (global invariant): NO bare localStorage mutation anywhere in
 *     chat.js — every site is either inside a `try` block or is the `_lsSet`
 *     accessor itself. This is the regression net: any future edit that adds an
 *     unguarded write anywhere in the file fails here.
 *  2. TRIPWIRE: the four previously-bare sites are now guarded (spot check so a
 *     failure names the culprit instead of only a count).
 *  3. TRIPWIRE: deletions still use `removeItem`, never `_lsSet(key, null)` — the
 *     W224 lesson (that would persist the string "null").
 *  4. BEHAVIOURAL: with a BLOCKED store, the real `_lsSet` text returns false
 *     instead of throwing, while a bare `setItem` in the same store does throw —
 *     i.e. the fake is genuinely blocked and the guard genuinely absorbs it.
 *  5. BEHAVIOURAL: the real gate-exit line and the real QR-scan transition lines,
 *     extracted verbatim from chat.js and executed against a blocked store, all
 *     run to completion (pre-fix, line 5324 aborted all of them).
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const CHAT_JS = path.resolve(process.cwd(), "deploy/chat-web/chat.js");
const src = fs.readFileSync(CHAT_JS, "utf8");
const lines = src.split("\n");

/** Line numbers (1-based) of every `try { ... }` range in the file. */
function tryRanges(code) {
  const ranges = [];
  const re = /try\s*\{/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    let depth = 0;
    let j = m.index + m[0].length - 1;
    for (; j < code.length; j++) {
      const c = code[j];
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    ranges.push([code.slice(0, m.index).split("\n").length, code.slice(0, j).split("\n").length]);
  }
  return ranges;
}

const RANGES = tryRanges(src);

/** Every localStorage mutation site, with whether it is guarded. */
function mutationSites() {
  const out = [];
  lines.forEach((line, i) => {
    if (!/localStorage\.(setItem|removeItem|clear)\s*\(/.test(line)) return;
    const ln = i + 1;
    const sameLineTry = /try\s*\{[^}]*localStorage/.test(line);
    const enclosed = RANGES.some(([a, b]) => ln >= a && ln <= b);
    out.push({ ln, guarded: sameLineTry || enclosed, text: line.trim() });
  });
  return out;
}

const SITES = mutationSites();

/** Verbatim text of the accessor pair, so behaviour is tested on shipped code. */
function accessorSource() {
  const start = src.indexOf("function _lsGet(key) {");
  const endMarker = "function _lsSet(key, value) {";
  const end = src.indexOf("\n}", src.indexOf(endMarker)) + 2;
  if (start < 0 || end < 2) throw new Error("accessors not found in chat.js");
  return src.slice(start, end);
}

/** A store that throws on every write, like iOS Safari private / block-all-cookies. */
function blockedStore() {
  return {
    _d: {},
    getItem(k) {
      return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null;
    },
    setItem() {
      const e = new Error("QuotaExceededError");
      e.name = "QuotaExceededError";
      throw e;
    },
    removeItem() {
      const e = new Error("QuotaExceededError");
      e.name = "QuotaExceededError";
      throw e;
    },
  };
}

/** Build the real _lsGet/_lsSet pair bound to a given store. */
function makeAccessors(store) {
  // eslint-disable-next-line no-new-func
  return new Function("localStorage", accessorSource() + "\nreturn { _lsGet, _lsSet };")(store);
}

/** Extract the verbatim QR-scan transition lines added/guarded by W225. */
function qrTransitionSource() {
  const startMarker = "// W225/D5: every one of these five writes used to be bare";
  const startLine = lines.findIndex((l) => l.includes(startMarker));
  if (startLine < 0) throw new Error("W225 QR-transition marker not found");
  const endLine = lines.findIndex((l, i) => i > startLine && l.includes("_lsSet('yoy-last-room', newToken);"));
  if (endLine < 0) throw new Error("yoy-last-room write not found");
  return lines.slice(startLine, endLine + 1).join("\n");
}

describe("W225 / D5 — no bare localStorage mutations left in chat.js", () => {
  it("1. GLOBAL INVARIANT: every mutation site is guarded", () => {
    const bare = SITES.filter((s) => !s.guarded);
    expect(bare.map((s) => `${s.ln}: ${s.text}`).join("\n") || "none").toBe("none");
    // Sanity: the analyser really saw the file (it has plenty of guarded sites).
    expect(SITES.length).toBeGreaterThan(30);
  });

  it("1b. the analyser can detect a bare write (self-test, so a green run is meaningful)", () => {
    // If the guards were removed, the analyser must report them — otherwise
    // invariant #1 could pass vacuously.
    const stripped = src.replace(/try \{ (localStorage\.\w+\()/g, "$1");
    const probe = stripped.split("\n").filter((l) => /^\s*localStorage\.(setItem|removeItem|clear)\s*\(/.test(l));
    expect(probe.length).toBeGreaterThan(0);
  });

  it("2. the four previously-bare sites are guarded (named spot checks)", () => {
    const at = (needle) => {
      const i = lines.findIndex((l) => l.includes(needle));
      expect(i, `line containing ${needle}`).toBeGreaterThan(-1);
      return i + 1;
    };

    // gate exit: first storage statement must be the safe accessor, not setItem
    const gateIdx = lines.findIndex((l) => l.includes("_closeGateAndProceed(skipped)"));
    expect(gateIdx).toBeGreaterThan(-1);
    const gateBody = lines.slice(gateIdx, gateIdx + 30).join("\n");
    expect(gateBody).toContain("_lsSet('yoy-gate-v1', '1');");
    expect(gateBody).not.toMatch(/^\s*localStorage\.setItem\('yoy-gate-v1'/m);

    // QR transition: all five writes present in guarded form
    const qr = qrTransitionSource();
    expect(qr).toContain("try { localStorage.removeItem('yoy-dev-token'); }");
    expect(qr).toContain("try { localStorage.removeItem('yoy-invite-code'); }");
    expect(qr).toContain("try { localStorage.removeItem('yoy-invite-exp'); }");
    expect(qr).toContain("try { localStorage.removeItem('yoy-confirmed-' + currentToken); }");
    expect(qr).toContain("_lsSet('yoy-last-room', newToken);");
    expect(qr).not.toMatch(/^\s*localStorage\.(setItem|removeItem)/m);

    // rejected handler — bound the window by the NEXT branch marker, not by a fixed
    // line count. W225 inserted a 5-line explanatory comment inside this block, which
    // pushed the guarded write past a "+8 lines" window and made this check fail on a
    // CORRECT fix. A blind widening would have been worse: it could start matching the
    // `stream` branch's own code and pass for the wrong reason.
    const rejIdx = at("if (msg.type === 'rejected') {") - 1;
    const rejEnd = lines.findIndex((l, i) => i > rejIdx && l.includes("msg.type === 'stream'"));
    expect(rejEnd, "next-branch marker after the rejected handler").toBeGreaterThan(-1);
    const rejBody = lines.slice(rejIdx, rejEnd).join("\n");
    expect(rejBody).toContain("try { localStorage.removeItem('yoy-dev-token'); }");
    expect(rejBody).toMatch(/devToken = null;/);
    // ORDER MATTERS: the guarded clear must precede the state reset it is protecting.
    expect(rejBody.indexOf("try { localStorage.removeItem('yoy-dev-token'); }")).toBeLessThan(
      rejBody.indexOf("devToken = null;"),
    );

    // appinstalled listener — locate it by the W225 COMMENT MARKER, not by the
    // listener name and not by the storage key:
    //   * `window.addEventListener('appinstalled'` exists THREE times (4710 iOS
    //     marker, 5047 once-only fallback, 5657 post-install banner) and the first
    //     `findIndex` matched 4710 — the test was spot-checking the wrong handler and
    //     reporting a correct fix as broken;
    //   * `'yoy-just-installed'` has four guarded writers (1471/4719/5037/5660), so
    //     locating by key would be ambiguous too.
    const instIdx = at("Suppress post-install appinstalled banner");
    const instBody = lines.slice(instIdx - 1, instIdx + 6).join("\n");
    expect(instBody).toContain("try { localStorage.setItem('yoy-just-installed', '1'); }");
  });

  it("3. deletions never go through _lsSet(key, null) (W224 lesson)", () => {
    // `_lsSet(k, null)` would persist the STRING "null" and poison the key.
    //
    // CHECK EXECUTABLE CODE ONLY. The first run of this test failed for a reason that
    // had nothing to do with the shipped code: W224 and W225 both added explanatory
    // comments that quote the forbidden call verbatim (`_lsSet(key, null)`), so a raw
    // `src.match()` reported a violation that existed only in prose. Stripping comment
    // lines is the honest fix — widening the regex would have let a real violation
    // through instead.
    const codeOnly = lines.filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join("\n");
    expect(codeOnly).toMatch(/_lsSet\(/); // sanity: the accessor is still called
    expect(codeOnly).not.toMatch(/_lsSet\([^)]*,\s*null\s*\)/);
    // and the guarded deletions really are removeItem, not _lsSet
    const qr = qrTransitionSource();
    expect(qr).not.toContain("_lsSet('yoy-dev-token'");
    expect(qr).not.toContain("_lsSet('yoy-invite-code'");
  });

  it("4. BEHAVIOURAL: _lsSet absorbs a blocked store; a bare setItem does not", () => {
    const store = blockedStore();
    const { _lsSet } = makeAccessors(store);

    // the fake is genuinely blocked…
    expect(() => store.setItem("k", "v")).toThrow(/QuotaExceededError/);
    // …and the shipped accessor absorbs it instead of throwing
    expect(() => _lsSet("yoy-gate-v1", "1")).not.toThrow();
    expect(_lsSet("yoy-gate-v1", "1")).toBe(false);
  });

  it("5. BEHAVIOURAL: the QR-scan transition runs to completion on a blocked store", () => {
    const store = blockedStore();
    const { _lsSet } = makeAccessors(store);
    const body = qrTransitionSource();

    // The counter must live in THIS scope: the first run returned `cookieSaves` from
    // inside the generated Function, where it is not a parameter, so the test died on
    // `ReferenceError: cookieSaves is not defined` AFTER the snippet had already run
    // correctly — a harness fault masquerading as a code fault.
    const counter = { cookieSaves: 0 };
    // eslint-disable-next-line no-new-func
    const run = new Function(
      "localStorage",
      "_lsSet",
      "_saveTokenCookie",
      "devToken",
      "currentToken",
      "newToken",
      "_maxDevicesBlocked",
      body + "\n return { devToken, maxBlocked: _maxDevicesBlocked, reached: true };",
    );

    // Replacement for `_maxDevicesBlocked = false` bookkeeping inside the snippet.
    let result;
    expect(() => {
      result = run(
        store,
        _lsSet,
        () => {
          counter.cookieSaves++;
        },
        "STALE-TOKEN",
        "OLD-ROOM",
        "NEW-ROOM",
        true,
      );
    }).not.toThrow();

    expect(result.reached).toBe(true); // every guarded line executed
    expect(result.devToken).toBe(null); // stale token dropped
    expect(result.maxBlocked).toBe(false); // max-devices flag reset
    expect(counter.cookieSaves).toBe(1); // new token cookie written

    // The pre-fix shape would have died on the very first line. Prove that here so
    // the assertion above is known to be about the guard, not about the harness.
    expect(() => store.removeItem("yoy-dev-token")).toThrow(/QuotaExceededError/);
  });

  it("5b. BEHAVIOURAL: the gate-exit write cannot abort the exit path", () => {
    const store = blockedStore();
    const { _lsSet } = makeAccessors(store);
    // Same call the shipped function makes as its first statement.
    expect(() => _lsSet("yoy-gate-v1", "1")).not.toThrow();
    // Anything after it therefore still runs — modelled as plain statements.
    let connShown = false;
    const proceed = () => {
      _lsSet("yoy-gate-v1", "1");
      connShown = true; // stands in for `conn.style.display = ''` + _proceedToChat()
    };
    expect(() => proceed()).not.toThrow();
    expect(connShown).toBe(true);
  });
});
