/**
 * #192 (launch-backlog) — clipboard-read shell commands must be NAMED in the
 * run_command approval modal (A-level fix, Boss ruling 2026-12-07).
 *
 * Bug: the user Denies `clipboard_read`; the model retries the same read through
 * the shell (`pbpaste`, `xclip -o`, `xsel --clipboard --output`, `Get-Clipboard`).
 * The second modal only said "YOY wants to run a shell command." next to a bare
 * command string, so a normal user cannot tell that Allow grants the very thing
 * they just denied.
 *
 * Contract pinned here — this is DISCLOSURE, not a gate. Every gating semantic
 * is pinned unchanged on purpose:
 *   1. A clipboard-read command gets an approval `description` that says so.
 *   2. Any other command keeps a byte-identical description.
 *   3. Risk classification is untouched: the modal appears exactly as often as
 *      before — never more, never less.
 *   4. `risk` / `command` / `preview` fields are untouched.
 *   5. Allow / Deny behaviour is untouched.
 *
 * Detection is deliberately conservative: it must not fire on a merely SIMILAR
 * name (a file called "xsel-notes.txt") and must fire on the real binaries with
 * any flag form or absolute path.
 *
 * SAFETY OF THIS HARNESS: the pre-spawn ABORT flag is the one real guard.
 * `_runCommand` returns "Aborted by user." at the top of the pre-spawn Promise,
 * before `exec()` is ever reached — including on the paths that skip the
 * approval gate — and every no-modal case below asserts that exact return.
 * The `child_process` stubs are only a secondary net for code that resolves
 * `child_process.X` late. They do NOT cover this family file's own `exec`:
 * that binding is destructured at module load, before the stub is installed.
 */
const { createRequire } = require("module");

const req = createRequire(__filename);
const acorn = req("acorn");
const cp = req("child_process");
const { applyShellRunMixin } = req("../../tool-handlers/shell-run-command.js");
const { applyRiskConfirmFamily } = req("../../tool-handlers/creative-risk-confirm-family.js");

const NOTICE = "reads your clipboard";

/**
 * Load `_isClipboardReadCommand` in isolation. It is a module-private function
 * in the family file, so the two constants + the function are evaluated from
 * source — the same bytes the gate calls, not a copy.
 *
 * The range comes from the parsed syntax tree (acorn is a repo dependency), not
 * from a string search for a closing brace: inside `applyShellRunMixin` the
 * function closes at a two-space indent (`  }`), so a `\n}\n` search ran past it
 * to the end of the whole mixin and the slice no longer parsed.
 */
function loadDetector() {
  const file = req.resolve("../../tool-handlers/shell-exec-engine-family.js");
  const src = req("fs").readFileSync(file, "utf8");
  const ast = acorn.parse(src, { ecmaVersion: "latest", sourceType: "script" });
  let fn = null;
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "FunctionDeclaration" && node.id.name === "_isClipboardReadCommand") fn = node;
    for (const key of Object.keys(node)) {
      if (key === "start" || key === "end") continue;
      const child = node[key];
      if (Array.isArray(child)) child.forEach(walk);
      else if (child && typeof child.type === "string") walk(child);
    }
  })(ast);
  expect(fn).not.toBeNull();
  const start = src.indexOf("const _CLIPBOARD_PASTE_WORD");
  expect(start).toBeGreaterThan(-1);
  expect(start).toBeLessThan(fn.start);
  // eslint-disable-next-line no-new-func
  return new Function(`${src.slice(start, fn.end)}\nreturn _isClipboardReadCommand;`)();
}

let spawnAttempts;
let realExec;

beforeEach(() => {
  spawnAttempts = 0;
  realExec = cp.exec;
  const fakeChild = () => ({
    pid: 0,
    on() {
      return this;
    },
    once() {
      return this;
    },
    stdout: { on() {}, pipe() {} },
    stderr: { on() {}, pipe() {} },
    kill() {},
  });
  cp.exec = (cmd, opts, cb) => {
    spawnAttempts++;
    if (typeof cb === "function") setImmediate(() => cb(new Error("BLOCKED_BY_TEST_GUARD"), "", ""));
    return fakeChild();
  };
  for (const k of ["execSync", "spawn", "spawnSync", "execFile", "fork"]) {
    cp[k] = () => {
      spawnAttempts++;
      throw new Error("BLOCKED_BY_TEST_GUARD");
    };
  }
});

afterEach(() => {
  cp.exec = realExec;
});

/** A ToolExecutor carrying only what the approval-gate path touches. */
function makeExecutor(opts = {}) {
  class Fake {}
  applyShellRunMixin(Fake);
  applyRiskConfirmFamily(Fake); // the REAL classifier — the modal count is under test
  const f = new Fake();
  const calls = [];
  f.devMode = !!opts.devMode;
  f.approvalCallback = async (toolName, args) => {
    calls.push({ toolName, args });
    return opts.approved !== false;
  };
  f._auditLogEntry = () => {};
  f._activePids = new Set();
  f._abortSignal = { aborted: true }; // pre-spawn abort: returns before any exec
  return { f, calls };
}

/** Drive the REAL `_runCommand` end to end. Nothing can spawn (see harness note). */
async function run(cmd, opts) {
  const { f, calls } = makeExecutor(opts);
  let outcome = "returned";
  let result = null;
  try {
    result = await f._runCommand(cmd);
    outcome = result && result.success === false ? "refused" : "returned";
  } catch (e) {
    outcome = "threw: " + String(e && e.message).slice(0, 60);
  }
  expect(spawnAttempts).toBe(0); // the secondary net was never reached
  return { f, calls, outcome, result };
}

/** The pre-spawn abort return — proof the path stopped BEFORE `exec()`. */
function expectAbortReturn(r) {
  expect(r.outcome).toBe("refused");
  expect(r.result.error).toBe("Aborted by user.");
}

describe("#192: clipboard-read shell commands are named in the approval modal", () => {
  // Risk measured with the REAL classifier on origin/main 475e18c66 (2026-12-07).
  const READERS = [
    ["pbpaste", "medium"],
    ["/usr/bin/pbpaste", "medium"],
    ["xclip -o -selection clipboard", "medium"],
    ["xsel --clipboard --output", "medium"],
    ["powershell -c Get-Clipboard", "medium"],
    ["git status && pbpaste | head -5", "medium"],
  ];

  test.each(READERS)("names the clipboard read: %s", async (cmd, risk) => {
    const { calls } = await run(cmd);
    expect(calls).toHaveLength(1);
    expect(calls[0].toolName).toBe("run_command");
    expect(calls[0].args.description).toContain(NOTICE);
    expect(calls[0].args.risk).toBe(risk); // risk field untouched
  });

  // Every risk tier, so "byte-identical" is pinned for LOW (no modal), MEDIUM and HIGH.
  const NON_READERS = [
    ["git log --oneline -5", "low"],
    ["echo my clipboard is empty", "low"],
    ["cat xsel-notes.txt", "low"],
    ["pbpaster --version", "medium"],
    ["node server.js", "medium"],
    ["curl -s example.com", "medium"],
    ["echo hi | node", "high"],
    // xclip/xsel with an explicit INPUT flag write to the clipboard and read nothing.
    ["xsel -i notes.txt", "medium"],
    // `xsel -b` reads or writes depending on stdin — not claimed as a read.
    ["xsel -b", "medium"],
  ];

  test("pure detector: look-alike names are not clipboard reads", () => {
    const detector = loadDetector();
    for (const cmd of [
      "cat xsel-notes.txt",
      "pbpaster --version",
      "pbpaste.sh",
      "./pbpaste.sh --all",
      "echo my clipboard is empty",
      "xsel -i notes.txt",
      "xclip -selection clipboard",
      "xclip -i file.txt",
      "xsel -b",
    ]) {
      expect(detector(cmd), cmd).toBe(false);
    }
    for (const cmd of [
      "pbpaste",
      "/usr/bin/pbpaste",
      "PBPASTE",
      "wl-paste",
      "xclip -selection clipboard -o",
      "xsel -b -o",
      "Get-Clipboard -Raw",
      "git status && pbpaste | head -5",
      // known limit, pinned so it stays visible: a URL path segment of the same spelling
      "curl https://host.example/pbpaste",
    ]) {
      expect(detector(cmd), cmd).toBe(true);
    }
  });

  test("documented limit: a command-substituted clipboard read is LOW upstream and never reaches this gate", async () => {
    // Pinned on purpose so the gap is VISIBLE and cannot be mistaken for coverage.
    const cmd = "echo $(pbpaste)";
    const r = await run(cmd);
    expect(r.calls).toHaveLength(0); // no modal at all on main today — separate ledger row
    expectAbortReturn(r); // and no spawn: only the pre-spawn abort stands in the way
  });

  test.each(NON_READERS)("keeps the description byte-identical: %s", async (cmd, risk) => {
    const r = await run(cmd);
    if (risk === "low") {
      expect(r.calls).toHaveLength(0); // LOW never prompts — must stay true
      expectAbortReturn(r); // ...and it still stopped before the spawn
      return;
    }
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].args.description).toBe(
      risk === "high"
        ? "YOY wants to run a high-risk shell command — review carefully before allowing."
        : "YOY wants to run a shell command.",
    );
  });

  test("modal count unchanged: a clipboard read is still medium-risk and still prompts once", async () => {
    const { f, calls } = await run("pbpaste");
    expect(f._classifyCommandRisk("pbpaste")).toBe("medium");
    expect(calls).toHaveLength(1);
    expect(calls[0].args.risk).toBe("medium");
    expect(calls[0].args.command).toBe("pbpaste");
    expect(calls[0].args.preview).toBe("pbpaste");
  });

  test("Deny still refuses a clipboard read", async () => {
    const { calls, outcome } = await run("pbpaste", { approved: false });
    expect(calls).toHaveLength(1);
    expect(outcome).toBe("refused");
  });

  test("devMode / no-callback still pass through — no new prompt is invented", async () => {
    const dev = await run("pbpaste", { devMode: true });
    expect(dev.calls).toHaveLength(0);
    expectAbortReturn(dev);

    const bare = makeExecutor();
    bare.f.approvalCallback = null;
    const bareResult = await bare.f._runCommand("pbpaste");
    expect(bareResult.success).toBe(false);
    expect(bareResult.error).toBe("Aborted by user."); // stopped before the spawn
    expect(spawnAttempts).toBe(0);
  });

  test("long clipboard-read commands keep the 200-char preview truncation", async () => {
    const cmd = "pbpaste " + "x".repeat(400);
    const { calls } = await run(cmd);
    expect(calls).toHaveLength(1);
    expect(calls[0].args.preview).toBe(cmd.slice(0, 200) + "…");
  });
});
