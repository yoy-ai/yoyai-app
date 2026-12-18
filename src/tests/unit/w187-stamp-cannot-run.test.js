/**
 * W187 / C9l â€” the FOURTH gate must not launder "cannot look" into "drifted".
 *
 * THE BUGS (measured with real runs, evidence/W187/BEFORE-run.log):
 *   1) stamp-assets.js readOr() catches EVERY error and returns the fallback,
 *      so `buildid.txt` with mode 000 (content CORRECT: f266de117b) read back as
 *      null and `--check` printed
 *          {"ok":false,"drift":[{"field":"buildid.txt","actual":null}]}  EXIT=1
 *      i.e. a false fact claim: "your tree drifted". chmod back -> EXIT=0 (E7),
 *      proving the file was never wrong.
 *   2) Only die() exits 2. A throw anywhere else keeps Node's default EXIT=1 â€”
 *      the SAME code as genuine drift. `chat.js` mode 000 produced a raw EACCES
 *      stack and EXIT=1 (E5).
 *   3) deploy.js P9 read only `st.status === 0 ? PASS : FAIL`, folding a crash
 *      into FAIL â€” asserting the artifact drifted when the stamper never ran.
 *
 * THE CONTRACT (documented in stamp-assets.js since W170, honoured nowhere):
 *      0 = fresh/stamped Â· 1 = genuine DRIFT Â· 2 = cannot run
 *
 * TEETH: the last two tests drive the same fixtures through
 * evidence/W187/stamp-assets.js.BEFORE and require the OLD wrong answers, so a
 * well-meaning refactor that re-introduces the conflation cannot pass.
 */
/* vitest globals (describe/it/expect) â€” same style as w183/w185/w186 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const RIG = path.join(ROOT, "scripts", "chat-link-rig");
const STAMP = path.join(RIG, "stamp-assets.js");
const DEPLOY = path.join(RIG, "deploy.js");
const WEB = path.join(ROOT, "deploy", "chat-web");
// W212/P2: pre-fix fixtures are tracked in-repo; resolver is portable + fail-closed
// (CHATLINK_EVIDENCE_ROOT > src/tests/fixtures/chatlink > legacy workspace path).
const { resolveEvidenceFixture } = require("../fixtures/chatlink/evidence-fixture");
const BEFORE = resolveEvidenceFixture("W187", "stamp-assets.js.BEFORE");

function sandbox(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w187-" + tag + "-"));
  fs.cpSync(WEB, dir, { recursive: true });
  return dir;
}

function runCheck(dir, script) {
  const r = spawnSync(process.execPath, [script || STAMP, "--check", "--json", "--dir=" + dir], {
    timeout: 120000,
    encoding: "utf8",
  });
  let json = null;
  try {
    json = JSON.parse((r.stdout || "").trim());
  } catch (e) {
    json = null;
  }
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", json };
}

/** chmod 000 then verify the process really cannot read it (root can). */
function makeUnreadable(file) {
  fs.chmodSync(file, 0o000);
  let readable = true;
  try {
    fs.readFileSync(file);
  } catch (e) {
    readable = false;
  }
  return readable === false;
}

describe("W187 â€” stamp gate: three exit values, three verdicts", () => {
  it("1. clean tree stays IN_SYNC / exit 0 (no false red)", () => {
    const dir = sandbox("clean");
    const r = runCheck(dir);
    expect(r.status).toBe(0);
    expect(r.json.verdict).toBe("IN_SYNC");
    expect(r.json.ok).toBe(true);
  });

  it("2. genuine drift keeps exit 1 + verdict DRIFT + names the field", () => {
    const dir = sandbox("drift");
    fs.writeFileSync(path.join(dir, "buildid.txt"), "deadbeef00\n");
    const r = runCheck(dir);
    expect(r.status).toBe(1);
    expect(r.json.verdict).toBe("DRIFT");
    expect(r.json.drift.map((d) => d.field)).toContain("buildid.txt");
    expect(r.json.drift[0].actual).toBe("deadbeef00");
  });

  it("3. unreadable-but-correct buildid.txt is ERROR/2, never a drift claim (was: false DRIFT)", () => {
    const dir = sandbox("eacces-bid");
    const f = path.join(dir, "buildid.txt");
    const truth = fs.readFileSync(f, "utf8").trim();
    if (!makeUnreadable(f)) return; // root: cannot construct the fixture
    const r = runCheck(dir);
    fs.chmodSync(f, 0o644);
    expect(r.status).toBe(2);
    expect(r.json.verdict).toBe("ERROR");
    expect(r.json.error).toMatch(/cannot read/);
    expect(r.json.drift).toBeUndefined();
    // the file's content was never in question:
    expect(fs.readFileSync(f, "utf8").trim()).toBe(truth);
  });

  it("4. a throw inside buildId() is ERROR/2 with no raw stack leaking as drift (was: EXIT=1)", () => {
    const dir = sandbox("eacces-chat");
    const f = path.join(dir, "chat.js");
    if (!makeUnreadable(f)) return;
    const r = runCheck(dir);
    fs.chmodSync(f, 0o644);
    expect(r.status).toBe(2);
    expect(r.json.verdict).toBe("ERROR");
    expect(r.json.mode).toBe("check");
    expect(r.stdout).not.toMatch(/at Object\.openSync/);
  });

  it("5. human-readable path says CANNOT RUN â€¦ NOT drift (no bare stack)", () => {
    const dir = sandbox("human");
    const f = path.join(dir, "chat.js");
    if (!makeUnreadable(f)) return;
    const r = spawnSync(process.execPath, [STAMP, "--check", "--dir=" + dir], { timeout: 120000, encoding: "utf8" });
    fs.chmodSync(f, 0o644);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/CANNOT RUN/);
    expect(r.stderr).toMatch(/NOT drift/);
  });

  it("6. stamp mode on a fresh tree is idempotent: FRESH / exit 0", () => {
    const dir = sandbox("stamp");
    const r = spawnSync(process.execPath, [STAMP, "--json", "--dir=" + dir], { timeout: 120000, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout.trim()).verdict).toBe("FRESH");
  });

  it("7. deploy.js P9 reads the third value and cannot fail open", () => {
    const src = [fs.readFileSync(DEPLOY, "utf8"), fs.readFileSync(path.join(RIG, "deploy-preflight.js"), "utf8")].join(
      "\n",
    ); // u255/R157: preflight() lifted to part file
    // P5: three-way mapping, not `=== 0 ? PASS : FAIL`
    expect(src).toContain("stExit === 0 ? 'PASS' : stExit === 1 ? 'FAIL' : 'ERROR'");
    expect(src).not.toContain("mark('P9', 'asset stamp', st.status === 0 ? 'PASS' : 'FAIL'");
    // a crash must not borrow the drift claim
    expect(src).toMatch(/says NOTHING about whether the artifact drifted/);
    // P6: ERROR blocks the upload, otherwise the honest status would be fail-OPEN
    expect(src).toContain("c.status === 'FAIL' || c.status === 'ERROR'");
  });

  // â”€â”€ TEETH â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const haveBefore = fs.existsSync(BEFORE);
  it("8. TEETH: the pre-fix stamper really did report a false drift on EACCES", () => {
    if (!haveBefore) return; // evidence pruned: nothing to bite
    const dir = sandbox("teeth-bid");
    const f = path.join(dir, "buildid.txt");
    if (!makeUnreadable(f)) return;
    const r = runCheck(dir, BEFORE);
    fs.chmodSync(f, 0o644);
    expect(r.status).toBe(1); // â† the lie: exit 1 == DRIFT
    expect(r.json.ok).toBe(false);
    expect(r.json.drift[0].field).toBe("buildid.txt");
    expect(r.json.drift[0].actual).toBe(null); // "it disagrees" (it merely could not be read)
  });

  it("9. TEETH: the pre-fix stamper collapsed a crash into exit 1 as well", () => {
    if (!haveBefore) return;
    const dir = sandbox("teeth-chat");
    const f = path.join(dir, "chat.js");
    if (!makeUnreadable(f)) return;
    const r = runCheck(dir, BEFORE);
    fs.chmodSync(f, 0o644);
    expect(r.status).toBe(1); // â† indistinguishable from drift
    expect(r.json).toBe(null); // not even a machine-readable payload
    expect(r.stderr).toMatch(/EACCES/);
  });
});
