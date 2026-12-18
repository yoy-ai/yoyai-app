/**
 * p3-178-timeout-window-not-offered.test.js — [P3-178 2026-11-02 fleet replay]
 *
 * The timeout FIX block has a clause (a) that is pure advice: "re-call with
 * timeout: 300 (max 600)". Two shapes reached it while the message said the
 * opposite two sentences above, and the model follows the lettered item.
 *
 * Replayed with CURRENT code over the same 6-agent sample used by P3-129/142
 * (6 × 200 failure rows, 2026-10-27..2026-11-01, 73 `Command timed out after`
 * rows): 18 rows still carried that (a).
 *
 *   • 13 had ZERO bytes captured, where the paragraph above reads "so it HUNG
 *     rather than ran slowly … Raising the timeout alone reproduces the same
 *     hang." (David 3× self-test/electron/launch, Chrome headless 4×, a
 *     `sleep 60; tail` progress poll, `open -a "Google Chrome"`, an ssh+heredoc
 *     strike, a 320s lock-age loop.)
 *   • 5 had PARTIAL output and had already burned 300/320/560/600s: telling them
 *     "timeout: 300" is a downgrade at 560/600 and the same wait at 300.
 *
 * The rule: a timeout message must never sell a window the call has already
 * used, and never sell time at all when the evidence paragraph says the run
 * produced nothing. A shape that is *meant* to be slow (npm install, a build,
 * `sleep 240`) keeps the legacy advice inside its first window — that negative
 * control is what stops this from being a blanket rewrite.
 */

const { _buildShellTimeoutMessage } = require("../../tool-handlers/file-ops-tools");

const ZERO = { stdout: "", stderr: "" };
const PARTIAL = { stdout: "RESULT PASS\n", stderr: "" };
const LEGACY = "re-call with timeout: 300 (max 600)";

// verbatim fleet commands (trimmed), all recorded with `Command timed out after`
const DAVID_SELFTEST =
  'cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024 && node scripts/w262-d20fc-device-harness.js --self-test --wait=25 > evidence/W270/w270-live-regression.log 2>&1; echo "EXIT=$?"; grep -E "VERDICT|registered_ok|stream" evidence/W270/w270-live-regression.log | tail -8';
const DAVID_OPEN =
  'open -a "Google Chrome" "/Users/andyliteco.com.au/YOY/DavidParker/workspace/output/2026-10/chatlink-mobile-mockup-v2.html" && sleep 3 && echo opened';
const GRACE_CHROME =
  '"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --screenshot=/tmp/pm_375.png --window-size=375,812 --hide-scrollbars --virtual-time-budget=8000 "https://puremarble.com.au/" 2>/dev/null; ls -la /tmp/pm_375.png';
const DAVID_FIND_600 =
  'ls -t /Users/andyliteco.com.au/YOY/DavidParker/ 2>/dev/null | head; echo "---"; find /Users/andyliteco.com.au/YOY/David* /Users/andyliteco.com.au/YOY/internal-docs -maxdepth 3 -iname "PLAN.md" 2>/dev/null';
const GRACE_AWK_560 =
  "cd /tmp/gsc && echo '--- 429 by site ---' && awk -F'\\t' '$2==\"429\"{print $1}' pass1.tsv | sort | uniq -c";
const FAY_KB_300 =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 scripts/kb_validate.py 2>&1 | tail -3 && python3 scripts/kb_qc_gate.py 2>&1 | tail -4";

describe("P3-178 — never offer a timeout window the call has already used", () => {
  test("zero-byte run: clause (a) stops selling the same wait, names the wait instead", () => {
    // (DAVID_SELFTEST ends in `| tail -8`, so P3-129's buffering diagnosis owns that
    // row — it already says "more timeout will not help". Checked below.)
    for (const cmd of [DAVID_OPEN, GRACE_CHROME]) {
      const msg = _buildShellTimeoutMessage(cmd, 1, 120, ZERO);
      expect(msg).toContain("NO OUTPUT AT ALL");
      expect(msg).not.toContain(LEGACY);
      expect(msg).toContain("(a) the CLOCK is not what failed here");
      // the replacement is actionable, not just a refusal
      expect(msg).toContain("--max-time");
      expect(msg).toContain("</dev/null");
      // and (b) still tells it how to background
      expect(msg).toContain("nohup <cmd> > /tmp/task.log 2>&1 &");
    }
  });

  test("600s run: no bigger window exists, so do not re-ask for time", () => {
    const msg = _buildShellTimeoutMessage(DAVID_FIND_600, 1, 600, PARTIAL);
    expect(msg).toContain("PARTIAL output captured before the kill");
    expect(msg).not.toContain(LEGACY);
    expect(msg).toContain("600s maximum window");
    expect(msg).toContain("do not re-ask for time");
  });

  test("560s / 300s partial runs: 300 is not more, and 600 is not a cure", () => {
    for (const [cmd, secs] of [
      [GRACE_AWK_560, 560],
      [FAY_KB_300, 300],
    ]) {
      const msg = _buildShellTimeoutMessage(cmd, 1, secs, PARTIAL);
      expect(msg).not.toContain(LEGACY);
      expect(msg).toContain(`this call already ran ${secs}s`);
      expect(msg).toContain("only helps if the partial output above shows it was still making progress");
    }
  });

  test("negative control: a slow-by-design shape keeps the legacy advice in its first window", () => {
    for (const cmd of ["npm install", "npm run build", "npx vitest run"]) {
      expect(_buildShellTimeoutMessage(cmd, 1, 120, ZERO)).toContain(LEGACY);
      expect(_buildShellTimeoutMessage(cmd, 1, 120, PARTIAL)).toContain(LEGACY);
    }
    // …and no streams at all (no evidence paragraph) must not invent the claim
    const bare = _buildShellTimeoutMessage("npx vitest run", 1, 120);
    expect(bare).toContain(LEGACY);
    expect(bare).not.toContain("zero bytes");
  });

  test("negative control: the P3-104/P3-129/P3-142 diagnoses still win their shapes", () => {
    const piped = _buildShellTimeoutMessage(DAVID_SELFTEST, 1, 120, ZERO);
    expect(piped).toContain("swallowed the output");
    expect(piped).toContain("`| tail -8`");
    expect(piped).not.toContain(LEGACY);

    const scan = _buildShellTimeoutMessage(
      "grep -rl \"B8-REG-001\" ~/YOY 2>/dev/null | head -10; find ~ -maxdepth 4 -iname \"*schedul*\" -not -path \"*/node_modules/*\" 2>/dev/null | head -20",
      1,
      90,
      ZERO,
    );
    expect(scan).toContain("do NOT re-call this with a bigger timeout");

    const pipe = _buildShellTimeoutMessage("cd /tmp && python3 deploy.py 2>&1 | tail -5", 1, 300, ZERO);
    expect(pipe).toContain("swallowed the output");

    const starved = _buildShellTimeoutMessage(
      "echo \"$(grep -c mojibake $(true))\"; head -30 /tmp/f.cjs",
      1,
      120,
      ZERO,
    );
    expect(starved).toContain("NO file operand");
  });

  test("repeat escalation still wraps whichever clause (a) fired", () => {
    const msg = _buildShellTimeoutMessage(DAVID_OPEN, 3, 120, ZERO);
    expect(msg).toContain("timed out 3 times");
    expect(msg).toContain("(a) the CLOCK is not what failed here");
    expect(msg).not.toContain(LEGACY);
  });
});
