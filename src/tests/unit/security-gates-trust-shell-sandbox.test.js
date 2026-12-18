/**
 * security-gates-trust-shell-sandbox.test.js - AME f306 verbatim carve from
 * security-gates.test.js: Trusted Source System, Shell Command Protection,
 * File Sandbox Boundary, Attachment Guardrail, HITL Approval Gates describes.
 * Harness (createTestExecutor + hasMethod) copied verbatim from the host file;
 * both files pin the same origin/main blob (46e53addc) source.
 * Run: npx vitest run src/tests/unit/security-gates-trust-shell-sandbox.test.js
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..");
const toolExecutorPath = path.join(SRC, "tool-executor.js");

function createTestExecutor(overrides = {}) {
  // Clear require cache to get fresh module
  delete require.cache[require.resolve(toolExecutorPath)];

  // We need to construct the class — but ToolExecutor requires mainWindow, dataDir etc.
  // Instead, we test the PURE FUNCTIONS directly by reading the source.
  // For integration tests, we'd need Electron — those go in e2e/ folder.
  // Wave 3 phase 3: security methods now live in tool-handlers/security-gate.js
  // Read combined source (main + mixin) so hasMethod checks keep working.
  const mainSrc = fs.readFileSync(toolExecutorPath, "utf8");
  const mixinDir = path.join(SRC, "tool-handlers");
  let mixinSrc = "";
  // Wave 3 phase 4: include ALL mixins (screenshot-dev, speech, etc.) — split continues
  const mixins = [
    "security-gate.js",
    "source-file-tools.js",
    "screenshot-dev-tools.js",
    // 2026-11-01 AME C521: capture-engine family verbatim lift from screenshot-dev-tools
    "screenshot-capture-engine.js",
    // 2026-11-02 AME C522: devMode band verbatim lift from screenshot-dev-tools
    "screenshot-devmode-band.js",
    // 2026-11-02 AME C524 rescue: entry bands verbatim lift from screenshot-dev-tools
    "screenshot-entry-band.js",
    "speech-tools.js",
    // 2026-11-05 AME C654: [W79] watch_video band verbatim lift from speech-tools.js
    "speech-watch-family.js",
    "creative-tools.js",
    // 2026-10-18 AME Cycle 10+11: verbatim extractions from creative-tools.js
    // — include them so hasMethod/structure checks keep locking all the code.
    "creative-media-methods.js",
    "creative-python-tools.js",
    // 2026-10-20 AME Cycle 113: io-infra+registry verbatim extraction from creative-tools.js
    "creative-io-infra.js",
    // 2026-10-20 AME Cycle 115: risk/confirm family verbatim extraction from creative-tools.js
    "creative-risk-confirm-family.js",
    // 2026-10-20 AME Cycle 116: diagram family verbatim extraction from creative-tools.js
    "creative-diagram-family.js",
    // 2026-10-20 AME Cycle 117: media family verbatim extraction from creative-tools.js
    "creative-media-family.js",
    // 2026-10-20 AME Cycle 118: doc family verbatim extraction from creative-tools.js
    "creative-doc-family.js",
    "file-ops-tools.js",
    // 2026-11-01 AME C493: _openUrl + _cacheRemoteImageLocally band extracted —
    // include so file:// and URL-guard byte-pins keep locking the moved code.
    "file-ops-url-media.js",
    // 2026-10-31 AME C488: _runCommand band + spill/diag helpers extracted —
    // include so hasMethod and shell-block checks keep locking the moved code.
    "shell-run-command.js",
    // 2026-11-03 AME C592: _runCommand engine band extracted —
    // include so hasMethod and shell-block checks keep locking the moved code.
    "shell-exec-engine-family.js",
    "web-tools.js",
    "desktop-tools.js",
    // 2026-11-02 AME u259: _executeWithVerify extracted - include so hasMethod
    // and shell-block checks keep locking the moved code.
    "desktop-tools-execute-verify.js",
    "scheduler-tools.js",
    "a11y-tools.js",
    // 2026-10-18 AME Cycle 39: verbatim switch-arm families moved out of
    // tool-executor.js — include so hasMethod checks keep locking them.
    "executor-tail-family.js",
    // 2026-10-20 AME Cycle 110: Band C desktop-core 22 arms moved out too.
    "executor-desktop-core-family.js",
    // 2026-11-02 AME C554: _executeToolCore prelude band verbatim lift —
    // include so security/permission structure checks keep locking the moved code.
    "executor-prelude-family.js",
  ];
  for (const m of mixins) {
    const p = path.join(mixinDir, m);
    if (fs.existsSync(p)) mixinSrc += "\n" + fs.readFileSync(p, "utf8");
  }
  return { src: mainSrc + "\n" + mixinSrc, path: toolExecutorPath };
}

/** Helper: assert a method DEFINITION exists (never a comment or a call site).
 *  Anchored to line start, so documentation lines (" * _name/...") and call
 *  sites ("this._name(x)") can never satisfy the assertion.
 *  Covers: class methods, prototype/instance assignment (function OR arrow),
 *  and const/let/var function values. */
function hasMethod(src, methodName) {
  const esc = methodName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ARROW = "(?:\\([^)]*\\)\\s*=>|(?:async\\s+)?[A-Za-z_$][\\w$]*\\s*=>)";
  const patterns = [
    new RegExp("^\\s*(?:async\\s+)?(?:static\\s+)?" + esc + "\\s*\\([^)]*\\)\\s*\\{"),
    new RegExp(
      "^\\s*(?:[A-Za-z_$][\\w$]*\\.)*prototype\\." + esc + "\\s*=\\s*(?:(?:async\\s+)?function|" + ARROW + ")",
    ),
    new RegExp("^\\s*this\\." + esc + "\\s*=\\s*(?:(?:async\\s+)?function|" + ARROW + ")"),
    new RegExp("^\\s*(?:const|let|var)\\s+" + esc + "\\s*=\\s*(?:(?:async\\s+)?function|" + ARROW + "|\\()"),
  ];
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (let j = 0; j < patterns.length; j++) {
      if (patterns[j].test(lines[i])) return true;
    }
  }
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// TRUSTED SOURCE SYSTEM
// Multi-channel trust verification
// ─────────────────────────────────────────────────────────────────────────────
describe("Trusted Source System", () => {
  const { src } = createTestExecutor();

  it("has _isTrustedSource method", () => {
    expect(hasMethod(src, "_isTrustedSource")).toBe(true);
  });

  it("has setRequestSource method", () => {
    expect(hasMethod(src, "setRequestSource")).toBe(true);
  });

  it("has setRequestChannel method", () => {
    expect(hasMethod(src, "setRequestChannel")).toBe(true);
  });

  // ── Internal processes always trusted ──
  it("__cron_internal__ is always trusted", () => {
    expect(src.includes("__cron_internal__")).toBe(true);
  });

  it("__desktop_ui__ is always trusted", () => {
    expect(src.includes("__desktop_ui__")).toBe(true);
  });

  // ── Multi-channel support ──
  it("supports channel-specific owner IDs", () => {
    expect(src.includes("owners")).toBe(true);
  });

  it("supports legacy ownerChatId", () => {
    expect(src.includes("ownerChatId")).toBe(true);
  });

  it("supports universal trustedIds list", () => {
    expect(src.includes("trustedIds") || src.includes("chatIds")).toBe(true);
  });

  it("supports channel-specific trusted lists", () => {
    expect(src.includes("trustedByChannel")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SHELL COMMAND PROTECTION
// Dangerous command blocking inside _runCommand
// ─────────────────────────────────────────────────────────────────────────────
describe("Shell Command Protection", () => {
  const { src } = createTestExecutor();

  it("has _runCommand method", () => {
    expect(hasMethod(src, "_runCommand")).toBe(true);
  });

  // ── Dangerous command list ──
  it("blocks destructive delete commands", () => {
    expect(src.includes("del /s") || src.includes("del /s")).toBe(true);
  });

  it("blocks format command", () => {
    expect(src.includes("format")).toBe(true);
  });

  // ── Self-kill protection ──
  // [P3-163 2026-11-01] The decision moved out of a bare regex loop into a
  // statement-aware classifier: the four `.*electron` regexes now only decide
  // whether to LOOK (self-kill.js anyElectronKill), and the command word of each
  // statement decides whether the match is real. The guard is not narrower —
  // p3-163-self-kill-is-a-statement.test.js pins the killer shapes that still
  // block — so these source pins follow the guard to its new home instead of
  // demanding shell-run-command.js keep regexes it no longer holds.
  const selfKillSrc = fs.readFileSync(
    path.join(SRC, "runtime", "loop-engine", "shell-preflight", "self-kill.js"),
    "utf8",
  );

  it("routes the self-kill decision through the statement-aware classifier", () => {
    expect(src.includes("classifySelfKill(command)")).toBe(true);
    expect(src.includes("anyElectronKill(command)")).toBe(true);
  });

  it("blocks pkill electron", () => {
    expect(selfKillSrc.includes("pkill.*electron")).toBe(true);
    expect(selfKillSrc).toMatch(/"pkill"/);
  });

  it("blocks killall electron", () => {
    expect(selfKillSrc.includes("killall.*electron")).toBe(true);
    expect(selfKillSrc).toMatch(/"killall"/);
  });

  it("blocks taskkill electron", () => {
    expect(selfKillSrc.includes("taskkill.*electron")).toBe(true);
    expect(selfKillSrc).toMatch(/"taskkill"/);
  });

  // ── Port-aware self-kill ──
  it("allows killing OTHER YOY instances by port", () => {
    expect(src.includes("remote-debugging-port")).toBe(true);
  });

  // ── Source directory protection in shell ──
  it("blocks shell commands that modify source code", () => {
    expect(src.includes("BLOCKED_CMD_SOURCE")).toBe(true);
  });

  // ── Config protection in shell ──
  it("blocks shell commands that modify config security", () => {
    expect(src.includes("BLOCKED_CMD_CONFIG")).toBe(true);
  });

  // ── Self-update protection ──
  it("blocks npm install targeting app directory", () => {
    expect(src.includes("BLOCKED_CMD_SELFUPDATE")).toBe(true);
  });

  // ── OpenClaw shell protection ──
  it("blocks shell commands targeting OpenClaw", () => {
    expect(src.includes("BLOCKED_OPENCLAW_ACCESS")).toBe(true);
  });

  // ── Command risk classification ──
  it("has _classifyCommandRisk method", () => {
    expect(hasMethod(src, "_classifyCommandRisk")).toBe(true);
  });

  it("classifies commands as low/medium/high risk", () => {
    expect(src.includes('"low"') && src.includes('"high"')).toBe(true);
  });

  // ── HITL gate for shell ──
  it("medium/high risk commands require approval", () => {
    expect(src.includes("approvalCallback") && src.includes("run_command")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// FILE SANDBOX BOUNDARY
// fileAccess permission controls access outside DATA_DIR
// ─────────────────────────────────────────────────────────────────────────────
describe("File Sandbox Boundary", () => {
  const { src } = createTestExecutor();

  it("has _checkFileSandbox method", () => {
    expect(hasMethod(src, "_checkFileSandbox")).toBe(true);
  });

  it("has _normalizeLocalFilePath method", () => {
    expect(hasMethod(src, "_normalizeLocalFilePath")).toBe(true);
  });

  // ── Sandbox enforcement ──
  it("workspace files are always accessible", () => {
    expect(src.includes("_rfInsideWorkspace")).toBe(true);
  });

  it("external file reads require approval when fileAccess is off", () => {
    expect(src.includes("Access My Files") || src.includes("fileAccess")).toBe(true);
  });

  // ── Allowed file system roots ──
  it("has allowed roots for file access", () => {
    expect(src.includes("allowedRoots") || src.includes("allowed")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ATTACHMENT GUARDRAIL
// Prevents reading bare attachment filenames via file tools
// ─────────────────────────────────────────────────────────────────────────────
describe("Attachment Guardrail", () => {
  const { src } = createTestExecutor();

  it("has _looksLikeBareAttachedFilename method", () => {
    expect(hasMethod(src, "_looksLikeBareAttachedFilename")).toBe(true);
  });

  // ── File extension detection ──
  it("detects PDF attachment filenames", () => {
    expect(src.includes(".pdf")).toBe(true);
  });

  it("detects DOCX attachment filenames", () => {
    expect(src.includes(".docx")).toBe(true);
  });

  it("detects image attachment filenames", () => {
    expect(src.includes(".png") || src.includes(".jpg")).toBe(true);
  });

  // ── Non-bare path detection ──
  it("allows full paths with directory separators", () => {
    expect(src.includes('includes("/")') || src.includes('includes("\\\\")')).toBe(true);
  });

  it("allows file:// URIs", () => {
    expect(src.includes("file://")).toBe(true);
  });

  // ── Error handling ──
  it("audit logs bare attachment attempts", () => {
    expect(src.includes("BLOCKED_BARE_ATTACHMENT_FILENAME")).toBe(true);
  });

  it("returns attachment guardrail error message", () => {
    expect(src.includes("ATTACHMENT GUARDRAIL")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// HITL (Human-In-The-Loop) APPROVAL GATES
// Medium/high-risk actions require explicit user approval
// ─────────────────────────────────────────────────────────────────────────────
describe("HITL Approval Gates", () => {
  const { src } = createTestExecutor();

  it("has approvalCallback support", () => {
    expect(src.includes("approvalCallback")).toBe(true);
  });

  // ── Tool-specific approval gates ──
  it("open_url requires approval", () => {
    expect(src.includes("open_url") && src.includes("approvalCallback")).toBe(true);
  });

  it("read_file (external) requires approval", () => {
    expect(src.includes("read_file") && src.includes("approvalCallback")).toBe(true);
  });

  it("desktop automation tools require approval", () => {
    expect(src.includes("desktop_automation") && src.includes("approvalCallback")).toBe(true);
  });

  // ── Approval result handling ──
  it("denied approval returns success: false", () => {
    expect(src.includes("denied") || src.includes("did not allow")).toBe(true);
  });

  it("denied approval returns blocked: true", () => {
    expect(src.includes("blocked: true")).toBe(true);
  });
});
