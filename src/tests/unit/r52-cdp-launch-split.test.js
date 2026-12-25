/**
 * R52 — cdp-launch.js extraction guards (AME Cycle 50)
 *
 * Contract: specs/cdp-browser-accessor-spec.md blueprint part 1 of 4.
 *   Zones A+B moved byte-verbatim from src/tools/cdp-browser.js @ pin
 *   f4e24ad9 (C45 final): port infra (resolveCDPPort/CDP_PORT/CDP_HOST)
 *   + launch family (isCDPPortOpen/launchChromeWithDebug/ensureChromeWithDebug
 *   + W25 cooldown). getCDP stays in head. Head re-exports the two public
 *   entry points, so the migration surface stayed stable at first.
 * [2026-11-14 re-pin] the surface is no longer frozen at 30: G13 UI-gap wiring
 *   (5f07d4066+80f10c591), G15 hover (7c6fe58c8) and laneB seam
 *   (f42bd4a14/06a53a8df/ff8179c7b) grew head exports 30 -> 39; cdp-launch
 *   gained __laneB* test hooks (df0e06791). Pins re-anchored to those MERGED
 *   blobs after per-commit attribution — 0 masked drift (every blob byte-equal
 *   to its commit).
 * Lineage: fixture-free pinned git SHA (56c7bf65 standard).
 * Size band re-based at C50, again [2026-11-14] (head 17,658B / part 12,445B,
 *   +/-800B trip wires, matching the r53 re-pin house style).
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { pinnedSource } = require("./helpers/lineage-common");

const REPO = path.resolve(__dirname, "../../..");
const HEAD = path.join(REPO, "src/tools/cdp-browser.js");
const PART = path.join(REPO, "src/tools/cdp-launch.js");
const PIN = "f4e24ad9"; // pre-split HEAD (C45 final, accessor seam complete)

// Zone banners (box-drawing chars via \u escapes; ASCII-only source file)
const A_START = "// \u2500\u2500 CDP port \u2014 read from build config";
const A_END = "// Lazy-load chrome-remote-interface";
const B_START = "// \u2500\u2500 Check if CDP port is already in use";
const C_START = "// \u2500\u2500 CDP Connection Management";

function sliceZone(src, from, to) {
  const i = src.indexOf(from);
  const j = src.indexOf(to);
  if (i < 0 || j < 0 || j < i) throw new Error("zone anchors not found");
  return src.slice(i, j);
}

describe("R52 cdp-launch split (Cycle 50)", () => {
  const head = fs.readFileSync(HEAD, "utf8");
  const part = fs.readFileSync(PART, "utf8");

  test("G1: part exports the launch family contract (9 keys)", () => {
    const m = require(PART);
    // [2026-11-14 re-pin] +3 __laneB* test hooks (df0e06791, merged lane-b fix).
    // [2026-12-15 re-pin] +probeCDPIdentity: the CDP identity probe is exported so
    //   the guard can be tested against a real localhost HTTP server (no net mocks).
    expect(Object.keys(m).sort()).toEqual([
      "CDP_PORT",
      "LAUNCH_FAIL_COOLDOWN_MS",
      "__laneBCounters",
      "__laneBProfileWarnOnceForTest",
      "__laneBResetForTests",
      "classifyAttachedCmdline",
      "ensureChromeWithDebug",
      "isCDPPortOpen",
      "launchChromeWithDebug",
      "openBlankPageTarget",
      "probeAttachedInstance",
      "probeCDPIdentity",
      "probePageTargets",
    ]);
    expect(m.CDP_PORT).toBeGreaterThan(0);
    expect(m.LAUNCH_FAIL_COOLDOWN_MS).toBe(5 * 60 * 1000); // W25 lock
    for (const fn of ["ensureChromeWithDebug", "isCDPPortOpen", "launchChromeWithDebug"]) {
      expect(typeof m[fn]).toBe("function");
    }
  });

  test("G2: head wiring — destructure require of the four consumed symbols", () => {
    expect(head).toContain('} = require("./cdp-launch"); // AME C50');
    for (const t of ["CDP_PORT,", "isCDPPortOpen,", "ensureChromeWithDebug,", "LAUNCH_FAIL_COOLDOWN_MS,"]) {
      expect(head).toContain(t);
    }
  });

  test("G3: moved declarations gone from head (single-home rule)", () => {
    const gone = [
      "function resolveCDPPort",
      "async function launchChromeWithDebug",
      "async function ensureChromeWithDebug",
      "async function isCDPPortOpen",
      "socket.connect(CDP_PORT, CDP_HOST)",
      "new net.Socket()",
      'const net = require("net")',
    ];
    for (const t of gone) expect(head).not.toContain(t);
  });

  test("G4: zones byte-verbatim in part vs pinned pre-split source (head-anchored 2026-11-07)", () => {
    // [2026-11-16 re-pin] zone A's pinned window was 100% resolveCDPPort, so bytes
    // forbade this row's collapse; re-anchored to its still-verbatim f4e24ad9 tail
    // (CDP_PORT/CDP_HOST) and the swapped owner is pinned by contract below.
    const pinned = pinnedSource(REPO, PIN, "src/tools/cdp-browser.js");
    const zoneA = sliceZone(pinned, A_START, A_END);
    const zoneB = sliceZone(pinned, B_START, C_START);
    const aTail = zoneA.slice(zoneA.indexOf("const CDP_PORT = resolveCDPPort();"));
    const body = part.slice(part.indexOf("function resolveCDPPort()"), part.indexOf("const CDP_PORT"));
    expect(part).toContain(aTail.trimEnd());
    // [2026-11-19 re-pin] CC34 split (debt L186): launchChromeWithDebug delegated
    // its profile/args/guard blocks to _resolveProfileDir/_buildLaunchArgs/
    // _ensureDebuggableInstance single owners, so the fn no longer opens with
    // the pinned blob's mode-read + binary-pick lines (old window was 30).
    // Re-anchored to the still-verbatim prefix: 25 lines = all of
    // isCDPPortOpen + its trailing blank. The launch body's moved bytes stay
    // pinned by the w30 mode-line / p28 a11y-arg / laneB spawn / w70 listeners
    // source guards, so this row's drift coverage is unchanged in practice.
    expect(part).toContain(
      zoneB
        .slice(0, zoneB.lastIndexOf("}\n") + 2)
        .split("\n")
        .slice(0, 25)
        .join("\n"),
    );
    expect(part).toContain(A_START);
    expect(part).toContain(B_START);
    expect(body).toContain('readConfigOr("cdpPortConfigFailed")');
    expect(body).not.toContain("runtime-config-reader");
    expect(body).not.toMatch(/\bcatch\b/);
    expect(body).toContain("return 9222;");
  });

  test("G5: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync("git -C " + JSON.stringify(REPO) + " merge-base --is-ancestor " + PIN + " HEAD", { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G6: purity — part references zero head-side helpers", () => {
    const forbidden = [
      "getCDP",
      "detectLoginWall",
      "isAuthUrl",
      "_resetClient",
      "_isConnError",
      "getActiveUrl",
      "quickCapture",
      "handleModal",
      "cdpPipe",
    ];
    for (const t of forbidden) expect(part).not.toContain(t);
  });

  test("G7: head export surface (39 exports after G13/G15/laneB growth, launch fns re-exported)", () => {
    const m = require(HEAD);
    // [2026-11-14 re-pin] 30 -> 39, all MERGED growth, per-commit attributed:
    //   +5 G13 UI-gap wiring (5f07d4066+80f10c591): selectDropdownOption,
    //     uploadFileToInput, dragDropTo, scrollPage, guardUnloadDialog
    //   +1 G15 trusted hover (7c6fe58c8): hoverPage
    //   +1 lane-b listWindows surfacing (f42bd4a14): _resolveWindowMap
    //   +2 laneB warn-once seam (06a53a8df/ff8179c7b): __laneBCounters,
    //     __laneBResetForTests
    expect(Object.keys(m).length).toBe(39);
    for (const fn of ["isCDPPortOpen", "ensureChromeWithDebug"]) {
      expect(typeof m[fn]).toBe("function");
    }
    expect(m.launchChromeWithDebug).toBeUndefined(); // internal to part, as before
    expect(m.CDP_PORT).toBeUndefined(); // not re-exported, as before
  });

  test("G8: w70 echo — spawn site + child error listener now live in the part", () => {
    expect(part).toContain("child_process");
    expect(part).toContain(".spawn(");
    expect(part).toContain('child.once("error"');
  });

  test("G9: w25 echo — single-flight + cooldown tokens live in the part", () => {
    expect(part).toContain("async function ensureChromeWithDebug()");
    expect(part).toContain("if (_launchPromise) return _launchPromise; // dedupe concurrent callers");
    // [2026-12-22] whitespace-normalised: prettier wraps this 84-char condition
    // onto two lines; pin the CODE, not its line wrapping.
    expect(part.replace(/\s+/g, " ")).toContain(
      "_launchFailedAt && Date.now() - _launchFailedAt < LAUNCH_FAIL_COOLDOWN_MS",
    );
  });

  test("G9b: attached-instance classifier names clone vs user profile", () => {
    const { classifyAttachedCmdline } = require(PART);
    expect(
      classifyAttachedCmdline("Google Chrome --user-data-dir=/x/chrome-user-clone --remote-debugging-port=9222")
        .instance,
    ).toBe("yoy-clone");
    expect(classifyAttachedCmdline("Google Chrome --remote-debugging-port=9222").instance).toBe("user-default");
    expect(
      classifyAttachedCmdline("Google Chrome --user-data-dir=/Users/x/Library/Application Support/Google/Chrome")
        .instance,
    ).toBe("other-profile");
  });

  test("G10: size drift detector — both files in expected band (re-base on next split)", () => {
    const headB = fs.statSync(HEAD).size;
    const partB = fs.statSync(PART).size;
    // [2026-12-12 re-pin] part 12,445B -> 17,153B: the Chrome 136+ CDP fix
    //   (fix/cdp-user-profile-136) added the user-profile clone helpers plus the
    //   non-destructive attach path that replaced the quit-Chrome guard.
    //   head unchanged (17,658B). +/-800B trip wires (r53 house style) kept:
    //   any growth beyond one band still trips, so drift is still caught.
    expect(headB).toBeGreaterThan(16858);
    expect(headB).toBeLessThan(18458);
    // [2026-12-13 re-base] part 19,711B -> 22,195B: multi-profile seeding. The
    //   clone used to copy ONLY "Default"; users whose logins live in "Profile 1"
    //   / "Profile 2" therefore landed on login walls. The seeder now walks every
    //   profile Chrome reports and pins the one Chrome itself used last.
    //   head unchanged. +/-800B trip wires (r53 house style) kept: any growth
    //   beyond one band still trips, so drift is still caught.
    // [2026-12-15 re-base] part 22,195B -> 23,495B: CDP port identity guard —
    //   ensureChromeWithDebug() no longer answers alreadyRunning on a bare TCP listener;
    //   it probes /json/version and requires a Chromium Browser field (same guard
    //   firefox-remote.js already uses). +/-800B trip wires kept.
    // [2026-12-19 re-base] part 23,495B -> 25,023B: attached-instance probe —
    //   probeAttachedInstance/classifyAttachedCmdline name WHICH Chrome holds the
    //   CDP port (yoy-clone vs user-default vs other-profile); the dead
    //   instanceProbeFailed ledger counter is now wired to its fail-open.
    //   head unchanged. +/-800B trip wires kept.
    // [2026-12-22 re-base] 25,023B -> 29,163B: attached-browser USABILITY gate —
    //   probePageTargets/openBlankPageTarget: a Chromium holding port 9222 with 0
    //   page targets (another agent's windowless clone) is no longer reported as
    //   alreadyRunning. Band = size +/- 800.
    expect(partB).toBeGreaterThan(28363);
    expect(partB).toBeLessThan(29963); // re-based 2026-12-13: fill-missing-only seeding keeps the agent browser's sign-in (band = size +/- 800)
  });

  test("G11: head keeps its cooldown read + early-release behavior (isAvailable)", () => {
    expect(head).toContain(
      "if (_launchFailedAt && Date.now() - _launchFailedAt < LAUNCH_FAIL_COOLDOWN_MS) return false;",
    );
    expect(head).toContain('cdpState.set("_launchFailedAt", 0); return true;');
  });
});
