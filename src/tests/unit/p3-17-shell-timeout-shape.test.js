/**
 * [P3-17 2026-10-27 fleet audit] 6h window — 15 of 94 failures were
 * "Command timed out after 120 seconds", and the commands were `npx vitest run`,
 * repo-wide `grep -rn`, a whole-disk `find`, and package installs. Those are
 * never 120s jobs; the model simply never passed a timeout.
 *
 * Pinned here:
 *  1. the shape picks 300/600 when the caller said nothing
 *  2. an explicit timeout always wins (no silent override of the model's choice)
 *  3. a probe stays at the default — promotion must not be the norm
 *  4. an AppleScript timeout gets the "this is a dialog, not a slow script"
 *     sentence instead of the useless "use timeout: 300" advice
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { suggestTimeoutSeconds, hangWarning } = require("../../runtime/shell-timeout.js");

describe("P3-17 timeout by command shape", () => {
  test("the four real fleet shapes get a longer default", () => {
    expect(suggestTimeoutSeconds("cd /private/tmp/ship-v2 && npx vitest run 2>&1 | tail -25")).toBe(300);
    expect(suggestTimeoutSeconds("npm install")).toBe(300);
    expect(suggestTimeoutSeconds("find / -name foo")).toBe(600);
    expect(suggestTimeoutSeconds("cd ~/YOY/source && grep -rn 'qtkuutqfmsvihqvgdnjz' --include='*.js' .")).toBe(300); // recursive grep: the 22:27Z record walked the whole repo and died at 120s
  });

  test("a probe keeps the 120s default (no promotion)", () => {
    expect(suggestTimeoutSeconds("ls -la /tmp")).toBeNull();
    expect(suggestTimeoutSeconds("git status --short")).toBeNull();
    expect(suggestTimeoutSeconds("cat package.json | head -20")).toBeNull();
    expect(suggestTimeoutSeconds("")).toBeNull();
  });

  test("whole-filesystem ops are 600, but /tmp is not special-cased into it", () => {
    expect(suggestTimeoutSeconds("du -sh /Users")).toBe(600);
    expect(suggestTimeoutSeconds("find /tmp -name x")).toBeNull();
  });

  test("explicit timeout always wins at the executor level", () => {
    // [corpse cleanup 2026-11-07] shell-run-helpers.js was a dead double-carve (C546 corpse;
    // the live C591 destination of that band is shell-timeout-diag-family.js). The engine
    // band alone owns the fallback shape — the dead copy is removed from this union.
    const src = fs.readFileSync(
      path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), // [AME C592] executor engine moved; regex guard follows
      "utf8",
    );
    // the suggestion must be the FALLBACK, never a replacement
    expect(src).toMatch(/_explicitTimeout\s*\?\?\s*suggestTimeoutSeconds\(command\)/);
  });
});

describe("P3-17 AppleScript hang is not a slow script", () => {
  test("osascript timeouts warn about a waiting dialog", () => {
    const w = hangWarning("osascript -e 'tell application \"Google Chrome\" to get URL of active tab of window 1'");
    expect(w).toMatch(/dialog waiting for a human/i);
    expect(w).toMatch(/Raising the timeout will/i);
  });

  test("a plain shell command gets no hang warning", () => {
    expect(hangWarning("npx vitest run")).toBe("");
    expect(hangWarning("")).toBe("");
  });

  test("the timeout message appends it (never replaces the base fix list)", () => {
    // [AME C591] _buildShellTimeoutMessage moved verbatim to shell-timeout-diag-family.js
    // [corpse cleanup 2026-11-07] the diag family alone owns both the hangWarning import and
    // the append logic; the dead shell-run-helpers.js copy is removed from this union.
    const src = fs.readFileSync(path.join(__dirname, "../../tool-handlers/shell-timeout-diag-family.js"), "utf8");
    // P3-32: the same require now also pulls timeoutEvidence — the guard is about
    // hangWarning still being imported (and still appended), not about the
    // destructuring being exactly one name.
    expect(src).toMatch(/const \{ hangWarning[^}]*\} = require\("\.\.\/runtime\/shell-timeout"\)/);
    expect(src).toMatch(/_hang \? base \+ " " \+ _hang : base/);
  });
});
