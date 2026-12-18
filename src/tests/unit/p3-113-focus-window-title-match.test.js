/**
 * [P3-113 2026-10-30 fleet audit] focus_window matched PROCESS NAMES while callers
 * (and the tool schema) speak WINDOW TITLES.
 *
 * Evidence — 5 fleet rows across 2 agents, every one of them `hint: null`:
 *   {title:"Supabase"}                                    Brian     2026-10-27T03:00Z
 *   {title:"URL Configuration"}                           Brian     2026-10-27T08:10Z
 *   {title:"Translate & Adapt"}                            GraceRoy  2026-10-28T11:44Z
 *   {title:"Pure Marble Australia · Translate & Adapt"}    GraceRoy  2026-10-29T06:28Z
 *   {title:"Pure Marble Australia · Translate & Adapt"}    GraceRoy  2026-10-30T06:56Z
 * Each produced the same dead end:
 *   Command failed: osascript -e tell application "System Events" to set
 *   frontmost of first process whose name contains "Supabase" to true
 *   40:97: execution error: System Events got an error: Can't get process 1
 *   whose name contains "Supabase". Invalid index. (-1719)
 *
 * A window title can never satisfy `process whose name contains …`, so the call
 * was unsatisfiable by construction and the agent had no way to learn that.
 *
 * Fail-first on the pre-fix commit: `_focusWindow("Supabase")` only ever emits
 * the `first process whose name contains "Supabase"` script (no snapshot read,
 * no AXRaise, no hint), `_getWindows()` labels process names as `title`, and
 * `src/tools/window-match.js` does not exist.
 *
 * Part A pins the pure resolver; Part B drives the real handler through a fake
 * osascript bridge (no Accessibility, no live apps required).
 */
const cp = require("child_process");

const wm = require("../../tools/window-match.js");

// A realistic macOS snapshot: browsers expose PAGE titles, not app names.
const CHROME_SUPABASE = "Supabase — Project dashboard · Google Chrome";
const CHROME_TRANSLATE = "Pure Marble Australia · Translate & Adapt - Google Chrome";
const CHROME_DJANGO = "URL Configuration | Django site admin - Google Chrome";
const SNAPSHOT_FULL = [
  "Telegram",
  "Messages\tChats",
  "Terminal\tcharles — zsh — 120×32",
  `Google Chrome\t${CHROME_SUPABASE}`,
  `Google Chrome\t${CHROME_TRANSLATE}`,
  `Google Chrome\t${CHROME_DJANGO}`,
  "Finder\tDownloads",
  "Electron\tYOY",
  "",
].join("\n");
// The Accessibility-denied signature: apps listed, zero window names.
const SNAPSHOT_APPS_ONLY = ["Telegram", "Terminal", "Google Chrome", "Finder", ""].join("\n");

describe.skipIf(process.platform === "win32")(
  "P3-113 A. resolver: a window title now resolves to a real target",
  () => {
    test("the five fleet titles resolve to a browser window instead of nothing", () => {
      const entries = wm.parseSnapshot(SNAPSHOT_FULL);
      const cases = [
        ["Supabase", "Google Chrome", CHROME_SUPABASE],
        ["URL Configuration", "Google Chrome", CHROME_DJANGO],
        ["Translate & Adapt", "Google Chrome", CHROME_TRANSLATE],
        ["Pure Marble Australia · Translate & Adapt", "Google Chrome", CHROME_TRANSLATE],
      ];
      for (const [query, app, title] of cases) {
        const t = wm.resolveFocusTarget(query, entries);
        expect({ query, mode: t.mode, app }).toEqual({ query, mode: "window", app: t.app });
        expect(t.title).toBe(title);
      }
    });

    test("an app name keeps the pre-P3-113 meaning (app mode, not window mode)", () => {
      const entries = wm.parseSnapshot(SNAPSHOT_FULL);
      expect(wm.resolveFocusTarget("Google Chrome", entries)).toMatchObject({
        mode: "app",
        app: "Google Chrome",
      });
      expect(wm.resolveFocusTarget("chrome", entries)).toMatchObject({
        mode: "app",
        app: "Google Chrome",
      });
      expect(wm.resolveFocusTarget("  TERMINAL ", entries)).toMatchObject({
        mode: "app",
        app: "Terminal",
      });
    });

    test("an app match outranks a window match at equal blast radius", () => {
      const entries = wm.parseSnapshot("Google Chrome\tGoogle Chrome Help\nGoogle Chrome\n");
      expect(wm.resolveFocusTarget("Google Chrome", entries)).toMatchObject({ mode: "app" });
    });

    test("the tighter window wins when several titles contain the query", () => {
      const entries = wm.parseSnapshot(
        ["Google Chrome\tOrders — Shopify admin", "Google Chrome\tOrders", ""].join("\n"),
      );
      expect(wm.resolveFocusTarget("Orders", entries)).toMatchObject({
        mode: "window",
        title: "Orders",
      });
    });

    test("an honest miss when nothing on screen matches", () => {
      const entries = wm.parseSnapshot(SNAPSHOT_FULL);
      expect(wm.resolveFocusTarget("Keynote", entries)).toMatchObject({ mode: "none", app: null });
      expect(wm.resolveFocusTarget("", entries)).toMatchObject({ mode: "none" });
      expect(wm.resolveFocusTarget("Chrome", [])).toMatchObject({ mode: "none" });
    });

    test("snapshot parsing: titles, app-only lines, CRLF, duplicates", () => {
      const entries = wm.parseSnapshot("Finder\tDownloads\r\nFinder\tDownloads\nFinder\n\n  \n");
      expect(entries).toEqual([
        { app: "Finder", title: "Downloads" },
        { app: "Finder", title: null },
      ]);
      expect(wm.parseSnapshot(undefined)).toEqual([]);
    });

    test("a title with a quote/backslash cannot escape the AppleScript literal", () => {
      const evil = 'X" & (do shell script "touch /tmp/pwned") & "';
      expect(wm.applescriptString(evil)).toBe('"X\\" & (do shell script \\"touch /tmp/pwned\\") & \\""');
      expect(wm.applescriptString("back\\slash")).toBe('"back\\\\slash"');
      const benign = wm.raiseWindowScript("Google Chrome", "Orders");
      const hostile = wm.raiseWindowScript("Google Chrome", evil);
      // the hostile title adds no unescaped quote: same script skeleton as a benign one
      expect(hostile.match(/(?<!\\)"/g).length).toBe(benign.match(/(?<!\\)"/g).length);
      expect(hostile).toContain('\\"touch /tmp/pwned\\"');
    });

    test("miss text is measured, actionable, and never empty", () => {
      const entries = wm.parseSnapshot(SNAPSHOT_FULL);

      const withTitles = wm.diagnoseMiss("Shopify Payouts", entries, { snapshotOk: true });
      expect(withTitles.error).toContain("Shopify Payouts");
      expect(withTitles.hint).toContain("On screen:");
      expect(withTitles.hint).toContain(CHROME_TRANSLATE); // quotes a real window
      expect(withTitles.hint).toMatch(/browser TAB/i); // the trap that caused the retries
      expect(withTitles.hint).toMatch(/do not retry with another guess/i);

      const noTitles = wm.diagnoseMiss("Supabase", wm.parseSnapshot(SNAPSHOT_APPS_ONLY), {
        snapshotOk: true,
      });
      expect(noTitles.hint).toMatch(/0 window titles/i);
      expect(noTitles.hint).toContain("Google Chrome"); // still lists what IS measurable
      expect(noTitles.hint).toMatch(/Accessibility/i);

      const noSnapshot = wm.diagnoseMiss("Supabase", [], {
        snapshotOk: false,
        snapshotError: "System Events got an error: (-1719)",
      });
      expect(noSnapshot.hint).toContain("-1719");
      expect(noSnapshot.hint).toMatch(/get_windows/);
    });

    test("generated AppleScript compiles on darwin", () => {
      if (process.platform !== "darwin") return;
      const { execFileSync } = require("child_process");
      const script = wm.raiseWindowScript("Google Chrome", 'He said "hi" & left');
      const out = `/tmp/p3-113-raise-${process.pid}.scpt`;
      execFileSync("osacompile", ["-e", script, "-o", out], { timeout: 20000 });
      expect(require("fs").existsSync(out)).toBe(true);
      require("fs").unlinkSync(out);
    });
  },
);

// P3-113 is a macOS path: the handler returns "focus_window not supported on linux" before any bridge call,
// so the fake-osascript wiring can only be exercised on darwin. Skipping on win32 AND linux
// (the old "skipIf win32" made every B assertion fail on the Linux CI runner).
describe.skipIf(process.platform !== "darwin")("P3-113 B. handler wiring through a fake osascript bridge", () => {
  const origExecFile = cp.execFile;
  let calls;
  const bridge = {};

  const ok = (stdout) => {
    const cb = bridge.lastCb;
    process.nextTick(() => cb(null, stdout, ""));
  };
  const fail = (stderr) => {
    const cb = bridge.lastCb;
    process.nextTick(() => cb(new Error("Command failed"), "", stderr));
  };

  beforeAll(() => {
    cp.execFile = (bin, args, opts, cb) => {
      const script = String(args?.[1] || "");
      calls.push({ bin, script });
      bridge.lastCb = cb;
      if (/repeat with p in/.test(script)) return bridge.onSnapshot();
      if (/AXRaise/.test(script)) return bridge.onRaise(script);
      if (/set frontmost of first process/.test(script)) return bridge.onFocus(script);
      return ok("");
    };
    // required AFTER the bridge is installed: desktop-tools destructures execFile.
    const { applyDesktopMixin } = require("../../tool-handlers/desktop-tools.js");
    class FakeExecutor {}
    applyDesktopMixin(FakeExecutor);
    bridge.executor = new FakeExecutor();
  });

  afterAll(() => {
    cp.execFile = origExecFile;
  });

  beforeEach(() => {
    calls = [];
    bridge.onSnapshot = () => ok(SNAPSHOT_FULL);
    bridge.onRaise = () => ok("");
    bridge.onFocus = () => ok("");
  });

  test("a window title raises that window instead of dying as -1719", async () => {
    const r = await bridge.executor._focusWindow("Translate & Adapt");
    expect(r.success).toBe(true);
    expect(r.message).toContain(CHROME_TRANSLATE);
    const scripts = calls.map((c) => c.script).join("\n");
    expect(scripts).toMatch(/perform action "AXRaise" of window/);
    expect(scripts).toContain(wm.applescriptString(CHROME_TRANSLATE));
    // the unsatisfiable pre-fix call must not be built from a window title
    expect(scripts).not.toMatch(/name contains "Translate & Adapt"/);
    // and it must be an argv call, never a shell string
    expect(calls.every((c) => c.bin === "osascript")).toBe(true);
  });

  test("an app name still goes through the process-name path", async () => {
    const r = await bridge.executor._focusWindow("Google Chrome");
    expect(r.success).toBe(true);
    const scripts = calls.map((c) => c.script).join("\n");
    expect(scripts).toContain('name contains "Google Chrome"');
    expect(scripts).not.toMatch(/AXRaise/);
  });

  test("a measured miss returns error AND a hint with the real window list", async () => {
    const r = await bridge.executor._focusWindow("Keynote Deck");
    expect(r.success).toBe(false);
    expect(r.error).toContain("Keynote Deck");
    expect(typeof r.hint).toBe("string");
    expect(r.hint.length).toBeGreaterThan(80);
    expect(r.hint).toContain(CHROME_SUPABASE);
    expect(calls.filter((c) => /first process whose name contains/.test(c.script))).toHaveLength(0);
  });

  test("AXRaise failure degrades to app focus and says so", async () => {
    bridge.onRaise = () =>
      fail('System Events got an error: Can’t get window "Gone" of process "Google Chrome". (-1728)');
    const r = await bridge.executor._focusWindow("Supabase");
    expect(r.success).toBe(true);
    expect(r.message).toMatch(/could not be raised/);
    expect(r.hint).toMatch(/get_windows/);
    const scripts = calls.map((c) => c.script);
    expect(scripts.some((s) => /name contains "Google Chrome"/.test(s))).toBe(true);
  });

  test("an unreadable snapshot keeps the old path but explains the blindness", async () => {
    bridge.onSnapshot = () => fail("System Events got an error: not authorized (-1743)");
    bridge.onFocus = () => fail('Can’t get process 1 whose name contains "Supabase". Invalid index. (-1719)');
    const r = await bridge.executor._focusWindow("Supabase");
    expect(r.success).toBe(false);
    expect(r.error).toContain("-1719"); // the exact fleet symptom, preserved
    expect(r.hint).toContain("-1743"); // plus why nothing could be measured
    expect(r.hint).toMatch(/get_windows/);
  });

  test("no Accessibility: a title miss names the real cause, not a guess", async () => {
    bridge.onSnapshot = () => ok(SNAPSHOT_APPS_ONLY);
    const r = await bridge.executor._focusWindow("Supabase");
    expect(r.success).toBe(false);
    expect(r.hint).toMatch(/0 window titles/);
    expect(r.hint).toContain("Google Chrome");
  });

  test("get_windows reports the measured pair, not process names dressed as titles", async () => {
    const r = await bridge.executor._getWindows();
    expect(r.success).toBe(true);
    expect(r.windowTitlesMeasured).toBe(true);
    expect(r.windows).toContainEqual({ app: "Google Chrome", title: CHROME_TRANSLATE });
    expect(r.windows).toContainEqual({ app: "Telegram", title: "Telegram" }); // app-only app
  });

  test("get_windows degrades to app names and admits titles are missing", async () => {
    bridge.onSnapshot = () => ok(SNAPSHOT_APPS_ONLY);
    const r = await bridge.executor._getWindows();
    expect(r.success).toBe(true);
    expect(r.windowTitlesMeasured).toBe(false);
    expect(r.note).toMatch(/Accessibility/i);
    expect(r.windows).toContainEqual({ app: "Finder", title: "Finder" });
  });

  test("a hostile title stays inert data in the raise script", async () => {
    const evil = 'Orders" & (do shell script "touch /tmp/p3-113-pwned") & "';
    bridge.onSnapshot = () => ok(`Google Chrome\t${evil}\n`);
    const r = await bridge.executor._focusWindow(evil);
    expect(r.success).toBe(true);
    const raise = calls.map((c) => c.script).find((s) => /AXRaise/.test(s));
    expect(raise).toContain('\\"touch /tmp/p3-113-pwned\\"');
    expect(raise.match(/(?<!\\)"/g).length).toBe(
      wm.raiseWindowScript("Google Chrome", "Orders").match(/(?<!\\)"/g).length,
    );
    expect(require("fs").existsSync("/tmp/p3-113-pwned")).toBe(false);
  });

  test("osascript is always invoked as argv, never via a shell", () => {
    const src = require("fs").readFileSync(
      require("path").join(__dirname, "../../tool-handlers/desktop-tools.js"),
      "utf8",
    );
    expect(src).not.toMatch(/exec\(\s*`osascript/);
    expect(src).toMatch(/const \{ exec, execFile \} = require\("child_process"\)/);
    expect(src).toMatch(/execFile\(\s*\n?\s*"osascript",\s*\n?\s*\["-e",/);
  });
});
