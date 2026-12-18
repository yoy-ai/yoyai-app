/**
 * [P3-11 2026-10-27 fleet audit] Failure-class hints.
 *
 * 6h audit: 14× "script-error" (dominated by Python
 * `TypeError: cannot pickle '_thread.RLock'` from GraceRoy/Fay) and 12×
 * "exit-nonzero", all with accurate-but-generic stderr attached. Nothing in
 * that output said "this shape of command cannot work", so the model retried a
 * near-identical script. shellHint() names the class; unknown output stays null.
 */
const fs = require("fs");
const path = require("path");
const { shellHint } = require("../../runtime/shell-hints.js");

// [P3-11 debt 2026-11-14] one owner for the (stderr, stdout="") shape: 21 call sites hand-copied the empty stdout.
const hintOf = (err) => shellHint(err, "");

const FOT = path.resolve(__dirname, "../../tool-handlers/shell-exec-engine-family.js"); // [AME C592] engine moved; guard follows
const SRC = fs.readFileSync(FOT, "utf8");

describe("P3-11 shell failure hints", () => {
  test("real fleet signature: cannot pickle _thread.RLock", () => {
    const err = [
      "Traceback (most recent call last):",
      '  File "<stdin>", line 24, in <module>',
      "TypeError: cannot pickle '_thread.RLock' object",
    ].join("\n");
    const h = hintOf(err);
    expect(h).toMatch(/multiprocessing/);
    expect(h).toMatch(/plain data|inside the worker/);
  });

  test("ModuleNotFoundError names the interpreter trap", () => {
    const h = hintOf("ModuleNotFoundError: No module named 'requests'");
    expect(h).toMatch(/pip install/);
    expect(h).toMatch(/venv|interpreter/);
  });

  test("not-a-git-repository points at dirPath", () => {
    expect(hintOf("fatal: not a git repository (or any of the parent directories): .git")).toMatch(
      /show-toplevel|repo root/,
    );
  });

  test("command-not-found explains the GUI PATH trap", () => {
    expect(hintOf("zsh: command not found: npx")).toMatch(/PATH|absolute path/);
  });

  test("EADDRINUSE says inspect the port, not restart", () => {
    expect(hintOf("Error: listen EADDRINUSE: address already in use :::3000")).toMatch(/lsof/);
  });

  test("unrecognised failure adds no hint (null, not empty string)", () => {
    expect(hintOf("Exit code 1 with no stderr.")).toBeNull();
    expect(hintOf("")).toBeNull();
    expect(shellHint(undefined, undefined)).toBeNull();
  });

  test("stdout is searched too (agents habitually redirect 2>&1)", () => {
    expect(shellHint("", "ModuleNotFoundError: No module named 'httpx'")).toMatch(/pip install/);
  });

  test("shell_exec wires the hint into the failure result", () => {
    expect(SRC).toMatch(/const \{ shellHint \} = require\("\.\.\/runtime\/shell-hints"\)/);
    // [P3-82 2026-10-29] a MEASURED hint (git repos on this box) now precedes the
    // static table; the table answer is still the fallback whenever nothing was
    // measurable, so the P3-11 behaviour is unchanged on every other failure.
    expect(SRC).toMatch(/const _hint = _gitHint \|\| shellHint\(_realErr, _outData\);/);
    // [P3-60 2026-10-29] the same field now also carries the AppleScript
    // offset→line mapping; the hint itself is still nullable and additive.
    expect(SRC).toMatch(/\.\.\.\(_hintFull \? \{ hint: _hintFull \} : \{\}\)/);
  });
});

// ── [P3-13 2026-10-27] macOS screen capture ────────────────────────────────────
// Same audit window, two more failures the table above did not cover: Brian ran
// `screencapture -x` to verify a window switch and got back exactly
//   "could not create image from display"   (03:16Z)
//   "could not create image from window"    (03:31Z)
// The command was correct — the pixels did not exist (TCC screen-recording
// permission belongs to the launching app, or the display was asleep, or the
// window id was stale). Nothing in that bare line lets the model pick a next
// step, so it retries the capture or gives up on visual verification.
describe("P3-13 screencapture got no pixels", () => {
  test("real fleet line: 'could not create image from display'", () => {
    const h = hintOf("could not create image from display");
    expect(h).toMatch(/Screen Recording/);
    expect(h).toMatch(/not to screencapture/i); // TCC follows the parent app
    expect(h).toMatch(/CDP|osascript/); // a path that needs no permission
    expect(h).toMatch(/Do not retry/i);
  });

  test("'could not create image from window' also explains stale window ids", () => {
    expect(hintOf("could not create image from window")).toMatch(/window id/i);
  });

  test("does not hijack unrelated failures", () => {
    expect(hintOf("ls: /definitely-not-here: No such file or directory")).toBeNull();
  });

  test.skipIf(process.platform === "win32")(
    // TODO(windows-variant): environment-dependent — needs Windows variant (Ivan/Jason lane)
    "end-to-end: the hint reaches a real shell_exec failure result",
    async () => {
      const os = require("os");
      const path = require("path");
      const { ToolExecutor } = require("../../tool-executor");
      const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "p3-13-capture-t") });
      const r = await ex._caseDesktopCoreFamily("shell_exec", {
        command: `sh -c 'echo "could not create image from display" >&2; exit 1'`,
        timeout: 20000,
      });
      expect(r.success).toBe(false);
      // real stderr stays first and byte-identical; the hint is a separate field
      expect(r.error.startsWith("could not create image from display")).toBe(true);
      expect(r.hint).toMatch(/Screen Recording/);
    },
  );
});

// ── [P3-14 2026-10-27] macOS permission classes ──────────────────────────────
// 14h audit: 10× browser-js-off + 8× apple-event. Every one came from an agent
// running its own osascript through shell_exec, so the good message already
// living in browser-controller.js never reached it. Unanswerable permissions are
// the worst failure class: the command is correct, the permission belongs to a
// human, and retrying can never work.
describe("P3-14 macOS permission hints", () => {
  test("browser JavaScript-from-Apple-Events off → exact menu path + CDP alternative", () => {
    const err =
      "36:97: execution error: Google Chrome got an error: Executing JavaScript through AppleScript is turned off. (-1728)";
    const h = hintOf(err);
    expect(h).toMatch(/View → Developer/);
    expect(h).toMatch(/one-time|human/i);
    expect(h).toMatch(/YOY Browser|CDP/);
  });

  test("missing Accessibility permission (-1719) → Settings path, no retry advice", () => {
    const h = hintOf("osascript is not allowed assistive access. (-1719)");
    expect(h).toMatch(/Accessibility/);
    expect(h).toMatch(/no command can grant/i);
  });

  test("missing Automation permission (-1743) → Automation pane + alternative", () => {
    const h = hintOf("Not authorized to send Apple events to System Events. (-1743)");
    expect(h).toMatch(/Automation/);
    expect(h).toMatch(/retry once/i);
  });
});

// ── [P3-18 2026-10-27] Python script errors ──────────────────────────────────
// 14h audit: 21× script-error, the agent's own scripts. A traceback is accurate
// but tells the model nothing it can act on, so it rewrites the whole file.
describe("P3-18 python script errors", () => {
  const TB_UNC = `Traceback (most recent call last):
  File "/tmp/w139c_update_plan.py", line 6, in <module>
    lines = f.readlines()
  File "<frozen codecs>", line 325, in decode
UnicodeDecodeError: 'utf-8' codec can't decode byte 0xe9 in position 41: invalid continuation byte`;
  test("UnicodeDecodeError names the encoding fix, not the codecs frame", () => {
    const h = hintOf(TB_UNC);
    expect(h).toMatch(/not utf-8/i);
    expect(h).toMatch(/errors="replace"/);
  });

  test("FileNotFoundError → the cwd is wrong, not the open() call", () => {
    const h = hintOf(`FileNotFoundError: [Errno 2] No such file or directory: '/tmp/w144-section.md'`);
    expect(h).toMatch(/os\.getcwd\(\)/);
    expect(h).toMatch(/__file__/);
  });

  test("IndentationError / TabError → tabnanny", () => {
    expect(hintOf("IndentationError: unindent does not match any outer indentation level")).toMatch(/tabnanny/);
    expect(hintOf("TabError: inconsistent use of tabs and spaces in indentation")).toMatch(/tabnanny/);
  });

  test("requests ConnectionError → prove the endpoint before retrying", () => {
    const h = hintOf("requests.exceptions.ConnectionError: HTTPConnectionPool(host='127.0.0.1', port=3000)");
    expect(h).toMatch(/never reached the server/);
    expect(h).toMatch(/curl -sS/);
  });

  test("unmatched traceback still points at the ONE frame that matters", () => {
    const tb = `Traceback (most recent call last):
  File "/tmp/patch_plan_w139b.py", line 100, in main
    do_thing(cfg)
  File "/tmp/patch_plan_w139b.py", line 42, in do_thing
    raise RuntimeError("boom")
RuntimeError: boom`;
    const h = hintOf(tb);
    expect(h).toMatch(/\/tmp\/patch_plan_w139b\.py:42/);
    expect(h).toMatch(/in main|in do_thing/);
    expect(h).toMatch(/RuntimeError: boom/);
    expect(h).toMatch(/do not rewrite the whole script/);
  });

  test("non-python noise gets no invented hint", () => {
    expect(hintOf("Some unrelated tool said no")).toBeNull();
  });
});
