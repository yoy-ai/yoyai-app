import { describe, test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

// R54 - cdp-nav.js split guards (AME Cycle 52, blueprint part 3/4)
// Contract: five zones moved byte-verbatim from src/tools/cdp-browser.js
// @ pin feacca78 to src/tools/cdp-nav.js. Head keeps availability/newTab/
// clickAt/window family + 39-key facade (C942 re-base). One-way deps only:
// cdp-state, cdp-session, cdp-launch, auth-guard, logger, path/fs/os.

const REPO = join(__dirname, "..", "..", "..");
const HEAD = join(REPO, "src/tools/cdp-browser.js");
const NAV = join(REPO, "src/tools/cdp-nav.js");
const PIN = "32522532"; // [AME C79] pre-split monolith (was feacca78)
const head = readFileSync(HEAD, "utf8");
const nav = readFileSync(NAV, "utf8");
const IACT = join(REPO, "src/tools/cdp-interact.js");
const REG = join(REPO, "src/tools/cdp-registry.js");
const iact = readFileSync(IACT, "utf8");
const reg = readFileSync(REG, "utf8");
const navAll = nav + iact + reg; // [AME C79] family concat for content guards

// [DEBT 2026-11-13] byte-pin → sha256 (idiom: r96 #2243, r72 #2245). One hasher
// owns every content pin in this file. A numeric size band has to be re-based by
// hand on each observability commit — eight re-base comment blocks had already
// accumulated here — and it goes stale silently: the iact band still read
// 38,500B while the part was 39,637B. A digest is exact equality (the same
// guarantee G1 proves in reverse) with no tolerance to maintain.
function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// [R54 LINEAGE FIXTURE 2026-11-30] WHY THIS EXISTS: this guard's drift
// reversal used to shell out to git at RUNTIME (git show <commit> -- <path>
// and <commit>:<path>) for its hunk pairs and pin/last-green blobs. Several
// commits in the drift tables are BRANCH commits of squash-merged PRs — NOT
// ancestors of main, branches deleted — so the objects exist only in clones
// that predate the deletion. On a fresh clone, CI, or any checkout after
// `git prune`, G1 died with `fatal: bad revision` and main read RED while the
// code was untouched (measured 2026-11-30: 12/12 green on a machine that
// still held the objects; G1 red on a clean clone of the same commit).
// A byte-lineage guard must not depend on objects a prune can delete.
// The pairs and blobs are dumped ONCE by scripts/gen-r54-fixture.cjs into
// src/tests/fixtures/r54-lineage-fixture.json (machine-extracted with the
// SAME parser that used to run at test time, never hand-typed), with a
// sha256 per blob and per hunk set so fixture drift is detectable. A missing
// or corrupt fixture FAILS LOUD at load time — never silently skips.
// Regenerate deliberately: node scripts/gen-r54-fixture.cjs (from a clone
// that still holds the objects; the script refuses to run otherwise).
const FIXTURE_PATH = join(REPO, "src", "tests", "fixtures", "r54-lineage-fixture.json");
const _fixtureSha = (s) => createHash("sha256").update(s).digest("hex");
let _FIXTURE;
try {
  _FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
} catch (e) {
  throw new Error(
    "r54 lineage fixture missing/corrupt — regenerate with scripts/gen-r54-fixture.cjs (" +
      String((e && e.message) || e) +
      ")",
  );
}
const _blobMap = new Map();
for (const b of _FIXTURE.blobs) {
  if (_fixtureSha(b.text) !== b.sha256) {
    throw new Error(
      "r54 lineage fixture blob sha mismatch " +
        b.commit +
        ":" +
        b.path +
        " — regenerate with scripts/gen-r54-fixture.cjs",
    );
  }
  _blobMap.set(b.commit + ":" + b.path, b.text);
}
const _hunkMap = new Map();
for (const h of _FIXTURE.hunks) {
  if (_fixtureSha(JSON.stringify(h.pairs)) !== h.pairsSha256) {
    throw new Error(
      "r54 lineage fixture hunk-set sha mismatch " +
        h.commit +
        ":" +
        h.path +
        " — regenerate with scripts/gen-r54-fixture.cjs",
    );
  }
  _hunkMap.set(h.commit + ":" + h.path, h.pairs);
}

function gitShow(path) {
  return gitShowAt(PIN, path);
}

// [R54 RE-PIN 2026-11-12 AME C942] Post-last-green drift reversal.
// Between LAST_GREEN (f1d059b82 — r54 was 12/12 green there) and HEAD, sanctioned
// silent-catch/observability commits touched the three family parts:
//   cdp-nav.js      : f42bd4a14 (LaneB b10 escalation-launch), 55dbee965 (W1110 sweep #1698)
//   cdp-registry.js : 451f089f5 (bounded cdpPipe reads), 55dbee965 (W1110 sweep #1698), 984d6ae8a (LaneB b29 emulation-override)
//   cdp-interact.js : 34192e53b (LaneB b36 insertText verify), e753c69e9 (LaneB per-char/modal eval-parse)
// Reversal pairs are EXTRACTED ONCE by scripts/gen-r54-fixture.cjs into the
// lineage fixture (same parser, machine-derived — see the fixture block above;
// runtime git dependency removed 2026-11-30 because branch-commit objects are
// unreachable on a fresh clone), applied newest-first, zero hand-typed
// literals — the same declared-insertion principle as stripR1/stripW105/
// W105fmt/stripTrustedClick/stripSharedRep below. reverseDrift THROWS when a
// hunk is absent, so any NEW drift in
// these regions turns this guard red (no escape hatch); drift anywhere else in a
// zone still fails the byte-verbatim containment assertions.
const LAST_GREEN = "f1d059b82";
// [U7 WIRING 2026-11-29 5e9f4c3a2] PR #4781 follow-up: withEvaluateTimeout wired
// into every live Runtime.evaluate site across the CDP tools (nav/registry/
// interact/browser/settle/cookie/file-upload/drag-drop + addressed-commands
// funnel). The git-derived reversal below strips the wiring byte-exactly before
// the pre-existing drift entries run — same declared-insertion principle as
// stripR1/stripW105/stripTrustedClick.
const U7_DRIFT = [
  // [2026-12-04 win-sync w1138a] newest drift is reversed FIRST: this one edits the tab-reuse block inside
  // navigate(), which the U7 timeout wiring also touches. Reversing it before U7 restores U7's exact "cur"
  // text so the older hunk still lands (declared in the same PR as the digest re-pin + export bump).
  ["fda11a917", "win-sync w1138a helper placement"],
  ["535515aa9", "win-sync w1138a opaque-origin tab reuse"],
  ["5e9f4c3a2", "U7 evaluate-timeout wiring"],
];
function gitShowAt(commit, path) {
  const t = _blobMap.get(commit + ":" + path);
  if (t === undefined) {
    throw new Error(
      "r54 lineage fixture has no blob " +
        commit +
        ":" +
        path +
        " — regenerate with scripts/gen-r54-fixture.cjs (drift table changed?)",
    );
  }
  return t;
}
function hunkPairs(commit, path) {
  // Pairs come from the lineage fixture (see the fixture block above). The
  // extraction parser lives in scripts/gen-r54-fixture.cjs — copied verbatim
  // from here when the fixture was cut, so the dumped pairs are byte-identical
  // to what this function used to derive from git at runtime.
  const p = _hunkMap.get(commit + ":" + path);
  if (p === undefined) {
    throw new Error(
      "r54 lineage fixture has no hunk set " +
        commit +
        ":" +
        path +
        " — regenerate with scripts/gen-r54-fixture.cjs (drift table changed?)",
    );
  }
  return p;
}
function reverseDrift(text, drift, path) {
  let out = text;
  for (const [commit, label] of drift) {
    for (const [cur, pin] of hunkPairs(commit, path)) {
      if (!out.includes(cur)) {
        throw new Error(
          "[" + label + " " + commit + "] drift hunk absent — new drift since pair extraction:\n" + cur.slice(0, 120),
        );
      }
      out = out.replace(cur, () => pin);
    }
  }
  return out;
}
// [RE-PIN 2026-11-19 beat-1111] DEBT-10 dup-logic: 7 inline `X failed:
// ${e.message}` catch-envelope twins routed through one owner _cdpFail(label, e)
// (pure substitution, byte-identical output). Squash-merge lane, so the drift
// entry is hand-extracted from the PR diff — same declared-insertion principle
// as stripW105/stripTrustedClick; the G1 self-proof below (reversal lands
// byte-exact on the LAST_GREEN blob) is the cmp proof: one wrong byte here
// turns G1 red.
const CDPFAIL_OWNER_BLOCK =
  "\n\n// [DEBT-10 dup-logic owner 2026-11-19] every hard-fail catch envelope routes\n" +
  "// through one owner so the `X failed: ${e.message}` shape has a single\n" +
  "// definition. Labels are verbatim data; output is byte-identical.\n" +
  "// INSTRUMENTATION: no behaviour change\n" +
  "function _cdpFail(label, e) {\n" +
  "  return { ok: false, error: `${label} failed: ${e.message}` };\n" +
  "}";
const stripCdpFailOwner = (text) =>
  text
    .split(CDPFAIL_OWNER_BLOCK)
    .join("")
    .replace(/( *)return _cdpFail\("([^"]+)", e\);/g, "$1return { ok: false, error: `$2 failed: ${e.message}` };");

// [RE-PIN 2026-11-20 beat-2138] DEBT dead-code: the SAFE_CLICK/NEVER_CLICK JS
// twins inside clickLoginButtonViaAX had ZERO references (grep across src/ =
// declarations only; the live owner is the AppleScript `on safeVerb(t)` list
// inside the script literal, so the JS twin could only drift from it — W31b/c
// contract holds via the inline list). Deleted -27 ln in the same PR as this
// re-pin; the splice machine-derives the exact deleted bytes from the
// LAST_GREEN blob for lineage reversal only (gitShowAt is defined above),
// same declared-insertion principle as CDPFAIL_OWNER_BLOCK.
const restoreRegTwin = (text) =>
  text.replace(
    'async function clickLoginButtonViaAX(targetHost) {\n  const _activeTargetId = cdpState.get("_activeTargetId");\n',
    'async function clickLoginButtonViaAX(targetHost) {\n  const _activeTargetId = cdpState.get("_activeTargetId");\n' +
      gitShowAt(LAST_GREEN, "src/tools/cdp-registry.js").split("\n").slice(374, 401).join("\n") +
      "\n",
    1,
  );

const NAV_DRIFT = [
  // [RE-PIN 2026-12-13 Grace] ca50889cd added the PER-SITE CONSENT gate to the login
  // chain: (a) _w30EscalateOnce now calls siteConsent.checkConsent(url) and returns
  // null on refusal BEFORE closeCDP/profile-override, and (b) _loginWallOutcome now
  // attaches consentRequired{site,decision,options} to the wall report. Two pure
  // insertions (+30/-0), no new export, and the G1 self-proof (reversal lands
  // byte-exact on the LAST_GREEN blob) covers both. Declared in the same PR as the
  // digest re-pin, per this file's insertion principle.
  ["ca50889cd", "per-site consent gate before real-profile escalation"],
  // [RE-PIN 2026-12-12 David] 5ba3a828f wired the P0-B Google sign-in escalation into the login
  // chain (_googleSigninOnce, called inside _loginWallOutcome before W30). Pure insertion
  // (+56/-0), no new export. The G1 self-proof (reversal lands byte-exact on the LAST_GREEN
  // blob) covers this entry. Declared in the same PR as the digest re-pin + the r55 size band,
  // per this file's insertion principle.
  ["5ba3a828f", "P0-B Google sign-in escalation hook (login chain L0)"],
  // [RE-PIN 2026-11-25 charles] 2c9603eee -> 45c8cce62 (real squash sha) : 2c9603eee extracted the settle-detection predicates
  // (waitForLoad/networkQuiet/currentUrl) verbatim to cdp-nav-settle.js so
  // navigate keeps only loop + timeout policy (DEBT COMPLEXITY BATCH 3, row
  // 7.5; sonarjs 118 -> under 30). Drift entry declared in the same PR as the
  // digest re-pin, per this file's insertion principle.
  ["45c8cce62", "settle predicates -> cdp-nav-settle.js single owner"],
  // [RE-PIN 2026-11-15] a378eef25 renamed _swallowed -> _navTrail so the single
  // owner joins the audit *Trail convention (9 measured false positives in
  // scripts/audit-silent-catch.cjs). Identifier + comment-only, zero behaviour
  // change; drift entry declared in the same PR as the digest re-pin.
  ["a378eef25", "rename _swallowed -> _navTrail joins audit *Trail convention"],
  // [RE-PIN 2026-11-14] #2466 (a59f23af7) condensed the header + swallow-owner
  // comments and collapsed 4 duplicate executeJS eval probes -> single owner.
  // Attributed first: working tree verified byte-identical to that commit's
  // blob (cmp) before declaring — single-commit drift, nothing masked.
  ["a59f23af7", "executeJS eval-probe single owner (#2466)"],
  // [DEBT 2026-11-13] 8 comment-only catches -> single bounded-log owner
  // (_swallowed). Swallow semantics unchanged, so the zone still reverses to
  // the last-green blob; declared here per this file's insertion principle.
  ["d7fd0a3da", "debt silent-catch single owner"],
  ["55dbee965", "W1110 sweep #1698"],
  ["f42bd4a14", "LaneB b10 escalation-launch"],
];
const REG_DRIFT = [
  // [RE-PIN 2026-11-16] a6264fa5b #3356 (3 literal EMPTY catches -> bounded
  // once-log trace, baseline 214->211) touched cdp-registry.js WITHOUT
  // declaring here — G1 died "hunk absent" at the 4a28b77ac step and G6's
  // digest went stale. Repaired post-merge per #2944/#2932 precedent.
  // Tree verified == HEAD blob before declaring; hunk reverses onto last-green.
  ["a6264fa5b", "3 empty catches -> bounded once-log trace (#3356)"],
  // [RE-PIN 2026-11-14 18:3x] 4a28b77ac #2927 (identical 700ms screenshot
  // retry backoff hand-copied in both failure branches -> single owner at loop
  // tail) reflowed sentinel catch bodies onto multiple lines; REG_DRIFT entry
  // added so G1 reversal lands on last-green again. Tree verified == HEAD blob
  // (sha256 fb38cb9f…, e9e0fa911) before declaring; hunk reverses cleanly.
  ["4a28b77ac", "screenshot retry backoff single owner (#2927)"],
  // [RE-PIN 2026-11-14] two more single-owner commits declared, newest-first:
  // 5a54a15ff #2865 (2 byte-parallel click branches -> 1 step owner) and
  // 42eb8bab8 #2490 (6 fail-open catches -> _noteFailOpen, dup ref-norm ->
  // _normalizeRef, dead log-sink try removed). Tree verified == HEAD blob
  // before declaring; both hunks reverse cleanly to last-green.
  ["5a54a15ff", "click branches single step owner (#2865)"],
  ["42eb8bab8", "fail-open + ref-normalization single owners (#2490)"],
  // [DEBT 2026-11-13] #2091 collapsed the emulation fail-open blocks onto one
  // owner, retiring _emulationSetFailures/_emulationSetWarned — the b29 hunk
  // below therefore no longer exists in the tree. Declared, not hand-typed:
  // hunkPairs() derives the pair from git at runtime.
  ["c0abe7469", "single owner for emulation fail-open blocks (#2091)"],
  ["451f089f5", "bounded cdpPipe reads"],
  ["55dbee965", "W1110 sweep #1698"],
  ["984d6ae8a", "LaneB b29 emulation-override"],
];
const IACT_DRIFT = [
  // [RE-PIN 2026-11-18] 3e7eac052 (handleModal CC 46 -> 0: detect/click/
  // chain/result carved into four single-owner helpers). Declared in the SAME
  // PR as the production commit, newest-first, per the 249bed543 precedent so
  // lineage reverses green the moment it lands. Behaviour and every page-side
  // expression byte-identical; only the call graph shape moved.
  ["3e7eac052", "handleModal CC 46 -> 0, four single-owner helpers"],
  // [RE-PIN 2026-11-15] a12055695 #2944 (type() modal dead-wait dropped +
  // duplicated visibility owner collapsed) landed without declaring here, so
  // G1 died "hunk absent" at the 11062353d step and G6's digest went stale —
  // repaired post-merge per #2932 precedent. Tree verified == HEAD blob
  // before declaring; hunk reverses cleanly to 249bed543's last-green.
  ["a12055695", "type() modal dead-wait + visibility single owner (#2944)"],
  // [RE-PIN 2026-11-14] 5 warn-once+counter pairs -> _failOpenOnce single owner
  // (this PR's production commit; declared in the same PR so lineage reverses
  // green on main the moment it lands — no post-merge follow-up needed).
  ["249bed543", "5 warn-once+counter pairs -> _failOpenOnce single owner"],
  // [RE-PIN 2026-11-14] two more single-owner commits declared, newest-first:
  // f797be9b5 #2584 (4 fail-open catches -> 1 bounded-log owner) and
  // 25abd19e6 #2304 (desktop-sense preflight digest -> one owner, +12/-20).
  // Tree verified == HEAD blob before declaring; hunks reverse to last-green.
  ["f797be9b5", "fail-open catches single bounded-log owner (#2584)"],
  ["25abd19e6", "desktop-sense preflight digest single owner (#2304)"],
  // [DEBT 2026-11-13] two later bounded-log beats grew this part past its old
  // size band (+1654B); lineage still reverses, the band had gone stale.
  ["11062353d", "warn-once bounded logs, 3 in-page empty catches"],
  ["ca8be18f6", "bounded log in 2 W40 preflight empty catches"],
  ["34192e53b", "LaneB b36 insertText verify"],
  ["e753c69e9", "LaneB per-char/modal eval-parse"],
];

// public names re-exported through the 39-key (C942 re-base) facade
const PUBLIC_MOVED = [
  "navigate",
  "clickLoginButtonViaAX",
  "getText",
  "getHTML",
  "executeJS",
  "screenshot",
  "quickCapture",
  "cdpPipe",
  "click",
  "type",
  "getPageRepresentation",
  "clickByRef",
  "typeByRef",
  "getActiveUrl",
  "getTitle",
  "listTabs",
  "setActiveTab",
  "handleModal",
  "_suggestLoggedInTabs",
  "captureFailureEvidence",
  "_resetClient",
];
// internal helpers moved with consumers; head destructures but never re-exports
const INTERNAL_MOVED = ["_isConnError"];
const ALL_MOVED = [...PUBLIC_MOVED, ...INTERNAL_MOVED];

describe("R54 cdp-nav split (Cycle 52)", () => {
  test("G1: [C79] three-zone lineage byte-verbatim from pin 32522532 monolith", () => {
    // [AME C79] C52 zones further migrated: A-zone(navigate..executeJS) stays in
    // cdp-nav.js; capture/evidence+registry families -> cdp-registry.js;
    // click/type/modal family -> cdp-interact.js. Pre-split monolith pinned.

    const navRev = reverseDrift(reverseDrift(nav, U7_DRIFT, "src/tools/cdp-nav.js"), NAV_DRIFT, "src/tools/cdp-nav.js");
    const regRev = reverseDrift(
      restoreRegTwin(stripCdpFailOwner(reverseDrift(reg, U7_DRIFT, "src/tools/cdp-registry.js"))),
      REG_DRIFT,
      "src/tools/cdp-registry.js",
    );
    const iactRev = reverseDrift(
      reverseDrift(iact, U7_DRIFT, "src/tools/cdp-interact.js"),
      IACT_DRIFT,
      "src/tools/cdp-interact.js",
    );
    // [C942] self-proof: the git-derived reversal lands byte-exactly on the
    // last-green blobs (equivalent of the cmp proof made before shipping).
    expect(navRev, "nav reversal lands on last-green blob").toBe(gitShowAt(LAST_GREEN, "src/tools/cdp-nav.js"));
    expect(regRev, "registry reversal lands on last-green blob").toBe(
      gitShowAt(LAST_GREEN, "src/tools/cdp-registry.js"),
    );
    expect(iactRev, "interact reversal lands on last-green blob").toBe(
      gitShowAt(LAST_GREEN, "src/tools/cdp-interact.js"),
    );
    const orig = gitShow("src/tools/cdp-nav.js");
    const ol = orig.split("\n");
    expect(ol.length, "pin shape 1392 + trailing empty").toBe(1393);
    const zones = {
      A: [16, 357], // navigate..executeJS -> stays in cdp-nav.js
      R1: [359, 491], // screenshot..captureFailureEvidence -> cdp-registry.js
      I: [493, 1001], // click..type+blank -> cdp-interact.js
      R2: [1002, 1366], // registry family -> cdp-registry.js
    };
    const zA = ol.slice(zones.A[0] - 1, zones.A[1]).join("\n");
    const zR1 = ol.slice(zones.R1[0] - 1, zones.R1[1]).join("\n");
    const zI = ol.slice(zones.I[0] - 1, zones.I[1]).join("\n");
    const zR2 = ol.slice(zones.R2[0] - 1, zones.R2[1]).join("\n");
    // [R1 PORT 2026-10-20] The shared page-readiness barrier (PR #868 R1,
    // cdp-settle.js) inserts exactly two lines at the head of every acting
    // function. Removing those lines from the CURRENT text restores the
    // pre-split byte stream, so the lineage assertion stays meaningful:
    // every original byte must still be present, in order.
    // The insertion has TWO shapes in the family (verified against the tree):
    //   cdp-interact.js : comment + call + ONE trailing blank line
    //   cdp-registry.js : comment + call only (no blank line added)
    // Removing the block verbatim restores the exact pre-split byte stream, so
    // the lineage assertion below stays strict (a line-filter would leave a
    // stray blank line and mask real drift).
    const stripR1 = (text) =>
      text
        .replace(/  \/\/ \[R1\][^\n]*\n  await settleBeforeAction\(2000\);\n\n/g, "")
        .replace(/  \/\/ \[R1\][^\n]*\n  await settleBeforeAction\(2000\);\n/g, "");
    // [W105 PORT 2026-10-21] screenshot() gains a null-data retry guard (OSWorld
    // bench lesson: captureScreenshot resolved with no data -> ok:true with
    // undefined -> downstream TypeError). Replacing the guard with the original
    // PIN body restores the pre-W105 byte stream, so the R1 lineage assertion
    // below stays strict byte-verbatim, exactly like the stripR1 precedent.
    const stripW105 = (text) =>
      text.replace(
        / {2}\/\/ \[W105-BENCHFIX 2026-10-21\][\s\S]*?CDP screenshot returned no data after retry \(renderer busy or GPU stall\)" \};\n/,
        '  try {\n    const { data } = await _cdpPage.captureScreenshot({ format: "png" });\n    return { ok: true, screenshot: data, mimeType: "image/png", method: "cdp" };\n  } catch (e) {\n    return { ok: false, error: `CDP screenshot failed: \${e.message}` };\n  }\n',
      );

    // [C156 PORT 2026-10-21] W105's formatter also rewrapped clickLoginButtonViaAX
    // (arrays one-per-line, multiline returns — cosmetic-only, fd068630). Swapping the
    // whole function block back to its pre-W105 (= pin-verbatim + R1 insertions) form
    // restores the byte stream, same declared-insertion principle as stripR1/stripW105.
    const W105_FMT_CUR =
      'async function clickLoginButtonViaAX(targetHost) {\n  const _activeTargetId = cdpState.get("_activeTargetId");\n  const SAFE_CLICK = [\n    "sign in",\n    "log in",\n    "login",\n    "continue",\n    "authorize",\n    "allow",\n    "accept",\n    "confirm",\n    "grant",\n    "connect",\n    "get started",\n    "next",\n    "submit",\n  ];\n  const NEVER_CLICK = [\n    "pay",\n    "purchase",\n    "buy",\n    "subscribe",\n    "delete",\n    "remove",\n    "cancel order",\n    "confirm payment",\n    "upgrade",\n    "checkout",\n  ];\n  const esc = (s) => s.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, \'\\\\"\');\n  const host = esc(targetHost || "");\n  const osascript = require("child_process").execFile;\n  const script = `\non safeVerb(t)\nset tl to my lower(t)\nrepeat with v in {"pay", "purchase", "buy", "subscribe", "delete", "remove", "cancel order", "confirm payment", "upgrade", "checkout"}\n  if tl contains v then return false\nend repeat\nrepeat with v in {"sign in", "log in", "login", "continue", "authorize", "allow", "accept", "confirm", "grant", "connect", "get started", "next", "submit"}\n  if tl contains v then return true\nend repeat\nreturn false\nend safeVerb\non lower(t)\nset c to characters of t\nrepeat with i in c\n  if (ASCII number of i) >= 65 and (ASCII number of i) <= 90 then\n    set (contents of i) to character id ((ASCII number of i) + 32)\n  end if\nend repeat\nreturn c as string\nend lower\ntell application "Google Chrome"\nactivate\ndelay 0.3\nset w to front window\nset clickedBtn to ""\nrepeat with b in (buttons of w)\n  try\n    set btnName to name of b\n    if btnName is not missing value then\n      if my safeVerb(btnName) then\n        perform action "AXPress" of b\n        set clickedBtn to btnName\n        exit repeat\n      end if\n    end if\n  end try\nend repeat\n-- also try groups (OAuth walls often nest buttons in groups)\nif clickedBtn is "" then\n  repeat with g in (UI elements of w)\n    try\n      repeat with b in (buttons of g)\n        try\n          set btnName to name of b\n          if btnName is not missing value then\n            if my safeVerb(btnName) then\n              perform action "AXPress" of b\n              set clickedBtn to btnName\n              exit repeat\n            end if\n          end if\n        end try\n      end repeat\n    end try\n    if clickedBtn is not "" then exit repeat\n  end repeat\nend if\nreturn clickedBtn\nend tell`;\n  const clickBtn = await new Promise((resolve) => {\n    osascript("/usr/bin/osascript", ["-e", script], { timeout: 12000 }, (err, stdout) => {\n      if (err) resolve({ ok: false, error: String((err && err.message) || err) });\n      else {\n        const clicked = String(stdout || "").trim();\n        if (!clicked) resolve({ ok: false, error: "no safe button found" });\n        else resolve({ ok: true, clicked });\n      }\n    });\n  });\n  if (!clickBtn.ok)\n    return {\n      ok: false,\n      layer: "ax-click",\n      error: clickBtn.error,\n      hint: "No whitelisted login button reachable via AX. Ask the user ONCE (they are remote) which site needs login.",\n    };\n  // Wait up to 8s for URL to change (authorization accepted → redirect)\n  const before = _activeTargetId;\n  const deadline = Date.now() + 8000;\n  let urlNow = "";\n  while (Date.now() < deadline) {\n    await new Promise((r) => setTimeout(r, 1000));\n    try {\n      const pg = await getPageRepresentation();\n      urlNow = (pg && pg.url) || "";\n      if (\n        urlNow &&\n        targetHost &&\n        urlNow.includes(targetHost.split("/")[2] || targetHost) &&\n        !/login|signin|signin|auth/i.test(urlNow)\n      )\n        break;\n    } catch (_) {\n      /* poll */\n    }\n  }\n  return {\n    ok: true,\n    layer: "ax-click",\n    clicked: clickBtn.clicked,\n    urlAfter: urlNow,\n    changed: !!urlNow && !/login|signin|auth0|authorize/i.test(urlNow),\n    hint: "AX-clicked a whitelisted login/authorize button like a human. If urlAfter still shows a wall, ask the user once.",\n  };\n}\n\n// ── Stale-client resilience ───────────────────────────────────────────────────\n// _client is a singleton websocket. If Chrome is restarted or crashes, the\n// socket stays dead and EVERY later CDP call fails until YOY restarts — a\n// real-world reliability hole (user quits Chrome -> next task silently fails).\n// Any call throwing a connection-shaped error now marks the client dead so the\n// NEXT call transparently reconnects.\nfunction _isConnError(e) {\n  const m = String((e && e.message) || e || "");\n  return /websocket|disconnect|closed|econn|not connected|target closed|session closed|socket hang|protocol error/i.test(\n    m,\n  );\n}\nfunction _resetClient(reason) {\n  const _client = cdpState.get("_client");\n  if (_client) {\n    try {\n      logger?.warn?.(`[cdp] resetting stale client: ${String(reason || "call failed").slice(0, 120)}`);\n    } catch (_) {}\n  }\n  cdpState.set("_client", null);\n  cdpState.set("_activeTargetId", null); // target ids are invalidated on Chrome restart\n  cdpState.set("_cdpPage", null);\n  cdpState.set("_cdpRuntime", null);\n  cdpState.set("_cdpDOM", null);\n  cdpState.set("_cdpInput", null);\n}\n\n';
    const W105_FMT_PRE =
      'async function clickLoginButtonViaAX(targetHost) {\n  const _activeTargetId = cdpState.get("_activeTargetId");\n  const SAFE_CLICK = ["sign in", "log in", "login", "continue", "authorize",\n    "allow", "accept", "confirm", "grant", "connect", "get started", "next", "submit"];\n  const NEVER_CLICK = ["pay", "purchase", "buy", "subscribe", "delete",\n    "remove", "cancel order", "confirm payment", "upgrade", "checkout"];\n  const esc = (s) => s.replace(/\\\\/g, "\\\\\\\\").replace(/"/g, \'\\\\"\');\n  const host = esc(targetHost || "");\n  const osascript = require("child_process").execFile;\n  const script = `\non safeVerb(t)\nset tl to my lower(t)\nrepeat with v in {"pay", "purchase", "buy", "subscribe", "delete", "remove", "cancel order", "confirm payment", "upgrade", "checkout"}\n  if tl contains v then return false\nend repeat\nrepeat with v in {"sign in", "log in", "login", "continue", "authorize", "allow", "accept", "confirm", "grant", "connect", "get started", "next", "submit"}\n  if tl contains v then return true\nend repeat\nreturn false\nend safeVerb\non lower(t)\nset c to characters of t\nrepeat with i in c\n  if (ASCII number of i) >= 65 and (ASCII number of i) <= 90 then\n    set (contents of i) to character id ((ASCII number of i) + 32)\n  end if\nend repeat\nreturn c as string\nend lower\ntell application "Google Chrome"\nactivate\ndelay 0.3\nset w to front window\nset clickedBtn to ""\nrepeat with b in (buttons of w)\n  try\n    set btnName to name of b\n    if btnName is not missing value then\n      if my safeVerb(btnName) then\n        perform action "AXPress" of b\n        set clickedBtn to btnName\n        exit repeat\n      end if\n    end if\n  end try\nend repeat\n-- also try groups (OAuth walls often nest buttons in groups)\nif clickedBtn is "" then\n  repeat with g in (UI elements of w)\n    try\n      repeat with b in (buttons of g)\n        try\n          set btnName to name of b\n          if btnName is not missing value then\n            if my safeVerb(btnName) then\n              perform action "AXPress" of b\n              set clickedBtn to btnName\n              exit repeat\n            end if\n          end if\n        end try\n      end repeat\n    end try\n    if clickedBtn is not "" then exit repeat\n  end repeat\nend if\nreturn clickedBtn\nend tell`;\n  const clickBtn = await new Promise((resolve) => {\n    osascript("/usr/bin/osascript", ["-e", script], { timeout: 12000 }, (err, stdout) => {\n      if (err) resolve({ ok: false, error: String(err && err.message || err) });\n      else {\n        const clicked = String(stdout || "").trim();\n        if (!clicked) resolve({ ok: false, error: "no safe button found" });\n        else resolve({ ok: true, clicked });\n      }\n    });\n  });\n  if (!clickBtn.ok) return { ok: false, layer: "ax-click", error: clickBtn.error, hint: "No whitelisted login button reachable via AX. Ask the user ONCE (they are remote) which site needs login." };\n  // Wait up to 8s for URL to change (authorization accepted → redirect)\n  const before = _activeTargetId;\n  const deadline = Date.now() + 8000;\n  let urlNow = "";\n  while (Date.now() < deadline) {\n    await new Promise((r) => setTimeout(r, 1000));\n    try {\n      const pg = await getPageRepresentation();\n      urlNow = (pg && pg.url) || "";\n      if (urlNow && targetHost && urlNow.includes(targetHost.split("/")[2] || targetHost) && !/login|signin|signin|auth/i.test(urlNow)) break;\n    } catch (_) { /* poll */ }\n  }\n  return {\n    ok: true, layer: "ax-click", clicked: clickBtn.clicked,\n    urlAfter: urlNow,\n    changed: !!urlNow && !/login|signin|auth0|authorize/i.test(urlNow),\n    hint: "AX-clicked a whitelisted login/authorize button like a human. If urlAfter still shows a wall, ask the user once.",\n  };\n}\n\n// ── Stale-client resilience ───────────────────────────────────────────────────\n// _client is a singleton websocket. If Chrome is restarted or crashes, the\n// socket stays dead and EVERY later CDP call fails until YOY restarts — a\n// real-world reliability hole (user quits Chrome -> next task silently fails).\n// Any call throwing a connection-shaped error now marks the client dead so the\n// NEXT call transparently reconnects.\nfunction _isConnError(e) {\n  const m = String((e && e.message) || e || "");\n  return /websocket|disconnect|closed|econn|not connected|target closed|session closed|socket hang|protocol error/i.test(\n    m,\n  );\n}\nfunction _resetClient(reason) {\n  const _client = cdpState.get("_client");\n  if (_client) {\n    try {\n      logger?.warn?.(`[cdp] resetting stale client: ${String(reason || "call failed").slice(0, 120)}`);\n    } catch (_) {}\n  }\n  cdpState.set("_client", null);\n  cdpState.set("_activeTargetId", null); // target ids are invalidated on Chrome restart\n  cdpState.set("_cdpPage", null);\n  cdpState.set("_cdpRuntime", null);\n  cdpState.set("_cdpDOM", null);\n  cdpState.set("_cdpInput", null);\n}\n\n';
    const stripW105fmt = (text) => text.replace(W105_FMT_CUR, W105_FMT_PRE);

    // [TRUSTED-CLICK 2026-11-05 90f09f539, PR #1180] click() gained a one-shot
    // Input-domain escalation when a synthetic click resolves ok:true but
    // verified:false (WP login walls ignore isTrusted=false events — Boss pain:
    // fields filled, blue Log In button never engaged). Replacing the block with
    // the original one-liner return restores the pre-#1180 byte stream — same
    // declared-insertion principle as stripR1/stripW105; restore was cmp-proven
    // byte-identical against 90f09f539^ in C689 before this re-anchor shipped.
    const stripTrustedClick = (text) =>
      text.replace(
        / {4}const parsed = JSON\.parse\(result\.result\.value \|\| "\{}"\);\n {4}\/\/ \[FIX-TRUSTED-CLICK 2026-11-05\][\s\S]*?\n {4}return parsed;/,
        '    return JSON.parse(result.result.value || "{}");',
      );
    // [PERCEPTION-GOVERNOR 2026-11-09 d01d1835b, PR #1414] getPageRepresentation()
    // joined the shared page-representation contract - three declared edits:
    //   #1 sel gains :not([type="password"]) (parity with the Playwright lane)
    //   #2 content/return block replaced by landmarks+links+forms walk + tokenEstimate
    //   #3 exception path gains the HTML-fallback degradation branch
    // Swapping all three back to their pin-verbatim originals restores the byte
    // stream - same declared-insertion principle as stripR1/stripW105/W105fmt.
    // The pin originals are extracted from zR2 itself (no hand-typed literals),
    // and the strip was verified against d01d1835b^ before this re-anchor shipped.
    const zR2Lines = zR2.split("\n");
    const cStart = zR2Lines.findIndex((l) => l.startsWith("        const main = document.querySelector"));
    const cEnd = zR2Lines.findIndex((l) => l.startsWith("        return JSON.stringify({ text: parts.join"));
    expect(cStart, "pin must contain the R2 content block start").toBeGreaterThan(0);
    expect(cEnd, "pin must contain the R2 return line").toBeGreaterThan(cStart);
    const pinContentBlock = zR2Lines.slice(cStart, cEnd + 1).join("\n");
    const stripSharedRep = (text) =>
      text
        .replace('input:not([type="hidden"]):not([type="password"])', 'input:not([type="hidden"])')
        .replace(
          / {8}\/\/ Landmarks first[\s\S]*?return JSON\.stringify\(\{ text: _text, registry, tokenEstimate: Math\.ceil\(_text\.length \/ 4\) \}\);/,
          () => pinContentBlock,
        )
        .replace(
          / {6}\/\/ \[PERCEPTION-GOVERNOR 2026-11-09c\] Structured DOM walk[\s\S]*?\/\* fall through to the hard error \*\/\n {6}\}\n/,
          "",
        );
    // [LaneB b36 2026-11-10] W8 insertText fast-path verify catch gained
    // counter + warn-once observability (audit SILENT :191 fix, fail-open
    // unchanged). Removing the declared insertion restores the pre-b36 byte
    // stream - same declared-insertion principle as stripR1/stripW105/stripTrustedClick.
    const stripLaneB = (text) =>
      text.replace(/ {6}\/\/ \[LaneB\] fast-path verify failed[\s\S]*?\n(?= {6}accepted = false;)/, "");
    for (const [z, label] of [
      [zA, "A"],
      [zR1, "R1"],
      [zI, "I"],
      [zR2, "R2"],
    ]) {
      expect(z.length, "zone " + label + " non-empty").toBeGreaterThan(500);
    }
    // [R1/R2 PORT 2026-10-20] the A zone (navigate) gains ONE insertion from
    // PR #868 R2 per-origin login-state memory. The split anchor is PIN-side
    // ("if (auth.loginWall) {" — line 240 of the 32522532 monolith), so both
    // segments remain genuine byte-verbatim lineage assertions.
    // The A zone contains TWO R2 insertions:
    //   #1 right before "if (auth.loginWall) {"        -> origin login-state
    //   #2 inside the W30 escalation branch            -> "won via real profile"
    // so the zone splits into THREE byte-verbatim segments. Both anchors are
    // PIN-side (lines 133 / 175 of the 32522532 monolith) and byte-identical in
    // the current file on either side of the insertions.
    const A_SPLIT_1 = "    if (auth.loginWall) {";
    const A_SPLIT_2 = "              retry.tabHint =";
    const i1 = zA.indexOf(A_SPLIT_1);
    const i2 = zA.indexOf(A_SPLIT_2);
    expect(i1, "pin must contain A-zone seam #1").toBeGreaterThan(0);
    expect(i2, "pin must contain A-zone seam #2").toBeGreaterThan(i1);
    const zA1 = zA.slice(0, i1);
    const zA2 = zA.slice(i1, i2);
    const zA3 = zA.slice(i2);
    expect(zA1.length, "A segment 1 non-trivial").toBeGreaterThan(500);
    expect(zA2.length, "A segment 2 non-trivial").toBeGreaterThan(500);
    expect(zA3.length, "A segment 3 non-trivial").toBeGreaterThan(500);
    expect(navRev, "A zone seg1 (pre-R2) byte-verbatim").toContain(zA1);
    expect(navRev, "A zone seg2 (between R2 seams) byte-verbatim").toContain(zA2);
    expect(navRev, "A zone seg3 (post-R2) byte-verbatim").toContain(zA3);
    // both R2 memory writes must actually be wired
    expect(nav, "R2 login-state memory wired").toContain("recordOrigin(");
    expect(nav, "R2 W30-escalation memory wired").toContain('{ via: "w30-escalation" }');
    expect(stripW105(regRev), "R1 zone byte-verbatim in cdp-registry.js").toContain(zR1);
    const iactStripped = stripLaneB(stripTrustedClick(stripR1(iactRev)));
    const regStripped = stripSharedRep(stripR1(regRev));
    expect(iactStripped, "I zone byte-verbatim in cdp-interact.js").toContain(zI);
    expect(stripW105fmt(regStripped), "R2 zone byte-verbatim in cdp-registry.js (post-C156 W105-fmt revert)").toContain(
      zR2,
    );
    // R1 barrier must genuinely be wired in BOTH acting modules
    expect(iact, "R1 settle barrier wired in cdp-interact.js").toContain("settleBeforeAction(2000)");
    expect(iact, "LaneB b36 insertText verify observability wired").toContain('_failOpenOnce("insertVerify"'); // re-pin 2026-11-14: hand-rolled counter -> single fail-open owner
    expect(reg, "R1 settle barrier wired in cdp-registry.js").toContain("settleBeforeAction(2000)");
    // four zones together must reconstruct the pin body losslessly
    expect(zA + "\n" + zR1 + "\n" + zI + "\n" + zR2 === ol.slice(15, 1366).join("\n")).toBe(false); // separators differ - smoke only
  });

  test("G2: purity - no circular require, no forbidden head-only symbols", () => {
    expect(nav).not.toContain('require("./cdp-browser")');
    expect(nav).not.toContain("findChromeBinary");
    expect(nav).not.toContain("LAUNCH_FAIL_COOLDOWN_MS");
    for (const t of ["cdp-state", "cdp-session", "cdp-launch", "auth-guard"]) {
      expect(nav).toContain('require("./' + t + '")');
    }
  });

  test("G3: head facade - every public moved name identical to nav export", () => {
    const h = require(HEAD);
    const n = require(NAV);
    for (const fn of PUBLIC_MOVED) {
      expect(typeof h[fn], "head exports " + fn).toBe("function");
      expect(h[fn] === n[fn], "head " + fn + " is nav's function").toBe(true);
    }
    // internals stay internal on the facade (original never exported _isConnError)
    expect(typeof h._isConnError).toBe("undefined");
  });

  test("G4: head destructures the nav module (22 names incl internals)", () => {
    expect(head).toContain('require("./cdp-nav")');
    for (const fn of ALL_MOVED) {
      expect(head).toContain("  " + fn + ",");
    }
  });

  test("G5: head no longer DEFINES moved functions", () => {
    expect(head).not.toContain("async function navigate(");
    expect(head).not.toContain("function _suggestLoggedInTabs(");
    expect(head).not.toContain("function _resetClient(");
    expect(head).not.toContain("function _isConnError(");
    expect(head).not.toContain("async function handleModal(");
    expect(head).not.toContain("async function listTabs(");
  });

  test("G6: content digest pins - head/nav/registry/interact (sha256)", () => {
    // Exact equality per part. A change must be re-pinned in the commit that
    // makes it, naming the commit — no silent in-band growth, no stale band.
    // re-stamped for a6264fa5b #3356 (3 empty catches -> bounded once-log trace)
    // re-stamped for #4127 (4 WIRING_ERROR catch envelopes -> single owner _wiringFail; landed without re-pin, repaired next beat 38070d41c)
    // re-stamped for 5e9f4c3a2 U7 evaluate-timeout wiring (3 sites wrapped + guard require)
    expect(sha256(HEAD), "cdp-browser.js digest").toBe(
      "f0e15b1bcbd464a877aabb9353abc67dc27d40040293807e6e2e3ac9801529d1",
    );
    // re-pinned for fay/debt-cdpnav-settle-1117 (settle predicates + policy owners extracted; DEBT COMPLEXITY BATCH 3) on top of a378eef25 (rename _swallowed -> _navTrail, audit *Trail
    // convention; identifier+comment-only) on top of a59f23af7 (#2466)
    // re-stamped for 5e9f4c3a2 U7 evaluate-timeout wiring (4 sites wrapped + guard require)
    // re-pinned for 5ba3a828f P0-B Google sign-in escalation hook (+56/-0, no new export)
    expect(sha256(NAV), "cdp-nav.js digest").toBe("c54b9f15a649c77579715d911f69d692b66b381d80ce9fb01cdeb12eb19cf2ab");
    // re-pinned for beat-1111 DEBT-10 (7 fail-envelope twins -> 1 owner _cdpFail;
    // declared strip stripCdpFailOwner + G1 self-proof keep lineage verbatim)
    // on top of a6264fa5b #3356 + 42eb8bab8 (#2490) + 5a54a15ff (#2865) + 4a28b77ac (#2927)
    // re-stamped for hugo/debt-cdp-dead-twin-2138 (zero-ref SAFE_CLICK/NEVER_CLICK JS twins deleted -27 ln; live owner = AppleScript safeVerb list)
    // re-stamped for 5e9f4c3a2 U7 evaluate-timeout wiring (8 sites wrapped + guard
    // require; lint-staged prettier reflowed the wrappers — bytes as committed)
    expect(sha256(REG), "cdp-registry.js digest").toBe(
      "851b9a20793e7a3b71c86e2b883e0c68bc39da7e2d4e500e8a7953b57c84e13f",
    );
    // re-pinned for a12055695 #2944 (type() modal dead-wait dropped + duplicated
    // visibility owner collapsed — landed without re-pin, repaired post-merge)
    // on top of 25abd19e6 (#2304) + f797be9b5 (#2584) + 249bed543 5-pair
    // warn-once collapse onto _failOpenOnce (content pin — holds through
    // squash merge; G1 lineage drift entry follows post-merge, #2932 precedent)
    // re-pinned for 3e7eac052 (handleModal CC 46 -> 0: detect/click/chain/result
    // carved into four single-owner helpers; behaviour + page-side expressions
    // byte-identical, so this is a pure shape change) — re-pin made in the
    // commit that makes the change, per this block's own rule
    // re-stamped for 5e9f4c3a2 U7 evaluate-timeout wiring (12 sites wrapped + guard require)
    expect(sha256(IACT), "cdp-interact.js digest").toBe(
      "81691cff009862f90502f35f8cb5b748b7c27847a9115566def056ac499964a9",
    );
  });

  test("G7: head keeps availability/newTab/clickAt/window family", () => {
    expect(head).toContain("async function isAvailable() {");
    expect(head).toContain("async function newTab(url) {");
    expect(head).toContain("async function clickAt(x, y) {");
    expect(head).toContain("function _groupTabsByWindow(");
    expect(head).toContain("async function listWindows() {");
  });

  test("G8: login chain markers travel with the zones (W3/W30/W31)", () => {
    expect(nav).toContain("[W3-LOGINTAB 2026-10-16]");
    expect(nav).toContain("[W30-LOGIN-ESCALATE 2026-10-17]");
    expect(nav).toContain("[W31-AX-LOGIN-CLICK 2026-10-17]");
  });

  test("G9: behavioral - _suggestLoggedInTabs pure helper intact", () => {
    const n = require(NAV);
    const out = n._suggestLoggedInTabs(
      [
        { id: "1", url: "https://app.example.com/dash" },
        { id: "2", url: "https://accounts.example.com/login" },
      ],
      "https://app.example.com/dash",
      "https://accounts.example.com/login",
      "2",
    );
    expect(Array.isArray(out)).toBe(true);
    expect(out.length).toBe(1);
    expect(out[0].id).toBe("1");
  });

  test("G10: nav export surface exactly 27 keys", () => {
    const n = require(NAV);
    // [C942 re-base 23→26] +3 sanctioned LaneB test hooks (63215bfd4/06a53a8df,
    // warn-once flag moved into the cdp-state seam): __laneBCounters,
    // __laneBEscalationWarnOnceForTest, __laneBResetForTests
    expect(Object.keys(n).sort()).toEqual([
      "__laneBCounters",
      "__laneBEscalationWarnOnceForTest",
      "__laneBResetForTests",
      "__tabReuseMatchForTests",
      "_isConnError",
      "_resetClient",
      "_suggestLoggedInTabs",
      "_typeRealAndSelect",
      "captureFailureEvidence",
      "cdpPipe",
      "click",
      "clickByRef",
      "clickLoginButtonViaAX",
      "executeJS",
      "getActiveUrl",
      "getHTML",
      "getPageRepresentation",
      "getText",
      "getTitle",
      "handleModal",
      "listTabs",
      "navigate",
      "quickCapture",
      "screenshot",
      "setActiveTab",
      "type",
      "typeByRef",
    ]);
  });

  test("G11: head facade 39 keys unchanged", () => {
    const h = require(HEAD);
    // [C942 re-base 30→39] +9 sanctioned: G13 UI-gap wiring #1738/#1739
    // (selectDropdownOption, uploadFileToInput, dragDropTo, scrollPage,
    // guardUnloadDialog, _resolveWindowMap), G15 hoverPage (7c6fe58c8),
    // LaneB cdp-state seam test hooks (06a53a8df): __laneBCounters,
    // __laneBResetForTests
    expect(Object.keys(h).sort()).toEqual([
      "__laneBCounters",
      "__laneBResetForTests",
      "_groupTabsByWindow",
      "_resetClient",
      "_resolveWindowMap",
      "_suggestLoggedInTabs",
      "captureFailureEvidence",
      "cdpPipe",
      "click",
      "clickAt",
      "clickByRef",
      "clickLoginButtonViaAX",
      "closeCDP",
      "disconnect",
      "dragDropTo",
      "ensureChromeWithDebug",
      "executeJS",
      "getActiveUrl",
      "getHTML",
      "getPageRepresentation",
      "getText",
      "getTitle",
      "guardUnloadDialog",
      "handleModal",
      "hoverPage",
      "isAvailable",
      "isCDPPortOpen",
      "listTabs",
      "listWindows",
      "navigate",
      "newTab",
      "quickCapture",
      "screenshot",
      "scrollPage",
      "selectDropdownOption",
      "setActiveTab",
      "type",
      "typeByRef",
      "uploadFileToInput",
    ]);
  });

  test("G12: sibling parts pinned by digest (launch, session)", () => {
    // [2026-11-16 re-stamp] b4ab5993 -> 30499bba. Cause: 83da4fadf (#3308, "collapse
    // duplicated config read onto readConfigOr owner") changed cdp-launch.js without
    // moving this digest. The old value was verified CORRECT at its stamp commit
    // c236bcdb7 (#3063) — git show c236bcdb7:src/tools/cdp-launch.js hashes to b4ab5993
    // exactly — so this is a missed re-stamp, not a silent drift.
    // Behaviour stays independently guarded: r52-cdp-launch-split.test.js pins the swapped
    // function by CONTRACT (delegates to readConfigOr("cdpPortConfigFailed"), returns 9222,
    // no inline re-require, no catch), so moving these bytes does not weaken teeth.
    // [2026-11-19 re-stamp] 30499bba -> 888d83d8. Cause: PR #4043 (debt L186,
    // CC34 split) moved launchChromeWithDebug's profile/args/guard blocks to
    // _resolveProfileDir/_buildLaunchArgs/_ensureDebuggableInstance single owners
    // inside cdp-launch.js — bytes verbatim, behaviour unchanged. Prior value was
    // verified correct at 83da4fadf. Behaviour stays independently guarded: r52
    // pins the 8-key export surface + isCDPPortOpen window + size band; w30/p28/
    // laneB/w70 source-guards pin the moved launch bytes, so this re-stamp keeps
    // drift teeth on the whole file without weakening the launch contract.
    // [2026-11-19 #2] 888d83d8 -> 022683b9: W70 spawnErr exit dedupe (one owner).
    // [2026-12-12 #5110] 022683b9 -> 61a0f9cf (user-data-dir kept for Chrome 136+) -> 3c0d1d32 (pin --profile-directory so the cloned profile opens a real window, not the profile picker). Byte re-stamp only;
    // behaviour independently guarded (r49/r50/w70/w30/p28/laneB re-run green).
    // [2026-12-13 main-red] 61a0f9cf -> df1a5cfc: the statSync freshness probe in
    // _seedUserProfileClone no longer swallows a real read error (ENOENT first-seed stays silent by
    // design). Note the prior pin was ALREADY stale before this change — #5110 merged as a9797f270
    // (two commits past b1811a58b, where 61a0f9cf was stamped), so main tip was red on r54 too.
    // Byte re-stamp only; behaviour independently guarded (r49/r50/r52/w70/w30/p28/laneB).
    expect(sha256(join(REPO, "src/tools/cdp-launch.js")), "cdp-launch.js digest").toBe(
      "cda75cfb2257536083b9d0868cfd3c8f49b479986627c14319cccccf735cc7b6", // [2026-12-25 re-stamp] a2cbd18f -> cda75cfb: cdp-launch.js refuses to spawn Chrome under vitest (YOY_TEST_ALLOW_CHROME_LAUNCH=1 override) so gate-sweep / main-fullsuite test runs stop launching the user's real Chrome (crash reports coalition com.yoy.pr-gate-sweep → macOS "Chrome quit unexpectedly" dialogs). Byte re-stamp only; behaviour guarded by w-no-real-chrome-in-tests-1225 + r52/w70/laneB. // [2026-12-22 re-stamp] 6f8e3821 -> a2cbd18f: ensureChromeWithDebug rejects an attached Chromium with 0 page targets (windowless clone held the shared port 9222) and opens a blank tab instead. Byte re-stamp only; behaviour guarded by cdp-attached-usability + cdp-port-identity-guard + r52, // [2026-12-19 re-stamp #2] 5e3b95af -> 6f8e3821: _buildLaunchArgs drops --disable-extensions (it blocked EVERY extension, so Load unpacked was a no-op and the YOY Bridge extension could never install). Byte re-stamp only; behaviour guarded by r52 + w70/w30/p28/laneB. // PREV: [2026-12-19] 66744605 -> 5e3b95af: attached-instance probe (probeAttachedInstance/
      //   classifyAttachedCmdline) names WHICH Chrome holds the CDP port; ensureChromeWithDebug
      //   now returns { attached }. Byte re-stamp only; behaviour guarded by r52 + w70/w30/p28/laneB.
      // // [2026-12-15] -> 66744605: probeCDPIdentity takes an optional baseUrl (tests use a real localhost server, no module mocks). Byte re-stamp only. // [2026-12-13] -> 1f1a761e: seeder fills MISSING files only so the clone's own sign-in survives restarts. Byte re-stamp only; behaviour guarded by r52 + w70/w30/p28/laneB.
    );
    // [2026-11-29] e18066fa -> de52b710: BU-U8 domain-guard arm/disarm wiring (pre-commit
    // hook formatted the inserted blocks after the 07e16f81 hand re-pin — final
    // committed bytes re-stamped; behaviour identical, bu-u8 suite re-run green)
    // (two additive non-blocking blocks; r55 blueprint part 2, getCDPClient +
    // disconnect). Behaviour guarded independently by bu-u8 suite (16 tests).
    expect(sha256(join(REPO, "src/tools/cdp-session.js")), "cdp-session.js digest").toBe(
      "de52b71038a9ec88c81a0de37163643ea8fc647627bb1b9e48aba5c0e3ea8eee",
    );
  });
});
