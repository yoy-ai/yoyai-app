/**
 * [P3-93 2026-10-30 fleet audit] Serving the daily log instead of describing it.
 *
 * P3-64 taught the *error message* where daily memory lives. It did not stop the
 * call: 14h audit (2026-10-30) still shows the byte-identical miss, now with the
 * P3-64 advice already attached —
 *
 *   Brian    2026-10-29T08:39:33Z / 10:16:34Z   read_file {"path":"today daily log"}
 *   HugoDay  2026-10-29T12:21:03Z / 13:54:46Z / 15:34:50Z
 *   ENOENT … open 'today daily log' [`today daily log` is not a file — daily
 *   memory logs are one file per day at …/profile/memories/daily/YYYY-MM-DD.md.
 *   Today (2026-10-29) is … — read that.]
 *
 * The hint names the exact file and the agent still had to spend another
 * round-trip re-asking as a path. The runtime already knows the answer, so the
 * right fix is to *resolve* the virtual name, not to describe it again.
 *
 * Contract pinned here:
 *   - "today daily log" returns TODAY's real log, with a note naming the path
 *   - a spelled-out date ("2026-10-28 daily log") wins over "today"
 *   - today not written yet → newest log, and the note says so out loud
 *   - a spelled-out date that does not exist → still a miss (never silently
 *     substitute another day's content)
 *   - a REAL file with that name always wins (no aliasing over disk truth)
 *   - non-alias misses keep the old ENOENT + suggestion behaviour exactly
 *   - line-range reads work through the alias
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ToolExecutor } = require("../../tool-executor");

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

let home; // fake agent home == dataDir
let daily;
let cwdBefore;
let envDirBefore;
let envRootBefore;

function writeLog(date, body) {
  fs.writeFileSync(path.join(daily, date + ".md"), body);
}

async function read(p, extra = {}, openSandbox = false) {
  const ex = new ToolExecutor({ dataDir: home });
  // The alias path is inside dataDir, so the first tests exercise the REAL
  // sandbox check. The cases that deliberately read outside it (a real file in
  // the cwd, an unresolvable miss) only care about alias behaviour, so the
  // security gate is opened instead of depending on host settings.
  if (openSandbox) ex._checkFileSandbox = () => true;
  return ex._caseDesktopCoreFamily("read_file", { path: p, ...extra });
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p393-"));
  daily = path.join(home, "profile", "memories", "daily");
  fs.mkdirSync(daily, { recursive: true });
  cwdBefore = process.cwd();
  envDirBefore = process.env.YOY_DATA_DIR;
  envRootBefore = process.env.YOY_DATA_ROOT;
  delete process.env.YOY_DATA_DIR;
  delete process.env.YOY_DATA_ROOT;
});

afterEach(() => {
  process.chdir(cwdBefore);
  if (envDirBefore === undefined) delete process.env.YOY_DATA_DIR;
  else process.env.YOY_DATA_DIR = envDirBefore;
  if (envRootBefore === undefined) delete process.env.YOY_DATA_ROOT;
  else process.env.YOY_DATA_ROOT = envRootBefore;
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch (_) {
    /* best-effort cleanup */
  }
});

describe("P3-93 — read_file resolves the 'daily log' virtual name", () => {
  test("relative 'today daily log' → today's real log, note names the path", async () => {
    writeLog(today(), "# TODAY BODY\n- shipped P3-93\n");
    const r = await read("today daily log");
    expect(r.success).toBe(true);
    expect(r.content).toContain("TODAY BODY");
    const abs = path.join(daily, today() + ".md");
    expect(r.content).toContain(abs);
    expect(r.content).toMatch(/virtual name|not a path|resolved/i);
    expect(r.aliasResolved).toEqual({ requested: "today daily log", resolved: abs });
  });

  test("absolute-shaped miss ('/nope/today daily log') resolves through dataDir", async () => {
    writeLog(today(), "# ABS BODY\n");
    const r = await read(path.join(home, "nowhere", "today daily log"));
    expect(r.success).toBe(true);
    expect(r.content).toContain("ABS BODY");
    expect(r.aliasResolved.resolved).toBe(path.join(daily, today() + ".md"));
  });

  test("a spelled-out date wins over 'today'", async () => {
    const d = daysAgo(2);
    writeLog(today(), "# TODAY\n");
    writeLog(d, "# TWO DAYS AGO\n");
    const r = await read(`${d} daily log`);
    expect(r.success).toBe(true);
    expect(r.content).toContain("TWO DAYS AGO");
    expect(r.content).not.toContain("# TODAY");
    expect(r.aliasResolved.resolved).toBe(path.join(daily, d + ".md"));
  });

  test("today not written yet → newest log, and the note says today is missing", async () => {
    const d = daysAgo(1);
    writeLog(d, "# YESTERDAY\n");
    const r = await read("today daily log");
    expect(r.success).toBe(true);
    expect(r.content).toContain("YESTERDAY");
    expect(r.aliasResolved.resolved).toBe(path.join(daily, d + ".md"));
    // Loud: the agent must not record yesterday's content as today's.
    expect(r.content).toContain(today());
    expect(r.content).toMatch(/not written yet|does not exist yet/i);
  });

  test("spelled-out date that does not exist → still a miss, never another day's content", async () => {
    const d = daysAgo(5);
    writeLog(today(), "# TODAY SECRET\n");
    const r = await read(`${d} daily log`, {}, true);
    expect(r.success).toBe(false);
    expect(r.content || "").not.toContain("TODAY SECRET");
    // The miss must stay actionable: the real directory and the days that exist.
    expect(r.error).toContain(daily);
    expect(r.error).toContain(today() + ".md");
    expect(r.error).toContain(`${d}.md`);
    expect(r.aliasResolved).toBeUndefined();
  });

  test("a REAL file called 'today daily log' always wins (no aliasing over disk truth)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p393-cwd-"));
    const realName = "today daily log";
    fs.writeFileSync(path.join(dir, realName), "REAL FILE CONTENT");
    writeLog(today(), "# DAILY LOG\n");
    process.chdir(dir);
    try {
      const r = await read(realName, {}, true);
      expect(r.success).toBe(true);
      expect(r.content).toBe("REAL FILE CONTENT");
      expect(r.aliasResolved).toBeUndefined();
    } finally {
      process.chdir(cwdBefore);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("non-alias missing file keeps the old ENOENT behaviour (no resolution)", async () => {
    writeLog(today(), "# DAILY\n");
    const r = await read(path.join(home, "not-a-daily-name.txt"));
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/no such file/i);
    expect(r.aliasResolved).toBeUndefined();
  });

  test("dataDir with no daily dir → plain miss, never a sibling profile's log", async () => {
    fs.rmSync(daily, { recursive: true, force: true });
    // The minis run several agent profiles side by side under one parent. Once
    // the instance names its own dataDir, that root is the only place the alias
    // may look — otherwise the answer silently becomes someone else's memory.
    const sibling = path.join(path.dirname(home), "sibling-agent-p393");
    fs.mkdirSync(path.join(sibling, "profile", "memories", "daily"), { recursive: true });
    fs.writeFileSync(path.join(sibling, "profile", "memories", "daily", today() + ".md"), "# SIBLING SECRET\n");
    try {
      const r = await read("today daily log", {}, true);
      expect(r.success).toBe(false);
      expect(r.content || "").not.toContain("SIBLING SECRET");
      expect(r.error).toMatch(/no such file/i);
      expect(r.aliasResolved).toBeUndefined();
    } finally {
      fs.rmSync(sibling, { recursive: true, force: true });
    }
  });

  test("line-range read works through the alias", async () => {
    writeLog(today(), "L1\nL2\nL3\nL4\n");
    const r = await read("today daily log", { startLine: 2, endLine: 3 });
    expect(r.success).toBe(true);
    expect(r.content).toContain("L2");
    expect(r.content).toContain("L3");
    expect(r.content).not.toContain("L4");
    expect(r.aliasResolved.resolved).toBe(path.join(daily, today() + ".md"));
  });
});
