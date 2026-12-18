/**
 * [W1109 2026-11-09 17:33 tick] PreferenceConsolidator silent-catch answers — pin test
 * Locks the 5 audit-cleared EMPTY sites (estimated 3, actual 5 — the 1721 ledger
 * re-count lesson: estimates undercount). TAGS is the single owner of the warn
 * vocabulary — behavioural arms and the static census both read it, so a re-worded
 * tag fails one place instead of drifting between two.
 * Globals style (no vitest import); warn format follows the module's own L88:
 *   console.warn("[PrefConsolidator] ...:", _ && _.message)
 * Zero control-flow change: every catch returns the same value as before.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
import { countMatches } from "../helpers/source-pin.js";

const TAG = "[PrefConsolidator]";
const TAGS = {
  dir: "state dir unavailable",
  corrupt: "corrupt user-preferences.json",
  quarantine: "quarantine rename failed",
  withdrawal: "persist after withdrawal failed",
  observe: "observe persist failed",
};

// `require` and the static read must not be able to point at two different files.
const MODULE_PATH = require.resolve("../../runtime/sdk/memory/PreferenceConsolidator");
const PreferenceConsolidator = require(MODULE_PATH);
const PREF = "我喜歡深色模式"; // fixture shared by the 3-strike and withdrawal arms

let warns;
let origWarn;
let tmpRoot;
let origWrite;
let origMkdir;
let failWrite;
let failMkdir;

/** The "did we warn with tag?" walk — was hand-copied at 5 sites. */
function expectWarnTag(tag) {
  expect(warns.some((w) => w.includes(`${TAG} ${tag}`))).toBe(true);
}

beforeEach(() => {
  warns = [];
  origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "prefcons-"));
  // fs mocking (NOT chmod): chmod 0o500 proved flaky on macOS /var/folders —
  // writeFileSync sometimes still succeeded AND cleanup hit ENOTEMPTY.
  failWrite = null;
  failMkdir = null;
  origWrite = fs.writeFileSync;
  origMkdir = fs.mkdirSync;
  fs.writeFileSync = (...a) => {
    if (failWrite) throw failWrite;
    return origWrite(...a);
  };
  fs.mkdirSync = (...a) => {
    if (failMkdir) throw failMkdir;
    return origMkdir(...a);
  };
});

afterEach(() => {
  fs.writeFileSync = origWrite;
  fs.mkdirSync = origMkdir;
  console.warn = origWarn;
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (e) {
    console.warn(`[prefconsolidator-pin] tmp cleanup failed (${tmpRoot}):`, e && e.message);
  }
});

describe("PreferenceConsolidator silent-catch answers (W1109)", () => {
  it("module exports the constructor (load smoke)", () => {
    expect(typeof PreferenceConsolidator).toBe("function");
    const pc = new PreferenceConsolidator(tmpRoot);
    expect(pc.path).toContain("user-preferences.json");
  });

  it("BEHAVIOR PIN: 3-strike confirm unchanged — 3rd observe returns the confirmed item, zero warns on happy path", () => {
    const pc = new PreferenceConsolidator(tmpRoot);
    expect(pc.observe(PREF)).toBe(null);
    expect(pc.observe(PREF)).toBe(null);
    const third = pc.observe(PREF);
    expect(third).toBeTruthy();
    expect(third.key).toBe("深色模式");
    expect(third.confidence).toBe(3);
    expect(warns.length).toBe(0); // happy path stays zero-noise
  });

  it("ANSWER 2+3: corrupt state → quarantine + reset now leaves a warn trail (was silent)", () => {
    const pc = new PreferenceConsolidator(tmpRoot);
    pc.observe(PREF);
    fs.writeFileSync(pc.path, "{{{ NOT JSON", "utf8");
    expect(pc.observe(PREF)).toBe(null); // must NOT throw
    const quarantined = fs.readdirSync(path.dirname(pc.path)).filter((f) => f.includes(".corrupt-"));
    expect(quarantined.length).toBe(1); // quarantined to .corrupt-<ts>
    expectWarnTag(TAGS.corrupt);
  });

  it("ANSWER 5: persist write fails → observe still fail-soft (null, no throw) but now warns", () => {
    const pc = new PreferenceConsolidator(tmpRoot);
    pc.observe(PREF);
    expect(warns.length).toBe(0);
    failWrite = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    expect(pc.observe("我鍾意快啲回覆")).toBe(null); // fail-soft contract unchanged
    expectWarnTag(TAGS.observe);
  });

  it("ANSWER 1: store-dir mkdir fails → warns (mkdir guard site), observe still fail-soft", () => {
    const pc = new PreferenceConsolidator(tmpRoot);
    failMkdir = Object.assign(new Error("EACCES: permission denied, mkdir"), { code: "EACCES" });
    expect(pc.observe("我鍾意快啲回覆")).toBe(null); // no throw — fail-soft
    expectWarnTag(TAGS.dir);
  });

  it("ANSWER 4: withdrawal with no new value — persist failure now warns (DEEP-173 family)", () => {
    const pc = new PreferenceConsolidator(tmpRoot);
    pc.observe(PREF); // confirm a preference so a withdrawal has something to hit
    pc.observe(PREF);
    pc.observe(PREF);
    expect(warns.length).toBe(0);
    // Withdrawal phrasing with NO new value → hits the L77 persist site.
    failWrite = Object.assign(new Error("EACCES: permission denied, withdrawal"), { code: "EACCES" });
    expect(pc.observe("我唔再喜歡深色模式")).toBe(null);
    expectWarnTag(TAGS.withdrawal);
  });

  it("STATIC PIN: zero empty-body catch(_) remain in the module; 5 distinct warn tags present", () => {
    const src = fs.readFileSync(MODULE_PATH, "utf8");
    // countMatches is the single owner: without /g String#match returns the capture
    // array, so a drifted call site silently counted 1 and the pin passed anyway.
    expect(countMatches(src, /catch \(_\) \{\}/)).toBe(0);
    for (const t of Object.values(TAGS)) expect(src).toContain(`${TAG} ${t}`);
  });
});
