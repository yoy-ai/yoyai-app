/**
 * W216 / PLAN unit P6 â€” the P10 buildid-provenance gate gets REPEATABLE teeth.
 *
 * THE HOLE THIS CLOSES (measured in W215, not guessed)
 *   W213 added P10 to deploy.js and certified it with three one-off real runs
 *   (positive PASS / negative ABSENT / negative UNTRACKED). W215 then ran
 *   `npx vitest run` (621 files, 7020 tests, exit 0) and a tree-wide census:
 *   ten files mention `buildid`, every one of them about stamps/fingerprints/
 *   lineage, and NONE asserted P10's fail-closed semantics. Consequence: any
 *   future edit near deploy.js:452-512 could delete the gate while the suite
 *   stayed fully green. "621/621 green" proved no regression â€” not that P10
 *   was still alive.
 *
 * WHY THIS IS A REFACTOR AND NOT JUST A TEST
 *   P10 was unreachable from a unit test: deploy.js resolves ROOT from
 *   __dirname with no env override, and its last statement is a bare `main()`,
 *   so requiring it would attempt a real deploy. The ABSENT / UNTRACKED cases
 *   cannot be fabricated inside the real repo without mutating a tracked file.
 *   So the decision was extracted verbatim into
 *   scripts/chat-link-rig/lib/buildid-provenance.js (pure: no fs, no git) and
 *   deploy.js now calls it. The I/O and `report.buildIdFile` stay in deploy.js;
 *   only the verdict moved. A positive control run after the change printed the
 *   identical âœ… P10 line and left all 33 deploy artifacts byte-identical.
 *
 * HOW THIS TEST AVOIDS BEING DECORATION
 *   1. Every branch is driven through the REAL exported function â€” no regex
 *      wishing, no reimplementation of the logic under test.
 *   2. Ordering assertions exist because ordering is load-bearing: an absent
 *      file must be FAIL even when git is also broken, and an un-runnable git
 *      must be ERROR (not FAIL) even when the file looks untracked. If someone
 *      reorders the if/else ladder, these fail while every single-case test
 *      still passes.
 *   3. Wiring assertions prove deploy.js actually calls the function and still
 *      passes it every observed fact. An extracted function nobody calls would
 *      be 100% covered and 0% useful.
 *   4. A "no inline duplicate" assertion requires the verdict strings to live
 *      in exactly one place, so the two copies cannot drift apart.
 */

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const DEPLOY = path.join(REPO, "scripts/chat-link-rig/deploy.js");
const LIB = path.join(REPO, "scripts/chat-link-rig/lib/buildid-provenance.js");

const { computeBuildIdProvenance, BUILD_ID_RE, DEFAULT_REL } = require(LIB);

const REL = DEFAULT_REL;
const GOOD = "f266de117b";

/** A world where P10 passes: present, build-id shaped, tracked, not ignored. */
const healthy = () => ({
  path: REL,
  exists: true,
  value: GOOD,
  bytes: 11,
  gitRan: true,
  tracked: true,
  gitIgnored: false,
  gitErrorCode: null,
});

const deploySrc = [
  fs.readFileSync(DEPLOY, "utf8"),
  fs.readFileSync(path.join(REPO, "scripts", "chat-link-rig", "deploy-preflight.js"), "utf8"),
].join("\n"); // u255/R157: P6/P10 wiring now spans host + lifted part
// Comments are not behaviour: the P10 header comment *names* the escape hatch it
// refuses to add, so prose must not be allowed to trip (or pass) a code assertion.
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const deployCode = stripComments(deploySrc);
const libCode = stripComments(fs.readFileSync(LIB, "utf8"));
const libSrc = fs.readFileSync(LIB, "utf8");

describe("W216 P6 â€” P10 buildid provenance: three-valued contract", () => {
  test("PASS only when present + build-id shaped + tracked + not ignored", () => {
    const r = computeBuildIdProvenance(healthy());
    expect(r.state).toBe("PASS");
    expect(r.detail).toBe(REL + " = " + GOOD + " (11B, tracked in git, not ignored)");
  });

  test("FAIL when the file is ABSENT (W213 negative control A)", () => {
    const r = computeBuildIdProvenance({ ...healthy(), exists: false, value: "", bytes: 0 });
    expect(r.state).toBe("FAIL");
    expect(r.detail).toContain("ABSENT");
    expect(r.detail).toContain("Pages keeps the previous one");
  });

  test("FAIL when present but content is not a build id (existence is not provenance)", () => {
    // NB: 9- and 11-char lowercase hex are VALID under the 6..40 band (the
    // measured live value is 10 chars). Only genuinely wrong-shaped values.
    for (const bad of ["", "   ", "not-a-build-id", "{{BUILD_ID}}", "F266DE117B", "a".repeat(5), "a".repeat(41)]) {
      const r = computeBuildIdProvenance({ ...healthy(), value: bad });
      expect(r.state, "value=" + JSON.stringify(bad)).toBe("FAIL");
      expect(r.detail).toContain("does not contain a build id");
      expect(r.detail).toContain("stamp-provenance cannot read it");
    }
  });

  test("FAIL when present on disk but UNTRACKED and git-ignored (W213 negative control B = W211 root cause)", () => {
    const r = computeBuildIdProvenance({ ...healthy(), tracked: false, gitIgnored: true });
    expect(r.state).toBe("FAIL");
    expect(r.detail).toContain("EXISTS ON DISK BUT IS NOT TRACKED BY GIT");
    expect(r.detail).toContain("W211 root cause returning");
    expect(r.detail).toContain("every clean checkout will lack it");
  });

  test("FAIL when untracked but NOT ignored â€” same verdict, no bogus W211 claim", () => {
    const r = computeBuildIdProvenance({ ...healthy(), tracked: false, gitIgnored: false });
    expect(r.state).toBe("FAIL");
    expect(r.detail).toContain("EXISTS ON DISK BUT IS NOT TRACKED BY GIT");
    expect(r.detail).not.toContain("W211 root cause returning");
  });

  test("ERROR (not FAIL) when git could not be run â€” 'no index' is a different fact", () => {
    for (const code of ["ENOENT", null, undefined]) {
      const r = computeBuildIdProvenance({ ...healthy(), gitRan: false, tracked: false, gitErrorCode: code });
      expect(r.state, "code=" + String(code)).toBe("ERROR");
      expect(r.detail).toContain("git could not be run (" + (code || "unknown") + ")");
      expect(r.detail).toContain("says NOTHING about whether");
      expect(r.detail).not.toContain("NOT TRACKED BY GIT");
    }
  });
});

describe("W216 P6 â€” ordering is load-bearing, not incidental", () => {
  test("absence outranks a broken git: exists:false + gitRan:false => FAIL, never ERROR", () => {
    const r = computeBuildIdProvenance({ ...healthy(), exists: false, value: "", gitRan: false, tracked: false });
    expect(r.state).toBe("FAIL");
    expect(r.detail).toContain("ABSENT");
  });

  test("bad content outranks git: valid-looking-but-prose + gitRan:false => FAIL, never ERROR", () => {
    const r = computeBuildIdProvenance({ ...healthy(), value: "oops", gitRan: false, tracked: false });
    expect(r.state).toBe("FAIL");
    expect(r.detail).toContain("does not contain a build id");
  });

  test("un-runnable git outranks an untracked claim: gitRan:false + tracked:false => ERROR", () => {
    const r = computeBuildIdProvenance({ ...healthy(), gitRan: false, tracked: false, gitErrorCode: "EACCES" });
    expect(r.state).toBe("ERROR");
  });
});

describe("W216 P6 â€” accepted build-id shape band (measured 10 hex, band 6..40)", () => {
  test("regex band boundaries", () => {
    expect(BUILD_ID_RE.test("a".repeat(6))).toBe(true);
    expect(BUILD_ID_RE.test("a".repeat(40))).toBe(true);
    expect(BUILD_ID_RE.test("a".repeat(5))).toBe(false);
    expect(BUILD_ID_RE.test("a".repeat(41))).toBe(false);
    expect(BUILD_ID_RE.test("abcdef")).toBe(true);
    expect(BUILD_ID_RE.test("ABCDEF")).toBe(false); // uppercase is not what the stamper writes
    expect(BUILD_ID_RE.test("f266de117b")).toBe(true);
  });
});

describe("W216 P6 â€” fail-closed is total: every non-PASS input blocks", () => {
  test("no input combination returns PASS without full provenance", () => {
    const cases = [];
    for (const exists of [false, true])
      for (const value of ["", "zz", GOOD])
        for (const gitRan of [false, true])
          for (const tracked of [false, true])
            for (const gitIgnored of [false, true])
              cases.push({
                path: REL,
                exists,
                value,
                bytes: value.length,
                gitRan,
                tracked,
                gitIgnored,
                gitErrorCode: "ENOENT",
              });

    const passes = cases.filter((c) => computeBuildIdProvenance(c).state === "PASS");
    for (const c of passes) {
      expect(c.exists).toBe(true);
      expect(c.value).toBe(GOOD);
      expect(c.gitRan).toBe(true);
      expect(c.tracked).toBe(true);
      expect(c.gitIgnored).toBe(false);
    }
    // and every non-PASS verdict is a blocking one (deploy.js blocks on FAIL||ERROR)
    const nonPass = cases.filter((c) => computeBuildIdProvenance(c).state !== "PASS");
    expect(nonPass.length).toBeGreaterThan(0);
    for (const c of nonPass) expect(["FAIL", "ERROR"]).toContain(computeBuildIdProvenance(c).state);
  });

  test("contradictory observations cannot certify: tracked + ignored => ERROR", () => {
    // git will not both track a path and ignore it, so this pair is impossible
    // in a real repo. W216's exhaustive sweep caught the first extraction
    // returning PASS for it â€” i.e. certifying provenance on evidence that
    // contradicts itself. Fail-closed answer is ERROR ("the check did not
    // reliably run"), never PASS.
    const r = computeBuildIdProvenance({ ...healthy(), gitIgnored: true });
    expect(r.state).toBe("ERROR");
    expect(r.detail).toContain("contradictory observations");
  });
});

describe("W216 P6 â€” wiring: deploy.js must actually call the extracted verdict", () => {
  test("deploy.js requires the pure module", () => {
    expect(deploySrc).toContain("require('./lib/buildid-provenance')");
  });

  test("deploy.js calls computeBuildIdProvenance and passes every observed fact", () => {
    expect(deploySrc).toContain("const biVerdict = computeBuildIdProvenance({");
    for (const key of [
      "path: buildIdRel",
      "exists: biExists",
      "value: biValue",
      "bytes: report.buildIdFile.bytes",
      "gitRan: biGitRan",
      "tracked: biTracked",
      "gitIgnored: biIgnoredNow",
    ]) {
      expect(deploySrc, "missing " + key).toContain(key);
    }
    // the git error code must be forwarded, or ERROR messages lose their cause
    expect(deploySrc).toMatch(/gitErrorCode:\s*\(biGit\.error && biGit\.error\.code\) \|\| null/);
  });

  test("mark('P10') still consumes the verdict (gate cannot be silently unwired)", () => {
    expect(deploySrc).toContain("const biState = biVerdict.state;");
    expect(deploySrc).toContain("const biDetail = biVerdict.detail;");
    expect(deploySrc).toContain("mark('P10', 'buildid provenance', biState, biDetail);");
  });

  test("no inline duplicate verdict logic left in deploy.js (one source of truth)", () => {
    // The decision strings now live only in the lib. If someone re-inlines them,
    // the two copies can drift and this test fails.
    expect(deployCode).not.toContain("EXISTS ON DISK BUT IS NOT TRACKED BY GIT");
    expect(deployCode).not.toContain("stamp-provenance cannot read it");
    expect(deployCode).not.toContain("the upload manifest will carry no build id");
    expect(libCode).toContain("EXISTS ON DISK BUT IS NOT TRACKED BY GIT");
  });

  test("no escape hatch was introduced for untracked build ids", () => {
    // code only: the P10 header comment legitimately *mentions* the flag it refuses to add
    expect(deployCode).not.toContain("--allow-untracked-buildid");
    expect(deployCode).not.toContain("allowUntrackedBuildId");
  });

  test("blocked still treats FAIL and ERROR as blocking (fail-closed survives the refactor)", () => {
    expect(deploySrc).toContain("report.preflight.some((c) => c.status === 'FAIL' || c.status === 'ERROR')");
  });
});
