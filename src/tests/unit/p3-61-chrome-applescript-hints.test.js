/**
 * P3-61 — the Chrome AppleScript lane: three error shapes that produced either
 * the WRONG advice or no advice at all.
 *
 * Fleet evidence (2026-10-27 → 2026-10-28, six agent failure logs):
 *   4× -1723 `Access not allowed`
 *   3× `Invalid tab index entered. (9)`
 *   9× `Invalid index` (7 Brian, 2 GraceRoy)
 *   3× -1700 coercion
 *
 * The important one is the misroute: `-1723` was folded into the P3-26 COMPILE
 * rule, so
 *   `’t get "(function(){ … querySelectorAll … })()" in tab 9. Access not allowed. (-1723)`
 * was answered with "this is a compile error, the script never ran, rename `st`".
 * That script compiled and ran; Chrome REFUSED the `execute javascript` command
 * because "Allow JavaScript from Apple Events" is off. Renaming identifiers
 * cannot fix a permission, so the model retried the same call.
 *
 * Dictionary claims below are read off the INSTALLED dictionary on this box:
 *   `sdef /Applications/Google Chrome.app` → `window` has `active tab index`
 *   (acTI, integer, writable) and `active tab` (acTa, read-only tab), while the
 *   `tab` class declares only id/title/URL/loading — NO `index`. That absence is
 *   exactly what emits `Can't make index of «class acTa» … (-1700)`.
 *
 * Every failure string is byte-accurate from the logs (curly apostrophes
 * included: macOS localizes the message and the wrapper truncates the prefix).
 */

const { shellHint, HINTS } = require("../../runtime/shell-hints.js");

/** GraceRoy 2026-10-28T13:32:34Z — note the truncated `’t get` prefix. */
const JS_1723 =
  'Exit code 1 with no stderr. Last output:\n’t get "(function(){ const alts=[...document.querySelectorAll(' +
  "'link[rel=alternate]')].map(l=>({hl:l.hreflang})); return JSON.stringify({url:location.href}); })()\" " +
  "in tab 9. Access not allowed. (-1723)";

/** Same class, full prefix (the shape most likely in a fresh log). */
const JS_1723_FULL =
  '26:32: execution error: Google Chrome got an error: Can’t get "document.body.innerText.substring(0,2500)" ' +
  "in tab 3. Access not allowed. (-1723)";

/** Brian 2026-10-28T03:05Z — a -1723 that is NOT about JS execution. */
const PROPERTY_1723 = "73:82: syntax error: Can’t get left of b. Access not allowed. (-1723)";

const TAB_INDEX_9 = "35:76: execution error: Google Chrome got an error: Invalid tab index entered. (9)";

const TAB_MISSING_1719 =
  "45:48: execution error: Google Chrome got an error: Can’t get tab 2 of window 2. Invalid index. (-1719)";

const COERCE_1700 =
  '240:245: execution error: Can’t make index of «class acTa» of window 1 of application "Google Chrome" ' +
  "into type Unicode text. (-1700)";

const SPECIFIER_1700 =
  '184:230: execution error: Google Chrome got an error: Can’t make application "Google Chrome" into ' +
  "type specifier. (-1700)";

const COMPILE_2741 = "89:91: syntax error: Expected expression but found “st”. (-2741)";

describe("P3-61 -1723 is a refusal, not a compile error", () => {
  test("the JS-execution shape names the setting, not the parser", () => {
    const h = shellHint(JS_1723, "");
    expect(h).toMatch(/Allow JavaScript from Apple Events/);
    expect(h).toMatch(/not a compile error/);
    // the old, actively harmful advice must be gone
    expect(h).not.toMatch(/COMPILE error/);
    expect(h).not.toMatch(/reserved word|`stx`/);
  });

  test("the same shape with an untruncated prefix routes identically", () => {
    expect(shellHint(JS_1723_FULL, "")).toBe(shellHint(JS_1723, ""));
  });

  test("a -1723 that names a property gets the dictionary answer instead", () => {
    const h = shellHint(PROPERTY_1723, "");
    expect(h).toMatch(/refused this event|does not exist on that object/);
    expect(h).toMatch(/sdef|dictionary/);
    // must NOT claim a JavaScript permission problem for a property error
    expect(h).not.toMatch(/Allow JavaScript from Apple Events/);
  });

  test("ordering is load-bearing: the JS shape is matched before the bare code", () => {
    const idxJs = HINTS.findIndex((r) => /in \(\?:tab\|window\|front window\)/i.test(String(r.re)));
    const idxBare = HINTS.findIndex(
      (r) =>
        /^\/Access not allowed\\\.\?\\s\*\\\(-1723\\\)\/i$/.test(String(r.re)) ||
        (/Access not allowed/.test(String(r.re)) && !/tab\|window/.test(String(r.re))),
    );
    expect(idxJs).toBeGreaterThan(-1);
    expect(idxBare).toBeGreaterThan(idxJs);
  });

  test("the compile rule no longer claims -1723 (regression: P3-26)", () => {
    const compile = HINTS.find((r) => /-2741/.test(String(r.re)));
    expect(compile).toBeTruthy();
    expect(String(compile.re)).not.toMatch(/-1723/);
    // and a real compile error still routes to the compile hint
    expect(shellHint(COMPILE_2741, "")).toMatch(/COMPILE error/);
  });
});

describe("P3-61 Chrome tab indexes drift", () => {
  test("`Invalid tab index entered. (9)` names the 1-based drift", () => {
    const h = shellHint(TAB_INDEX_9, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/1-based/);
    expect(h).toMatch(/count of tabs|repeat with/);
    expect(h).toMatch(/active tab index/);
  });

  test("a vanished tab index (-1719) is the same class, not an Accessibility problem", () => {
    const h = shellHint(TAB_MISSING_1719, "");
    expect(h).toMatch(/1-based/);
    expect(h).not.toMatch(/Accessibility/);
    expect(h).not.toMatch(/app is not running/);
  });

  test("a missing WINDOW still gets the enumerate-the-app hint (unchanged)", () => {
    const h = shellHint("12:20: execution error: Can’t get window 2. Invalid index. (-1719)", "");
    expect(h).toMatch(/Enumerate before addressing/);
  });
});

describe("P3-61 -1700 is a coercion failure", () => {
  test("`index of active tab` → the dictionary has no `index` on a tab", () => {
    const h = shellHint(COERCE_1700, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/coercion/);
    expect(h).toMatch(/active tab index/);
  });

  test("`can't make application … into type specifier` names the dialect mix", () => {
    const h = shellHint(SPECIFIER_1700, "");
    expect(h).toMatch(/JXA|specifier/);
  });
});

describe("P3-61 does not over-fire", () => {
  test("ordinary shell output still gets no hint", () => {
    expect(shellHint("total 8\ndrwxr-xr-x  2 root wheel  64 Oct 28 09:00 bin", "")).toBeNull();
  });

  test("an unrelated AppleScript error keeps its own hint", () => {
    const h = shellHint("osascript is not allowed assistive access. (-1719)", "");
    expect(h).toMatch(/Accessibility/);
  });
});
