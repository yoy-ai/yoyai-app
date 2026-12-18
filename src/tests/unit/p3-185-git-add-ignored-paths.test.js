/**
 * P3-185 — `git add` + `The following paths are ignored by one of your
 * .gitignore files:`.
 *
 * Evidence: 14 rows in the 1,240-row mirrored fleet sample (6 agents,
 * 2026-10-27T11:32Z .. 2026-11-01T18:08Z). Every row got the P3-79 three-way
 * menu ("a missing file, a directory that is not a git repo, a refused
 * connection") — a menu, not the diagnosis git had already printed. David
 * re-selected the same `deploy/chat-web/…` pathspec three times in 36 minutes
 * (11:32:28Z, 12:03:09Z, 12:08:47Z); HugoDay hit `docs/` (10-31T14:48:57Z,
 * 11-01T08:18:26Z) and `backups/` (11-01T16:58:23Z, 17:46:55Z); Fay hit
 * `backups/w41b-design-v2.css.bak` and two `data/kb-rules.bak-*` files.
 *
 * Measured on this host (scratch repo, git 2.5x) — the facts the hint may state:
 *   git add src.js docs/b.json deploy/other.js   → exit 1, gitignored header
 *     staged:     src.js (ordinary) + docs/b.json (TRACKED under an ignored dir)
 *     not staged: deploy/other.js (untracked, ignored)
 *   git commit -m x  on its own                  → succeeds (index already full)
 *
 * Contract under test:
 *  1. git's header produces the hint, naming the refused path(s) verbatim;
 *  2. it says the exit 1 stopped the chain — the commit/push after it never ran;
 *  3. it distinguishes tracked (staged anyway) from untracked (skipped) paths
 *     and gives the one measurement, instead of asking for a re-send;
 *  4. it refuses git's own `Use -f` suggestion, with the reason;
 *  5. the `;` / `&&` shape claims and the P3-79 catch-all are withdrawn;
 *  6. it stays silent for non-`git add` commands, for quoted mentions, and when
 *     the header is absent; Windows keeps the PowerShell branch; never throws.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const MOD = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "git-ignored.js");
const { shellPreflightHints } = require(SRC);
const { _gitIgnoredAddHint, _ignoredPaths } = require(MOD);
const { fail, hints } = require("../helpers/shell-preflight-fail.js");

const MAC = { platform: "darwin" };
const SEMI_CLAIM = /`;` multi-statement lines are unreliable/;
const CHAIN_CLAIM = /((in a `&&` chain, ANY failing step)|(the `&&` chain stopped at the step))/;
const CATCH_ALL = /this command DID run and the stderr above names what failed/;

function joined(cmd, tail, opts = MAC) {
  return hints(cmd, tail, opts).join("\n");
}

const HEADER = "The following paths are ignored by one of your .gitignore files:";

/** DavidParker 2026-10-27T12:03:09Z, decoded verbatim. */
const DAVID_DEPLOY =
  'cd /Users/andyliteco.com.au/YOY/source && git add deploy/chat-web/chat.js && git commit -q -m "fix(chat-web): keep the build stamp in step" && git push origin main';
const DAVID_TAIL = `${HEADER}\ndeploy\nhint: Use -f if you really want to add them.\nhint: Turn this message off by running\nhint: "git config set advice.addIgnoredFile false"`;

/** HugoDay 2026-11-01T08:18:26Z — a TRACKED baseline file under the ignored `docs/`. */
const HUGO_DOCS =
  'cd /Users/macmini1/YOY/source && git add src/tool-handlers/creative-python-chart-family.js src/tool-handlers/creative-python-tools.js src/tests/unit/cjk-chart-font-tofu.test.js docs/audits/silent-catch-baseline.json && git commit -m "refactor(tool-handlers): [AME C513] extract chart family" 2>&1 | tail -2 && git push origin main 2>&1 | tail -2';
const HUGO_TAIL = `${HEADER}\ndocs\nhint: Use -f if you really want to add them.\nhint: Disable this message with "git config set advice.addIgnoredFile false"`;

/** Fay 2026-11-01T05:17:23Z — two untracked `data/*.bak` files behind `git add -A`. */
const FAY_DATA =
  'cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && git add -A data/directory-*-v2.json data/s14c102-changes-*.json scripts/s14c102*.py site/directory && git commit -q -m "AME: s14c102 directory refresh"';
const FAY_TAIL = `${HEADER}\ndata/kb-rules.backup-qcfix.json\ndata/kb-rules.bak-ownverified-20261101.json\nhint: Use -f if you really want to add them.`;

describe("P3-185 — git refuses an ignored path inside `git add`", () => {
  it("1. names the refused directory David re-selected three times", () => {
    const out = joined(DAVID_DEPLOY, DAVID_TAIL);
    assert.match(out, /git REFUSED the pathspec\(s\) `deploy`/);
  });

  it("2. says the exit 1 stopped the chain — commit and push never ran", () => {
    const out = joined(DAVID_DEPLOY, DAVID_TAIL);
    assert.match(out, /the `git commit` and `git push` after this add never ran/);
  });

  it("3. distinguishes a tracked path (staged anyway) from an untracked one", () => {
    const out = joined(HUGO_DOCS, HUGO_TAIL);
    assert.match(out, /never applies to a file git already tracks/);
    assert.match(out, /a tracked path under an ignored directory/);
    assert.match(out, /untracked backup or build artefact under that same directory was skipped/);
    assert.match(out, /git diff --cached --name-only/);
  });

  it("4. refuses git's own `-f` suggestion with the reason", () => {
    const out = joined(HUGO_DOCS, HUGO_TAIL);
    assert.match(out, /Do NOT follow git's `Use -f` suggestion/);
    assert.match(out, /build output, snapshots and backups/);
  });

  it("5. `&&` and `;` shape claims and the P3-79 catch-all stand down", () => {
    for (const text of [HUGO_DOCS, HUGO_DOCS.replace(/ && /g, "; "), FAY_DATA]) {
      const out = joined(text, HUGO_TAIL);
      assert.doesNotMatch(out, CHAIN_CLAIM);
      assert.doesNotMatch(out, SEMI_CLAIM);
      assert.doesNotMatch(out, CATCH_ALL);
    }
  });

  it("6. a `git add -A` row sends the model to the commit, not back to the add", () => {
    const out = joined(FAY_DATA, FAY_TAIL);
    assert.match(out, /`data\/kb-rules\.backup-qcfix\.json`/);
    assert.match(out, /run ONLY the step that was skipped/);
    assert.match(out, /`git add -A` already picked up everything that is not ignored/);
  });

  it("7. an add with nothing chained after it does not claim a commit was skipped", () => {
    const out = joined("cd /Users/macmini1/YOY/source && git add deploy/chat-web/manifest.json", DAVID_TAIL);
    assert.match(out, /belongs to the refusal alone/);
    assert.doesNotMatch(out, /never ran/);
    assert.match(out, /drop the refused pathspec/);
  });

  it("8. stays silent when the command never runs `git add`", () => {
    assert.equal(_gitIgnoredAddHint("cat .gitignore && git status --short", DAVID_TAIL), null);
    assert.equal(
      _gitIgnoredAddHint('git commit -q -m "git add deploy/chat-web/chat.js"', DAVID_TAIL),
      null, // quoted mention only — _stripQuoted blanks it
    );
  });

  it("9. stays silent without git's header, and for a bare word `git add` cannot own", () => {
    assert.equal(_gitIgnoredAddHint(DAVID_DEPLOY, "Exit code 1 with no stderr."), null);
    assert.equal(_gitIgnoredAddHint("", DAVID_TAIL), null);
    assert.equal(_gitIgnoredAddHint(DAVID_DEPLOY, null), null);
  });

  it("10. Windows keeps the PowerShell branch (no POSIX git advice)", () => {
    const out = shellPreflightHints(DAVID_DEPLOY, { platform: "win32" }, DAVID_TAIL).join("\n");
    assert.doesNotMatch(out, /git REFUSED the pathspec/);
  });

  it("11. parses the paths and ignores a foreign stderr line in the same buffer", () => {
    const mixed = `${HEADER}\ndeploy\ntail: /tmp/w253-dry.txt: No such file or directory\nhint: Use -f if you really want to add them.`;
    assert.deepEqual(_ignoredPaths(mixed), ["deploy"]);
  });

  it("12. never throws on junk input", () => {
    assert.equal(_gitIgnoredAddHint(undefined, undefined), null);
    assert.equal(_gitIgnoredAddHint(123, 456), null);
    assert.equal(_gitIgnoredAddHint("git add x", `${HEADER}`), null); // nothing listed → still a hint, but must not throw
    const many = `${HEADER}\n` + Array.from({ length: 200 }, (_, i) => `p${i}`).join("\n");
    assert.doesNotThrow(() => _gitIgnoredAddHint("git add p0 && git commit -m x", many));
  });
});
