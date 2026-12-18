/**
 * r31 — account.js profile-family middle-split contract (AME Cycle 25).
 *
 * WHAT HAPPENED
 * -------------
 * account.js (49,466B / 1,410 lines) was split at HEAD pin 4a37c473:
 *   zone L378-1292 (915 lines, 30,134B) -> src/renderer/js/account-profile.js
 *     (Edit Profile + email verification + signup/beta-country routing +
 *      timezones + activation gate + usage tracking, byte-verbatim, incl.
 *      the five window._session* load-time seeds)
 *   head = A(L1-377) + B(L1293-1410) = 19,331B — under the 40k red line.
 *
 * GEOMETRY: middle-cut, part BEFORE head in the defer chain (Cycle 21/24
 * playbook). Why part-first: classic scripts share global lexical scope;
 * head load-time riders (window.X = X, L1326-1366) must find zone symbols
 * already declared. Head references zone symbols (loadAccountTab ->
 * checkAndHandleActivation, doSignIn -> _startUsageTracking) only at call
 * time, so defer order is irrelevant for those.
 *
 * Lineage: zone bytes are taken from `git show <pin>:<path>` at runtime —
 * no fixture files, no hand-copied hashes (Cycle 19 rule).
 *
 * C633 rebase (AME u313 刀3): account-profile.js was carved again — the
 * tz-selector + activation-gate + usage-tracking subzone (its L625-920,
 * 296 lines, a TAIL cut) moved byte-verbatim to account-tz-activation.js,
 * which loads AFTER account-profile.js and BEFORE account.js (same
 * classic-script scope rules; head/cross-file consumers reference these
 * symbols at call time only). G1/G2/G3/G4/G7 rebased + new G10 guards the
 * part2 lineage, same playbook as the C140/C147/C581 amendments.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const PIN = "4a37c473f88dc88ffb629c99bcfe73a8765068a7";
// C140: last sanctioned account.js lineage (W126 sign-in-methods mount).
// ── [2026-12-11 Eric] re-pin #8: pin-only fix, zero content delta (PR #5054 squash) ──────
// 311e6db93 was the PRE-SQUASH commit of hugo/pw-strength-label — the same mistake
// re-pin #6 fixed for f1ab405957. It was never an ancestor of main and its branch was
// deleted after the squash, so G9 was red on EVERY clean clone (CI run 48634615248,
// shard 4/4: "git show 311e6db93:… fatal: invalid object name") while staying green
// only on machines holding the stale remote-tracking ref. Re-pointed at the landed
// squash commit 7f7f35f61; account.js blob c99821d2c is identical at both shas and at
// main, so G9 compares the same bytes as before. Reachability is now pinned by
// r31-pin-reachability.test.js (P1), which names the owning file for any future pin
// that a clean clone cannot resolve.
const HEAD_PIN = "7f7f35f61"; // debt 2026-11-19 re-pin (escHtml 3 hand-copies -> js/esc-html.js owner, -8L) — pointed at the SQUASH commit on main because the original branch sha f1ab405957 was discarded by squash-merge and is unreachable from any clone (fresh-clone red: "invalid object name"); bytes verified identical 21a744074 vs f1ab405957 pre-merge, zero content delta
// C633: last sanctioned account-profile.js lineage (tz+activation carve base).
const PART_PIN = "349dccadc9bf52237fb9e193a0948a2e88b24549"; // C632 (connect-tab sweep commit)
// [C748] u647 sync-lane lineage: re-indented + re-sliced the renderer family
// (account-profile 29.6KB->15.4KB); supersedes the C632/C633 pin math below.
const SYNC = "23e50563cab4ab98d18c7b29d3ae9adf46a09b5c";
// [W1109] part2 re-pin (attribution, same playbook as C140/C147/C748).
// account-tz-activation.js was no longer byte-frozen: 9 swallowed failures on
// the timezone selector / activation gate / usage tracker became a bounded
// deduped trail, and two unguarded localStorage calls (the real bugs — a
// locked-down storage killed the whole selector) moved behind safe wrappers.
// Only G10's part2 pin moves; SYNC still pins account-profile.js at C748.
// W1110 (fix/activation-gate-failclosed-w1110): sanctioned re-pin —
// showActivationScreen hardened fail-closed (missing gate nodes no longer
// throw into account.js's catch -> hideActivationScreen fail-open chain).
// [2026-11-24 06:45] re-pin #6: #4539 (3fed55a30, i18n r84b) routed every account-pane
// string through window.t — account-tz-activation.js +4,331B (9,880 -> 14,211). Real,
// sanctioned, tested change; the sync-lane pin is what failed, not the code. Re-pointed
// at the landed squash commit (reachable from origin/main; bytes verified identical to
// the worktree copy).
const PART2_SYNC = "3fed55a307835749af2aff6ef85b655d67c8cab8";
const HEADF = "src/renderer/js/account.js";
const PART = "src/renderer/js/account-profile.js";
const PART2 = "src/renderer/js/account-tz-activation.js";
const HTML = "src/renderer/index.html";
const RED_LINE = 40960; // scanner threshold: find -size +40k
const ZONE_START = 378; // 1-based, inclusive
const ZONE_END = 1292; // 1-based, inclusive
// C633: tz+activation subzone within PART at PART_PIN — L625-920 (1-based,
// inclusive), a tail cut. PART2_HEADER = its 6-line comment header.
const TZ_ZONE_START = 625;
const TZ_ZONE_END = 920;
const PART2_HEADER_LINES = 6;

const headSrc = fs.readFileSync(path.join(ROOT, HEADF), "utf8");
const partSrc = fs.readFileSync(path.join(ROOT, PART), "utf8");
const part2Src = fs.readFileSync(path.join(ROOT, PART2), "utf8");
const git = (file, rev = PIN) =>
  execFileSync("git", ["show", `${rev}:${file}`], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

const gitLines = () => git(HEADF).split("\n");
// zone: L378..L1292 inclusive; last element is "" (L1292 blank) so the
// join ends with exactly one trailing newline (surgery-verified byte math).
const zone = () =>
  gitLines()
    .slice(ZONE_START - 1, ZONE_END)
    .join("\n");

// Zone family: every top-level (6-space fossil indent) declaration that
// moved to the part. Provenance: grep at pin; zero cross-file consumers.
// C633: the tz/activation members below moved on to PART2 (TZ_FNS/_tzClockTimer).
const FAMILY_FNS = [
  "accShowEditProfile",
  "accCloseEditProfile",
  "accPopulateEditProfile",
  "accEpSyncDisplay",
  "accEpMarkDirty",
  "accEpClearDirty",
  "accSaveProfile",
  "accEpOnCountryChange",
  "accCheckVerified",
  "accResendVerification",
  "accTogglePw",
  "accCheckPwMatch",
  "accToggleRef",
  "accOtherRef",
  "toggleSignupMode",
  "onBetaPrefixChange",
  "onBetaCountryChange",
];
// C633: tz-selector + activation-gate + usage-tracking family -> PART2.
const TZ_FNS = [
  "_tzLabel",
  "accPopulateTimezones",
  "accTickTimezoneClock",
  "accTimezoneChanged",
  "showActivationScreen",
  "hideActivationScreen",
  "checkAndHandleActivation",
  "_startUsageTracking",
  "_endUsageTracking",
  "_trackTabView",
];
const FAMILY_STATE = ["_signupMode", "_STATES", "_NO_STATE", "_PHONE_PREFIX"];

describe("r31 account.js profile-family middle-split (Cycle 25)", () => {
  it("G1: index.html loads account-profile.js then account-tz-activation.js immediately BEFORE account.js", () => {
    const html = fs.readFileSync(path.join(ROOT, HTML), "utf8");
    const partTag = '<script defer src="js/account-profile.js"></script>';
    const part2Tag = '<script defer src="js/account-tz-activation.js"></script>';
    const headTag = '<script defer src="js/account.js"></script>';
    const p = html.indexOf(partTag);
    const p2 = html.indexOf(part2Tag);
    const h = html.indexOf(headTag);
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p2).toBeGreaterThanOrEqual(0);
    expect(h).toBeGreaterThanOrEqual(0);
    // adjacency (C633): part -> part2 -> head, nothing but whitespace between
    expect(html.slice(p + partTag.length, p2)).toMatch(/^\s+$/);
    expect(html.slice(p2 + part2Tag.length, h)).toMatch(/^\s+$/);
  });

  // C633 rebase: Cycle-25 zone byte-reassembly can no longer be exact for
  // account-profile.js — the tz+activation subzone (L625-920 at PART_PIN)
  // was carved out byte-verbatim to PART2 (tail cut). The part is now
  // pinned to PART_PIN minus that subzone, byte-verbatim. The Cycle-25
  // zone() helper keeps serving G8 below.
  it("G2: part === its sanctioned sync lineage (23e50563c), byte-verbatim", () => {
    // [C748] The u647 sync lane (23e50563c) de-indented and re-sliced the
    // renderer family (account-profile 29.6KB->15.4KB; tz subzone re-homed);
    // the C632/C633 PART_PIN tail-cut math is superseded. part is frozen to
    // its exact bytes at the sync lineage (live diff-verified identical).
    // [W1114-AP silentCatch amendment] The sync-lineage bytes carried a bare
    // catch (_) {} after the local YOY-profile save (accSaveProfile, pin
    // L107-108): a locked-down storage fell through with zero trace. The
    // sanctioned change is the #2911/#2912/#2914/#2916 renderer playbook —
    // bounded tagged warn, zero behaviour change (same fallthrough; the IPC
    // save below remains the durable copy). Reverse map below is
    // content-anchored and exactly-once; the pin itself is UNTOUCHED, so any
    // OTHER drift still reds with attribution (not a blind byte bump).
    const before = ['    localStorage.setItem("YOY-profile", JSON.stringify(localProfile));', "  } catch (_) {}"];
    const after = [
      '    localStorage.setItem("YOY-profile", JSON.stringify(localProfile));',
      "  } catch (e) {",
      "    // Expected only when storage is locked down (hardened webview / private",
      "    // mode); the IPC save below is the durable copy — fall through as before.",
      '    console.warn("[renderer:account-profile] local save failed:", e?.message ? e.message : String(e).slice(0, 80));',
      "  }",
    ];
    // [A1 account:edit-profile-false-success-swallow 2026-11-22] #4354: the
    // transport/IPC .catch used to collapse to `{ _localOnly: true }`, so the
    // `if (result?.error) throw` gate below never fired and the renderer showed
    // "profile saved" with nothing durable written. The sanctioned fix keeps
    // _localOnly (fall-through semantics unchanged) and adds `error` so the
    // gate rejects the save. Reverse map below is content-anchored + exactly
    // once; the sync pin itself stays UNTOUCHED.
    const a1Before = ["          })", "          .catch((e) => ({ _localOnly: true }))"];
    const a1After = [
      "          })",
      "          .catch((e) => ({",
      "            // A transport/IPC failure is NOT a success. Preserve the reason so",
      "            // the `if (result?.error) throw` gate below rejects it: without this",
      '            // the renderer showed "profile saved" while nothing durable was written',
      "            // (A1 account:edit-profile-false-success-swallow, 2026-11-22).",
      "            _localOnly: true,",
      '            error: (e && e.message) || String(e) || "profile-save-transport-failed",',
      "          }))",
    ];
    const pinned = git(PART, SYNC);
    let amended = pinned;
    for (const [beforeLines, afterLines] of [
      [before, after],
      [a1Before, a1After],
    ]) {
      const oldBlock = beforeLines.join("\n");
      const first = amended.indexOf(oldBlock);
      expect(first, "sync-pin amendment anchor present").toBeGreaterThanOrEqual(0);
      expect(amended.indexOf(oldBlock, first + 1), "anchor must be unique").toBe(-1);
      amended = amended.slice(0, first) + afterLines.join("\n") + amended.slice(first + oldBlock.length);
    }
    expect(partSrc).toBe(amended);
  });

  it("G3: zone family split — 17 fns + 4 state decls stay in part; tz/activation family (10 fns + _tzClockTimer) lives in part2", () => {
    for (const fn of FAMILY_FNS) {
      expect(partSrc, `fn ${fn}`).toMatch(new RegExp(`^(?: *)(?:async )?function ${fn}\\(`, "m")); // [C748] indent-agnostic (sync lane de-indented);
    }
    for (const st of FAMILY_STATE) {
      expect(partSrc, `state ${st}`).toMatch(new RegExp(`^ *(?:const|let|var) ${st}\\b`, "m")); // [C748] indent-agnostic;
    }
    for (const fn of TZ_FNS) {
      expect(part2Src, `tz fn ${fn}`).toMatch(new RegExp(`^(?: *)(?:async )?function ${fn}\\(`, "m")); // [C748] indent-agnostic (sync lane de-indented);
      // no drift-back into the original part
      expect(partSrc, `tz fn ${fn} drifted back`).not.toMatch(new RegExp(`^(?: *)(?:async )?function ${fn}\\(`, "m")); // [C748] indent-agnostic (sync lane de-indented);
    }
    expect(part2Src, "state _tzClockTimer").toMatch(new RegExp(`^ *(?:const|let|var) _tzClockTimer\\b`, "m"));
    // load-time window._session* seeds moved with the tz family (C633)
    for (const s of ["window._usageSessionId", "window._sessionStartTime", "window._sessionToolsUsed"]) {
      expect(part2Src).toContain(s);
    }
  });

  it("G4: package.json knip entry contains the parts", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/account-profile.js");
    expect(pkg.knip.entry).toContain("src/renderer/js/account-tz-activation.js");
  });

  it("G5: part header names the pin and defer direction", () => {
    const first = partSrc.split("\n")[0];
    expect(first).toBe("// Account Profile family - extracted from account.js (AME Cycle 25).");
    expect(partSrc.slice(0, 400)).toContain("4a37c473");
    expect(partSrc.slice(0, 400)).toContain("BEFORE account.js");
  });

  it("G6: head no longer defines any zone family member (no drift-back)", () => {
    expect(headSrc).not.toContain("\u2500\u2500 Edit Profile");
    for (const sentinel of [
      "function accShowEditProfile",
      "function checkAndHandleActivation",
      "function _startUsageTracking",
      "function accPopulateTimezones",
    ]) {
      expect(headSrc, sentinel).not.toContain(sentinel);
    }
    expect(headSrc).not.toContain("window._sessionStartTime = Date.now()");
  });

  it("G7: all three files are under the 40k scanner red line", () => {
    expect(fs.statSync(path.join(ROOT, HEADF)).size).toBeLessThan(RED_LINE);
    expect(fs.statSync(path.join(ROOT, PART)).size).toBeLessThan(RED_LINE);
    expect(fs.statSync(path.join(ROOT, PART2)).size).toBeLessThan(RED_LINE);
  });

  it("G8: closed-set — all 38 window riders from the pin survive verbatim in head", () => {
    const pinned = git(HEADF);
    const riderRe = /^window\.([A-Za-z_$][\w$]*) = \1;$/gm;
    const pinnedRiders = pinned.match(riderRe) ?? [];
    expect(pinnedRiders.length).toBe(38); // 12 (L1326-1337) + 26 (L1341-1366)
    // C581 amendment (W160): the three social sign-in riders moved to their single
    // owner, renderer/js/social-signin.js, together with the (shadowed) pre-W123
    // function bodies they exported. They are REMOVALS with attribution, not drift:
    // the remaining 35 must still survive verbatim.
    const REMOVED_TO_SOCIAL = [
      "window.accGoogleSignIn = accGoogleSignIn;",
      "window.accAppleSignIn = accAppleSignIn;",
      "window.accMicrosoftSignIn = accMicrosoftSignIn;",
    ];
    for (const gone of REMOVED_TO_SOCIAL) {
      expect(pinnedRiders, gone).toContain(gone);
      expect(headSrc, gone).not.toContain(gone);
    }
    const survivors = pinnedRiders.filter((r) => !REMOVED_TO_SOCIAL.includes(r));
    expect(survivors.length).toBe(35);
    for (const r of survivors) {
      expect(headSrc, r).toContain(r);
    }
    // zone-symbol riders specifically still resolve via part-before-head
    for (const r of [
      "window.accEpOnCountryChange = accEpOnCountryChange;",
      "window._startUsageTracking = _startUsageTracking;",
      "window.checkAndHandleActivation = checkAndHandleActivation;",
      "window.accShowEditProfile = accShowEditProfile;",
    ]) {
      expect(headSrc, r).toContain(r);
    }
  });

  // C140 rebase (W126 2c54c9de): W126 added a sanctioned +11-line
  // sign-in-methods mount block into segment A, so byte-reassembly from the
  // Cycle-25 pin can no longer be exact. The Cycle-25 pin KEEPS guarding the
  // zone/part lineage (G2/G3/G8 use it). G9 now pins head byte-verbatim to
  // the last sanctioned account.js commit — any drift re-reds with attribution.
  // C147 rebase (W148 e4dcaf45): W148 added a sanctioned +9-line
  // YOYAccountEmailLink mount block (fail-soft, zero removals) into segment
  // A — head re-pinned at the drift commit, same playbook as C140/W126.
  // [debt 2026-11-19 f1ab405957] re-pin #4, same playbook: the local _escHtml
  // hand-copy (8 lines) was deleted because js/esc-html.js is now its single
  // owner. Pure removal + 2 comment lines, zero behaviour change (equivalence
  // harness: 0 diffs vs the deleted copy over a 16-input matrix). G2/G3/G8
  // zone lineage and G5 sizes / G6 consts / G10 part2 are untouched.
  // [debt 2026-11-19 beat 21a744074] re-pin #5: #4's pin f1ab405957 was the
  // pre-squash BRANCH sha — squash-merge discarded it, so it was unreachable
  // from origin/main and G9 went red on every fresh clone ("invalid object
  // name"). Re-pointed at the landed squash commit 21a744074; account.js bytes
  // verified identical between the two (zero content delta — pin-only fix).
  // ── [2026-12-10 Hugo] re-pin #7, same playbook: PR #5054 (A1 account:pw-strength-label) ──────
  // changed 2 product lines in updatePasswordStrength (`|| "Very strong"` -> `?? ""` on
  // the label and colour lines, +3 comment lines): a score-0 password used to read
  // "Very strong" over an empty bar. account.js was byte-identical on main between
  // re-pin #5 and this change (blob afc427c4edb7 at both 3a5d176c0 and ee821c4f2), so
  // re-pointing the pin adds ONLY this fix to the sanctioned lineage. The declared A17/A18
  // amendments are already INSIDE the squash (pre-squash sha 311e6db93), so they are no longer reversed: G9 now asserts
  // they are PRESENT (a silent drift-back still fails). Their behaviour stays pinned by
  // acc-guest-version-pill.test.js and p3-account-guest-version-fill.test.js.
  // G2/G3/G8 zone lineage and G5/G6/G10 are untouched.
  // ── [2026-12-07 Charles] declared amendment: guest version pill (PR #4997) ──────────────────
  // [re-pin #7] A17 + A18 are part of the lineage pinned above. The A17_OLD block and the
  // revertA17/revertA18 helpers were retired; A17_NEW is kept so G9 can assert it is present.
  // account.js used to fill ONLY the signed-in pill (acc-version-label); a guest read "YOY Version —".
  // The fix fills every pill on the page. Reverted here (byte-exact) so G9 keeps measuring the
  // sanctioned lineage rather than this fix; behaviour is pinned by acc-guest-version-pill.test.js.
  const A17_NEW = [
    "          // Both version cards ship a pill: the guest one (not signed in) and the",
    "          // signed-in one. Fill every pill that is on the page.",
    "          const text = v?.version",
    '            ? "v" + v.version',
    '            : typeof v === "string"',
    '              ? "v" + v',
    '              : "—";',
    '          for (const id of ["acc-guest-version-label", "acc-version-label"]) {',
    "            const el = document.getElementById(id);",
    "            if (el) el.textContent = text;",
    "          }",
  ].join("\n");
  // ── [2026-12-07 Charles] declared amendment A18: the guest path renders the version pill ─────
  // loadAccountTab() calls _renderAccountVersionLabel() on the SHARED path (a guest used to read
  // "YOY Version —" forever because the renderer only ran from the signed-in branch). The single
  // added line is filtered out before G9's lineage compare; behaviour is pinned by
  // p3-account-guest-version-fill.test.js.
  const A18_LINE = "_renderAccountVersionLabel().catch("; // the one added guest-path call

  it("G9: head === last sanctioned lineage pin (pw-strength label `??` fix)", () => {
    const pinned = git(HEADF, HEAD_PIN);
    expect(headSrc).toBe(pinned); // byte-verbatim; any undeclared drift re-reds with attribution
    expect(pinned.split(A17_NEW).length - 1, "A17 amendment still in the lineage").toBe(1);
    expect(pinned.split(A18_LINE).length - 1, "A18 amendment still in the lineage").toBe(1);
  });

  // C633: part2 lineage — account-tz-activation.js is exactly its 6-line
  // comment header + the tz subzone carved byte-verbatim from PART_PIN.
  // Guard r151. No fixture files (Cycle 19 rule) — bytes come from the pin.
  it("G10: part2 === its sanctioned sync lineage (3fed55a30), byte-verbatim; header names lineage", () => {
    // [C748] superseded the C633 zone-reassembly against PART_PIN (sync lane
    // re-homed the tz subzone bytes); part2 is frozen to its own bytes at the
    // sync lineage (live diff-verified identical). Header lineage checks kept.
    expect(part2Src).toBe(git(PART2, PART2_SYNC));
    const hdr = part2Src.split("\n").slice(0, PART2_HEADER_LINES).join("\n");
    expect(hdr).toContain("account-tz-activation.js");
    expect(hdr).toContain("349dccadc"); // names its lineage pin
    expect(hdr).toContain("r151"); // guard id
  });
});
