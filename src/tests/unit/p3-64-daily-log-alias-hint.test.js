/**
 * [P3-64 2026-10-29 fleet audit] "today daily log" is a virtual name, not a path.
 *
 * 3 agents / 3 days / 8 real rows (Brian 2026-10-28 23:04:53Z and 23:05:59Z,
 * HugoDay 21:38:38Z + 2026-10-27 22:37Z, GraceRoy 2026-10-26 22:07Z). Byte-
 * identical phrasing every time:
 *
 *   read_file ENOENT: no such file or directory, open 'today daily log'
 *   [No such file. /Users/andyliteco.com.au/YOY/deploy-main contains: LICENSE,
 *    README.md, THIRD-PARTY-NOTICES.txt, ame-c295-knife.cjs, … 40 names]
 *
 * The file the agent wanted always existed — the fleet layout is
 * `~/YOY/<Agent>/profile/memories/daily/YYYY-MM-DD.md` (verified on this box and
 * on both minis for Brian / GraceRoy / HugoDay). Listing the cwd never contains
 * it, so the only move left was to re-ask with the date spelled out, which
 * failed the same way.
 *
 * These tests pin: the alias resolves to the real daily directory, the answer is
 * computed from what is actually on disk (today's file vs the newest one), a
 * non-alias miss keeps the old advice untouched, and no daily directory means no
 * claim at all.
 *
 * [W287 2026-10-29] Hermeticity: _agentDailyDirs() deliberately gives the
 * instance env (YOY_DATA_DIR / YOY_DATA_ROOT) FIRST priority — that is the
 * documented "own data root wins" contract. But every machine that actually
 * runs YOY exports YOY_DATA_ROOT in the shell env, so on any agent box the
 * host's real daily dir hijacked every fixture-based test (all 7 red while the
 * module was correct). Tests must clear the env and restore it after.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { suggestForMissingPath } = require("../../runtime/path-suggest.js");

let home;
let cwdBefore;
let envDirBefore;
let envRootBefore;

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

function makeAgent(agent, dated = []) {
  const dir = path.join(home, agent, "profile", "memories", "daily");
  fs.mkdirSync(dir, { recursive: true });
  for (const d of dated) fs.writeFileSync(path.join(dir, d + ".md"), "# " + d + "\n");
  // /var → /private/var on macOS: process.cwd() is already resolved, so the
  // module reports the real path and the test must compare against it.
  return fs.realpathSync(dir);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p364-"));
  cwdBefore = process.cwd();
  // A YOY-running host always exports its own data root — snapshot and clear
  // it so the fixtures below are the ONLY candidates the module can find.
  // (The one test that exercises the env contract sets it explicitly.)
  envDirBefore = process.env.YOY_DATA_DIR;
  envRootBefore = process.env.YOY_DATA_ROOT;
  delete process.env.YOY_DATA_DIR;
  delete process.env.YOY_DATA_ROOT;
  // The agent's cwd is a sibling of its home (source/, deploy-main/), never the
  // agent home itself — that is what made the cwd listing useless.
  fs.mkdirSync(path.join(home, "source"), { recursive: true });
  process.chdir(path.join(home, "source"));
});
afterEach(() => {
  try {
    process.chdir(cwdBefore);
  } catch (_) {
    /* best effort */
  }
  if (envDirBefore === undefined) delete process.env.YOY_DATA_DIR;
  else process.env.YOY_DATA_DIR = envDirBefore;
  if (envRootBefore === undefined) delete process.env.YOY_DATA_ROOT;
  else process.env.YOY_DATA_ROOT = envRootBefore;
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
});

describe("P3-64 daily-log alias resolves to the real directory", () => {
  test("'today daily log' names the daily dir and the newest existing log", () => {
    const dir = makeAgent("Brian", ["2026-10-27", "2026-10-28"]);
    const msg = suggestForMissingPath("today daily log");
    expect(msg).toContain(dir);
    expect(msg).toContain("one file per day");
    // Today's file does not exist in this fixture, so it must say so and point
    // at what does exist instead of inventing a path.
    expect(msg).toContain(path.join(dir, today() + ".md"));
    expect(msg).toContain(path.join(dir, "2026-10-28.md"));
    expect(msg).toMatch(/not written yet/);
  });

  test("the date-spelled variant ('2026-10-28 daily log') names that day's file", () => {
    const dir = makeAgent("HugoDay", ["2026-10-27", "2026-10-28"]);
    const msg = suggestForMissingPath("2026-10-28 daily log");
    expect(msg).toContain(dir);
    expect(msg).toContain(`The log for 2026-10-28 is ${path.join(dir, "2026-10-28.md")}`);
  });

  test("a date with no log does not pretend it exists", () => {
    const dir = makeAgent("HugoDay", ["2026-10-27"]);
    const msg = suggestForMissingPath("2026-10-25 daily log");
    expect(msg).not.toMatch(/The log for 2026-10-25 is/);
    expect(msg).toContain(path.join(dir, "2026-10-27.md"));
  });

  test("when today's log exists the answer is that exact file", () => {
    const dir = makeAgent("GraceRoy", ["2026-10-28", today()]);
    const msg = suggestForMissingPath("todays daily log");
    // /var → /private/var on macOS, so compare the tail, not the whole prefix.
    expect(msg).toContain(`Today (${today()}) is `);
    expect(msg).toContain(
      path
        .join(dir, today() + ".md")
        .replace(/^\/var\//, "/private/var/")
        .slice(-40),
    );
    expect(msg).not.toMatch(/not written yet/);
  });

  test("the cwd listing that never helped is replaced, not appended", () => {
    makeAgent("Brian", ["2026-10-28"]);
    fs.writeFileSync(path.join(home, "source", "LICENSE"), "x");
    fs.writeFileSync(path.join(home, "source", "README.md"), "x");
    const msg = suggestForMissingPath("today daily log");
    expect(msg).not.toContain("contains:");
    expect(msg).not.toContain("README.md");
  });

  test("an empty daily dir still tells the truth: nothing dated yet", () => {
    const dir = makeAgent("Brian", []);
    const msg = suggestForMissingPath("daily log");
    expect(msg).toContain(dir);
    expect(msg).toMatch(/holds no dated log yet/);
  });

  test("two agent profiles on one box are both counted and the live one is used", () => {
    const stale = makeAgent("AA-Benchmark", ["2026-07-15"]);
    const live = makeAgent("GraceRoy", ["2026-10-28"]);
    const msg = suggestForMissingPath("today daily log");
    expect(msg).toMatch(/2 agent profiles/);
    expect(msg).toContain(live);
    expect(msg).not.toContain(stale);
  });

  test("the instance's own data root wins over the scan (8 profiles on this MacBook)", () => {
    const stale = makeAgent("AA-Benchmark", [today()]);
    const mine = makeAgent("Brian", ["2026-10-28"]);
    const envBefore = process.env.YOY_DATA_ROOT;
    process.env.YOY_DATA_ROOT = path.join(home, "Brian");
    try {
      const msg = suggestForMissingPath("today daily log");
      // env root is used verbatim (it may differ from the realpath by a /var
      // symlink), so assert on the path tail, not the whole prefix.
      expect(msg).toContain(path.join("Brian", "profile", "memories", "daily"));
      expect(msg).toContain(path.join(mine, "2026-10-28.md").slice(-30));
      expect(msg).not.toContain(stale);
      expect(msg).not.toMatch(/agent profiles on this box/);
    } finally {
      if (envBefore === undefined) delete process.env.YOY_DATA_ROOT;
      else process.env.YOY_DATA_ROOT = envBefore;
    }
  });
});

describe("P3-64 does not steal unrelated misses", () => {
  test("a real filename miss keeps the P3-15 did-you-mean advice", () => {
    makeAgent("Brian", ["2026-10-28"]);
    fs.writeFileSync(path.join(home, "source", "dailyreport-v2.docx"), "x");
    const msg = suggestForMissingPath("dailyreport.docx");
    expect(msg).not.toMatch(/profile\/memories\/daily/);
    expect(msg).toMatch(/No such file/);
  });

  test("'daily log' with no agent profile anywhere makes no claim", () => {
    const msg = suggestForMissingPath(path.join(home, "nowhere", "today daily log"));
    expect(msg).not.toMatch(/profile\/memories\/daily/);
  });

  test("a miss that exists on disk is still silent", () => {
    const dir = makeAgent("Brian", ["2026-10-28"]);
    expect(suggestForMissingPath(path.join(dir, "2026-10-28.md"))).toBe("");
  });
});

describe("P3-64 is wired into the tool that produced the fleet rows", () => {
  test("read_file's ENOENT path goes through suggestForMissingPath", () => {
    const SRC = fs.readFileSync(path.join(__dirname, "../../tool-handlers/file-ops-read.js"), "utf8"); // [C496] band moved to file-ops-read.js;
    expect(SRC).toMatch(/suggestForMissingPath\(normalizedPath\)/);
  });
});
