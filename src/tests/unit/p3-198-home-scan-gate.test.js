// [guard-drift re-anchor 2026-12-23 — fix/rootcause-exec-env-1223] src/tool-handlers/shell-exec-engine-family.js touched (exec-env failure classes blocked); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * P3-198 — home-wide `find` / `grep -r` is refused BEFORE a shell is spawned.
 *
 * Fleet evidence: 18 failure-log rows over 4 days (2026-10-29..11-02, four
 * agents) whose search root was the home dir, `/` or ~/Library, all carrying
 * `-not -path` with a node_modules glob in the belief that it prunes. It does not:
 * `-path` filters results after the descent, so those calls walked the whole
 * machine — 600,334 ms / 1,046,369 ms / 600,045 ms on DavidParker alone, and a
 * 600 s stall is the no-progress watchdog window, so the run died rather than
 * just being slow. The same query through Spotlight measured 0.93 s on this
 * host.
 *
 * Contract (see homescan-gate.js header for the full reasoning):
 *  1. THE GATE IS WIRED — shell-run-command runs it right after pyPreflight;
 *  2. a home / `/` / ~/Library root at depth > 2 is refused;
 *  3. a scoped project path, a `-maxdepth 1|2` listing, a non-recursive grep
 *     and a command that already uses mdfind all pass untouched;
 *  4. the refusal says NOTHING RAN, names the `-path` vs `-prune` trap, and
 *     hands back a copy-paste mdfind line built from the command's own pattern.
 */
const fs = require("fs");
const path = require("path");
const {
  homeScanGate,
  _tokens,
  _isHomeRoot,
  _maxDepth,
  _plainPattern,
} = require("../../runtime/loop-engine/shell-preflight/homescan-gate");

const HOME = "/Users/andyliteco.com.au";
const run = (cmd) => homeScanGate(cmd, { platform: "darwin", home: HOME });

describe("P3-198 M6 gate is wired into the shell engine", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), "utf8"); // [AME C592] homescan gate call moved verbatim

  it("requires the gate and resolves its refusal", () => {
    expect(src).toContain("homescan-gate");
    expect(src).toContain("homeScanGate(command)");
    expect(src).toContain("return resolve(_hsBlock)");
  });

  it("runs the gate AFTER the pyPreflight gate (order is load-bearing)", () => {
    expect(src.indexOf("pyPreflight(command)")).toBeLessThan(src.indexOf("homeScanGate(command)"));
  });
});

describe("P3-198 refuses machine-sized roots", () => {
  it("refuses the exact DavidParker 600 s shape (home root, -maxdepth 4, -not -path)", () => {
    const r = run(
      'find /Users/andyliteco.com.au -maxdepth 4 -name "PLAN.md" -not -path "*/node_modules/*" 2>/dev/null | head -10',
    );
    expect(r).not.toBeNull();
    expect(r.success).toBe(false);
    expect(r.error).toContain("M6 gate");
    expect(r.error).toContain("NOTHING RAN");
  });

  it("refuses an unbounded home-rooted find (no -maxdepth at all)", () => {
    expect(run('find /Users/andyliteco.com.au -name "lesson_1793465*" | head')).not.toBeNull();
  });

  it("refuses a tilde root and a multi-root line where one root is ~", () => {
    expect(run('find ~ -name "*.env" | head -5')).not.toBeNull();
    expect(run('find ~/YOY ~ -maxdepth 5 -name "*mvwmqblg*" | head -5')).not.toBeNull();
    expect(run("find ${HOME} -name y")).not.toBeNull();
  });

  it("refuses an unbounded walk from /", () => {
    expect(run("find / -maxdepth 6 -name x")).not.toBeNull();
  });

  it("refuses recursive grep rooted at home or ~/Library", () => {
    expect(run('grep -rli "telegram" ~ --include="*.json" | head -5')).not.toBeNull();
    expect(run('grep -rl "m-x" "$HOME/Library/Application Support" ~/YOY 2>/dev/null | head')).not.toBeNull();
    expect(run('find ~/Library -name "*.plist" | head')).not.toBeNull();
  });

  it("refuses `cd ~ && find . …` (the . root resolves to home)", () => {
    expect(run('cd ~ && find . -name "*.env" | head -5')).not.toBeNull();
  });
});

describe("P3-198 leaves legitimate work alone", () => {
  it("allows a scoped project walk", () => {
    expect(run('find ~/YOY/source -maxdepth 3 -name "*.test.js" | head')).toBeNull();
    expect(run('find /Users/andyliteco.com.au/YOY/Benchmark -maxdepth 4 -name "*.js"')).toBeNull();
    expect(run('rg -n "foo" ~/YOY/source/src | head')).toBeNull();
  });

  it("allows a shallow listing of home", () => {
    expect(run('find ~ -maxdepth 2 -name ".git"')).toBeNull();
    expect(run('find ~/Library/Logs -maxdepth 2 -name "*.log"')).toBeNull();
  });

  it("allows grep that is not recursive, or not rooted at a monster tree", () => {
    expect(run('grep -n "init = function" src/chatroom/yoy-link.js')).toBeNull();
    expect(run('grep -rn "scheduled" src/tools/ | head -5')).toBeNull();
    expect(run('grep -rn "x" ~/YOY/Brian --include=*.md | head')).toBeNull();
  });

  it("allows a relative find in the project cwd", () => {
    expect(run('find . -maxdepth 6 -name chat-web -not -path "*/node_modules/*"')).toBeNull();
  });

  it("never touches a command that already uses mdfind", () => {
    expect(run("mdfind -name PLAN.md | head -3")).toBeNull();
  });

  it("never touches another user's home or win32 (PowerShell find is not BSD find)", () => {
    expect(run("find /Users/someoneelse -maxdepth 4 -name y")).toBeNull();
    expect(homeScanGate('find ~ -name "*.ps1"', { platform: "win32", home: HOME })).toBeNull();
  });
});

describe("P3-198 refusal teaches the real fix", () => {
  const r = run('find /Users/andyliteco.com.au -maxdepth 4 -name "PLAN.md" -not -path "*/node_modules/*" | head -10');

  it("names the -path vs -prune trap — the actual root cause", () => {
    expect(r.error).toContain("-prune");
    expect(r.error).toMatch(/-path.*filters|filters.*-path/s);
  });

  it("hands back the mdfind line built from the command's own -name pattern", () => {
    expect(r.error).toContain('mdfind -name "PLAN.md"');
  });

  it("offers the backgrounding escape hatch instead of a dead end", () => {
    expect(r.error).toContain("nohup");
    expect(r.error).toContain("/tmp/scan.log");
  });

  it("says re-shaping the line will be refused again (no white-turn loop)", () => {
    expect(r.error).toContain("will be refused again");
  });

  it("gives content-search advice for grep, and falls back to kMDItemFSName for a real glob", () => {
    const g = run('grep -rl "telegram" ~ --include="*.json" | head');
    expect(g.error).toContain("mdfind -onlyin");
    // `*mvw*blg?` keeps an inner metachar after the outer stars are stripped →
    // Spotlight would mis-answer it, so only the generic recipe is offered.
    const glob = run('find ~ -name "*mvw*blg?"');
    expect(glob.error).toContain("kMDItemFSName");
  });
});

describe("P3-198 helpers", () => {
  it("_tokens is quote-aware and strips the quotes", () => {
    expect(_tokens(`find "/tmp/a b" -name 'x y'`)).toEqual(["find", "/tmp/a b", "-name", "x y"]);
  });

  it("_isHomeRoot accepts every spelling the fleet writes and nothing else", () => {
    for (const p of ["~", "~/", "$HOME", "${HOME}", HOME, HOME + "/", "/"]) {
      expect(_isHomeRoot(p, HOME)).toBe(true);
    }
    for (const p of ["~/YOY", "/tmp", "/Users/someoneelse", "", "./"]) {
      expect(_isHomeRoot(p, HOME)).toBe(false);
    }
  });

  it("_maxDepth reads both spellings and defaults to unbounded", () => {
    expect(_maxDepth(["find", "~", "-maxdepth", "2"])).toBe(2);
    expect(_maxDepth(["find", "~", "-maxdepth=2"])).toBe(2);
    expect(_maxDepth(["find", "~"])).toBe(Infinity);
  });

  it("_plainPattern only offers a copy-paste name for a literal", () => {
    expect(_plainPattern('"PLAN.md"')).toBe("PLAN.md");
    expect(_plainPattern("*chatlink*")).toBe("chatlink");
    expect(_plainPattern("*mvw*blg?")).toBe("");
    expect(_plainPattern("a|b")).toBe("");
  });
});
