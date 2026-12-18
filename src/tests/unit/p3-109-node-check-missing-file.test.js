/**
 * P3-109 — `node --check <missing file>` must be read as a bad PATH, not as a
 * missing npm package.
 *
 * Measured on this host (node 25.6.1, macOS 15) — the wording is node's own:
 *   $ node --check /nope/relay-top-helpers.js
 *   node:internal/modules/cjs/loader:1568
 *     throw err;
 *     ^
 *   Error: Cannot find module '/nope/relay-top-helpers.js'
 *       at node:internal/modules/cjs/loader:1564:15
 *       at node:internal/main/check_syntax:33:20 {
 *     code: 'MODULE_NOT_FOUND',
 *     requireStack: []
 *   }
 * That is byte-identical to a genuinely uninstalled package (`Cannot find
 * module 'express'`) except for the shape of the specifier and the empty
 * require stack — so the fleet read it as a dependency problem.
 *
 * Fleet evidence (3 rows, one agent, the SAME path twice 98 s apart):
 *   mini1 HugoDay 2026-10-30T04:24:38.188Z  `… && node --check src/chatroom/relay-top-helpers.js`
 *   mini1 HugoDay 2026-10-30T04:26:17.848Z  same check again → proven white turn
 *   mini1 HugoDay 2026-10-28T01:37:34.916Z  `for f in runtime/…; do node --check $f`
 * The file had never been created at that path (the knife script wrote a
 * different name), so the check itself was correct and the payload was absent.
 * Registered advice was "Fix THAT step (a missing file, a directory that is not
 * a git repository…)" — true, but not the fact that ends the loop.
 *
 * Behaviour locks:
 *  1. the reported PATH is named and stated absent, with the one measurement
 *     that settles it (`ls -l <path>`), and "nothing to install" is explicit.
 *  2. it never claims the package "IS installed" (the P3-42 branch that would
 *     otherwise send the model to fix NODE_PATH for a non-package).
 *  3. a real failing require (non-empty requireStack) keeps its own diagnosis.
 *  4. a path that measurably EXISTS makes no claim — the failure is inside it.
 *  5. a bare package specifier (`express`) is never treated as a path.
 *  6. unrelated failures (ENOENT ls, python traceback) are untouched.
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { attachShellHints, nodeCheckMissingFileHint } = require(
  path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"),
);

const MAC = { platform: "darwin", cwd: "/Users/macmini1/YOY/source" };
const SRC = "/Users/macmini1/YOY/source/src/chatroom/relay-top-helpers.js";

function attached(err, cmd, opts) {
  return attachShellHints({ success: false, error: err, stderr: "" }, cmd, opts || MAC).error || "";
}

/** node's own MODULE_NOT_FOUND text for a path it could not load. */
function moduleNotFound(spec, requireStack) {
  // Only the fields the hint reads: the loader frame line numbers and the
  // `Node.js vX` banner in the old copy were parsed by nothing and rotted on
  // every upgrade (that pin said v24.20.0; the header measured v25.6.1).
  const stackBody = requireStack ? `[\n    '${requireStack}'\n  ]` : "[]";
  return (
    `Error: Cannot find module '${spec}'\n` +
    (requireStack ? `Require stack:\n- ${requireStack}\n` : "") +
    `  code: 'MODULE_NOT_FOUND',\n  requireStack: ${stackBody}\n`
  );
}
// ── the two real HugoDay rows, verbatim ──────────────────────────────────────
const KNIFE_CMD =
  'python3 /Users/macmini1/YOY/HugoDay/AME/c458-knife4-top-helpers.py; echo "---KNIFE"; ' +
  "cd /Users/macmini1/YOY/source && node --check src/chatroom/relay.js && " +
  'node --check src/chatroom/relay-top-helpers.js && echo "SYNTAX-2/2-OK"';
const SED_CMD =
  "sed -i '' 's/^A0, A1 = 56, 65.*/A0, A1 = 56, 67/' /Users/macmini1/YOY/HugoDay/AME/c458-knife4-top-helpers.py && " +
  'python3 /Users/macmini1/YOY/HugoDay/AME/c458-knife4-top-helpers.py; echo "---KNIFE"; ' +
  "cd /Users/macmini1/YOY/source && node --check src/chatroom/relay-top-helpers.js";

describe("P3-109 node --check on a missing FILE is not a missing package", () => {
  describe("the fleet rows", () => {
    it("names the absent path and says nothing needs installing (04:24:38 row)", () => {
      const text = nodeCheckMissingFileHint(KNIFE_CMD, moduleNotFound(SRC), MAC);
      assert.ok(text, "must fire on a measured-absent path handed to node --check");
      assert.ok(text.includes(SRC), "must name the path node reported");
      assert.ok(/does not exist/.test(text));
      assert.ok(/nothing to install/i.test(text));
      assert.ok(/ls -l /.test(text), "must give the one measurement that settles it");
      assert.ok(/node --check/.test(text), "must say which node mode reads a file like a module");
      assert.ok(!/IS installed/.test(text), "must never claim a package is installed");
      assert.ok(!/NODE_PATH=[^\s]/.test(text), "must not prescribe a NODE_PATH fix for a non-package");
    });

    it("attaches the same diagnosis for the 98-second white-turn retry", () => {
      const text = attached(moduleNotFound(SRC), SED_CMD);
      assert.ok(text.includes(SRC));
      assert.ok(/does not exist/.test(text));
    });

    it("also fires for the for-loop check that died on the first missing file", () => {
      const cmd =
        "cd /Users/macmini1/YOY/source && for f in runtime/loop-engine/refine-loop.js runtime/ame/user-report.js; " +
        "do node --check $f || exit 1; done";
      const spec = "/Users/macmini1/YOY/source/runtime/loop-engine/refine-loop.js";
      const text = nodeCheckMissingFileHint(cmd, moduleNotFound(spec), MAC);
      // The path reaches node through the shell variable, so the literal
      // specifier is NOT in the command — no claim is safe, and silence is the
      // honest answer (the generic "&& chain stopped" text stays).
      assert.strictEqual(text, null);
    });
  });

  describe("never steals a real resolution failure", () => {
    it("keeps P3-42 for a package required by a script", () => {
      const err = moduleNotFound("playwright", "/private/tmp/apkfix/measure.js");
      const cmd = "cd /Users/macmini1/YOY/deploy-main && node /tmp/apkfix/measure.js";
      assert.strictEqual(nodeCheckMissingFileHint(cmd, err, MAC), null);
      assert.ok(/IS installed|node_modules/.test(attached(err, cmd)), "the package diagnosis must survive");
    });

    it("keeps the generic text when the named file measurably EXISTS", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-109-exists-"));
      const file = path.join(dir, "present.js");
      fs.writeFileSync(file, "module.exports = 1;\n");
      try {
        assert.strictEqual(nodeCheckMissingFileHint(`node --check ${file}`, moduleNotFound(file), MAC), null);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("ignores a bare package specifier that looks like a file", () => {
      assert.strictEqual(nodeCheckMissingFileHint("node --check foo.js", moduleNotFound("foo.js"), MAC), null);
    });

    it("ignores a non-path specifier even when requireStack is empty", () => {
      assert.strictEqual(nodeCheckMissingFileHint("node --check x.js", moduleNotFound("/abs/thing.js"), MAC), null);
    });
  });

  describe("resolves a relative path against the cd'd directory", () => {
    it.skipIf(process.platform === "win32")(
      // TODO(charles): possible REAL Windows divergence or brand-new Mac code — flagged (Ivan/Jason lane)
      "joins the path to the project root the command cd'd into",
      () => {
        const text = nodeCheckMissingFileHint(
          "cd /Users/macmini1/YOY/source && node --check ./src/missing-thing.js",
          moduleNotFound("./src/missing-thing.js"),
          MAC,
        );
        assert.ok(text.includes("/Users/macmini1/YOY/source/src/missing-thing.js"));
      },
    );
  });

  describe("leaves unrelated failures alone", () => {
    it("does not touch an ENOENT listing", () => {
      const text = attached("ls: /nope: No such file or directory", "ls /nope");
      assert.ok(!/nothing to install/.test(text));
    });

    it("does not touch a python traceback", () => {
      const err = 'Traceback (most recent call last):\n  File "<string>", line 1\nValueError: bad';
      assert.strictEqual(nodeCheckMissingFileHint("python3 -c 'x'", err, MAC), null);
    });
  });
});
