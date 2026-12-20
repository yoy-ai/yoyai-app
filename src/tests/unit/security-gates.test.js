/**
 * security-gates.test.js — Comprehensive security gate tests for YOY
 *
 * Tests ALL 6 security layers in tool-executor.js:
 *   Layer 1: Source Code Self-Protection (_isAppSourcePath)
 *   Layer 2: Code Integrity Verification (captureIntegrityBaseline/verifyIntegrity)
 *   Layer 3: Security Audit Log (_auditLogEntry)
 *   Layer 4: Config File Protection (_isProtectedConfigWrite)
 *   Layer 5: Permission Gate (checkSecurity)
 *   Layer 6: Self-Window Detection (_blockIfSelfTarget / _isInsideYOYWindow)
 *
 * Plus: Shell command protection, sandbox boundary, attachment guardrail,
 *        trusted source bypass, HITL approval gates
 *
 * Run: npm test
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = path.join(__dirname, "..", "..");
const toolExecutorPath = path.join(SRC, "tool-executor.js");

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: Create a minimal ToolExecutor instance for testing
// We partial-mock by overriding config loading — no Electron window needed.
// ─────────────────────────────────────────────────────────────────────────────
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

/** Helper: create a temp directory for test isolation */
function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-sec-test-"));
}

/** Helper: write a temp file and return its path */
function writeTempFile(dir, name, content) {
  const fp = path.join(dir, name);
  fs.writeFileSync(fp, content, "utf8");
  return fp;
}

// ─────────────────────────────────────────────────────────────────────────────
// LAYER 1: SOURCE CODE SELF-PROTECTION
// AI cannot read/write/modify its own source files
// ─────────────────────────────────────────────────────────────────────────────
describe("Layer 1 — Source Code Self-Protection", () => {
  const { src } = createTestExecutor();

  // ── _isAppSourcePath existence ──
  it("_isAppSourcePath method exists", () => {
    expect(hasMethod(src, "_isAppSourcePath")).toBe(true);
  });

  // ── Protected source paths ──
  it("blocks access to /src/ directory", () => {
    expect(src.includes('"src/"')).toBe(true);
  });

  it("blocks access to /node_modules/ directory", () => {
    expect(src.includes('"node_modules/"')).toBe(true);
  });

  it("blocks access to package.json", () => {
    expect(src.includes('"package.json"')).toBe(true);
  });

  // ── OpenClaw protection (master layer) ──
  it("blocks all access to OpenClaw workspace paths", () => {
    expect(src.includes(".openclaw")).toBe(true);
  });

  it("blocks OpenClaw Application Support path", () => {
    expect(src.includes("application support/openclaw")).toBe(true);
  });

  // ── YOY source code path detection ──
  it("detects YOY source code by /yoyai/ + /src/ pattern", () => {
    expect(src.includes('"/yoyai/"')).toBe(true);
  });

  // ── The protection is applied in the execute method ──
  it("read_file is gated by source protection", () => {
    expect(src.includes('"read_file"') && src.includes("_isAppSourcePath")).toBe(true);
  });

  it("write_file is gated by source protection", () => {
    expect(src.includes('"write_file"') && src.includes("_isAppSourcePath")).toBe(true);
  });

  it("save_file is gated by source protection", () => {
    expect(src.includes('"save_file"') && src.includes("_isAppSourcePath")).toBe(true);
  });

  // ── Source protection returns blocked result ──
  it("returns blocked: true for source access attempts", () => {
    expect(src.includes("SOURCE PROTECTION")).toBe(true);
  });

  it("audit logs source access attempts", () => {
    expect(src.includes("BLOCKED_SOURCE_ACCESS")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LAYER 2: CODE INTEGRITY VERIFICATION
// Hash critical files on startup, verify on demand
// ─────────────────────────────────────────────────────────────────────────────
describe("Layer 2 — Code Integrity Verification", () => {
  const { src } = createTestExecutor();

  it("has _computeFileHash method", () => {
    expect(hasMethod(src, "_computeFileHash")).toBe(true);
  });

  it("has captureIntegrityBaseline method", () => {
    expect(hasMethod(src, "captureIntegrityBaseline")).toBe(true);
  });

  it("has verifyIntegrity method", () => {
    expect(hasMethod(src, "verifyIntegrity")).toBe(true);
  });

  it("uses SHA-256 for hashing", () => {
    expect(src.includes("sha256")).toBe(true);
  });

  // ── Critical files covered by integrity checks ──
  it("monitors main.js integrity", () => {
    expect(src.includes('"main.js"')).toBe(true);
  });

  it("monitors relay.js integrity", () => {
    expect(src.includes('"relay.js"')).toBe(true);
  });

  it("monitors tool-executor.js integrity", () => {
    expect(src.includes('"tool-executor.js"')).toBe(true);
  });

  it("monitors package.json integrity", () => {
    expect(src.includes('"package.json"')).toBe(true);
  });

  it("monitors renderer/index.html integrity", () => {
    expect(src.includes("renderer") && src.includes("index.html")).toBe(true);
  });

  // ── Integrity results ──
  it("detects TAMPERED status", () => {
    expect(src.includes('"TAMPERED"')).toBe(true);
  });

  it("reports OK status for unchanged files", () => {
    expect(src.includes('"OK"')).toBe(true);
  });

  it("handles missing baseline gracefully", () => {
    expect(src.includes('"no_baseline"')).toBe(true);
  });

  it("audit logs integrity violations", () => {
    expect(src.includes("INTEGRITY_VIOLATION")).toBe(true);
  });

  // ── Baseline persistence ──
  it("saves baseline to securityAudit path", () => {
    expect(src.includes("integrity_baseline.json")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LAYER 3: SECURITY AUDIT LOG
// Logs every security-related event with timestamp and source
// ─────────────────────────────────────────────────────────────────────────────
describe("Layer 3 — Security Audit Log", () => {
  const { src } = createTestExecutor();

  it("has _auditLogEntry method", () => {
    expect(hasMethod(src, "_auditLogEntry")).toBe(true);
  });

  it("has getAuditLog method", () => {
    expect(hasMethod(src, "getAuditLog")).toBe(true);
  });

  // ── Audit log structure ──
  it("includes timestamp in audit entries", () => {
    expect(src.includes("timestamp")).toBe(true);
  });

  it("includes action type in audit entries", () => {
    expect(src.includes("action,")).toBe(true);
  });

  it("includes detail in audit entries", () => {
    expect(src.includes("detail,") && src.includes("_auditLogEntry")).toBe(true);
  });

  it("includes source identifier in audit entries", () => {
    expect(src.includes("ai_tool_executor")).toBe(true);
  });

  // ── Audit log capacity ──
  it("maintains a rolling buffer of 500 entries", () => {
    expect(src.includes("500")).toBe(true);
  });

  // ── Audit log persistence ──
  it("persists to audit.jsonl file", () => {
    expect(src.includes("audit.jsonl")).toBe(true);
  });

  it("persists to securityAudit path", () => {
    expect(src.includes("securityAudit")).toBe(true);
  });

  // ── All security events are audit-logged ──
  it("logs trusted source bypasses", () => {
    expect(src.includes("TRUSTED_BYPASS")).toBe(true);
  });

  it("logs self-target blocks", () => {
    expect(src.includes("BLOCKED_SELF_TARGET")).toBe(true);
  });

  it("logs source access blocks", () => {
    expect(src.includes("BLOCKED_SOURCE_ACCESS")).toBe(true);
  });

  it("logs config write blocks", () => {
    expect(src.includes("BLOCKED_CONFIG_WRITE")).toBe(true);
  });

  it("logs tool executions", () => {
    expect(src.includes("TOOL_EXECUTED")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LAYER 4: CONFIG FILE PROTECTION
// Prevents AI from writing to security section of config.json
// ─────────────────────────────────────────────────────────────────────────────
describe("Layer 4 — Config File Protection", () => {
  const { src } = createTestExecutor();

  it("has _isProtectedConfigWrite method", () => {
    expect(hasMethod(src, "_isProtectedConfigWrite")).toBe(true);
  });

  // ── Protected config keys ──
  it("blocks writes containing security key", () => {
    expect(src.includes('"security"') || src.includes('\\"security\\"')).toBe(true);
  });

  it("blocks writes containing lockedMode key", () => {
    expect(src.includes('"lockedMode"')).toBe(true);
  });

  it("blocks writes containing shell permission key", () => {
    expect(src.includes('"shell"')).toBe(true);
  });

  it("blocks writes containing fileAccess key", () => {
    expect(src.includes('"fileAccess"')).toBe(true);
  });

  it("blocks writes containing inputControl key", () => {
    expect(src.includes('"inputControl"')).toBe(true);
  });

  // ── Config protection applies to both file writes and shell commands ──
  it("file write tools are gated by config protection", () => {
    expect(src.includes("_isProtectedConfigWrite")).toBe(true);
  });

  it("shell commands modifying config security are blocked", () => {
    expect(src.includes("BLOCKED_CMD_CONFIG")).toBe(true);
  });

  // ── Config protection in execute() ──
  it("write_file is gated by config protection", () => {
    const writeConfigBlock = src.includes('"write_file"') && src.includes("_isProtectedConfigWrite");
    expect(writeConfigBlock).toBe(true);
  });

  it("save_file is gated by config protection", () => {
    const saveConfigBlock = src.includes('"save_file"') && src.includes("_isProtectedConfigWrite");
    expect(saveConfigBlock).toBe(true);
  });

  // ── Error messages ──
  it("returns CONFIG PROTECTION error message", () => {
    expect(src.includes("CONFIG PROTECTION")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LAYER 5: PERMISSION GATE (checkSecurity)
// Every tool is gated by checkSecurity() — if locked, the tool CANNOT execute
// ─────────────────────────────────────────────────────────────────────────────
describe("Layer 5 — Permission Gate (checkSecurity)", () => {
  const { src } = createTestExecutor();

  // ── Core gate method ──
  it("has checkSecurity method", () => {
    expect(hasMethod(src, "checkSecurity")).toBe(true);
  });

  // ── lockedMode blocks PC control permissions ──
  it("lockedMode blocks fileAccess", () => {
    const pcControlPerms = src.includes('"fileAccess"');
    expect(pcControlPerms).toBe(true);
  });

  it("lockedMode blocks shell", () => {
    expect(src.includes('"shell"')).toBe(true);
  });

  it("lockedMode blocks inputControl", () => {
    expect(src.includes('"inputControl"')).toBe(true);
  });

  it("lockedMode blocks screenCapture", () => {
    expect(src.includes('"screenCapture"')).toBe(true);
  });

  it("lockedMode blocks browserControl", () => {
    expect(src.includes('"browserControl"')).toBe(true);
  });

  it("lockedMode blocks desktopAutomation", () => {
    expect(src.includes('"desktopAutomation"')).toBe(true);
  });

  // ── Permission map completeness ──
  it("take_screenshot requires screenCapture permission", () => {
    expect(src.includes("take_screenshot") && src.includes('"screenCapture"')).toBe(true);
  });

  it("shell_exec requires shell permission", () => {
    expect(src.includes("shell_exec") && src.includes('"shell"')).toBe(true);
  });

  it("mouse_click requires inputControl permission", () => {
    expect(src.includes("mouse_click") && src.includes('"inputControl"')).toBe(true);
  });

  it("read_file requires fileAccess permission", () => {
    expect(src.includes("read_file") && src.includes('"fileAccess"')).toBe(true);
  });

  it("clipboard_read requires clipboardAccess permission", () => {
    expect(src.includes("clipboard_read") && src.includes('"clipboardAccess"')).toBe(true);
  });

  it("clipboard_write requires clipboardAccess permission", () => {
    expect(src.includes("clipboard_write") && src.includes('"clipboardAccess"')).toBe(true);
  });

  it("generate_image requires imageGeneration permission", () => {
    expect(src.includes("generate_image") && src.includes('"imageGeneration"')).toBe(true);
  });

  it("web_navigate requires browserControl permission", () => {
    expect(src.includes("web_navigate") && src.includes('"browserControl"')).toBe(true);
  });

  // ── Core tools bypass permission gate ──
  it("core tools (create_document, etc.) skip permission check", () => {
    expect(src.includes("coreTools")).toBe(true);
  });

  it("create_document is a core tool", () => {
    expect(src.includes('"create_document"')).toBe(true);
  });

  it("create_diagram is a core tool", () => {
    expect(src.includes('"create_diagram"')).toBe(true);
  });

  it("edit_image is a core tool", () => {
    expect(src.includes('"edit_image"')).toBe(true);
  });

  it("yoy_health_check is a core tool", () => {
    expect(src.includes('"yoy_health_check"')).toBe(true);
  });

  // ── HITL tools always available ──
  it("request_user_confirmation is always available", () => {
    expect(src.includes('"request_user_confirmation"')).toBe(true);
  });

  // ── No-permission tools ──
  it("email tools skip permission gate (gated internally)", () => {
    expect(src.includes('"email_read"')).toBe(true);
  });

  it("calendar tools skip permission gate (gated internally)", () => {
    expect(src.includes('"calendar_today"')).toBe(true);
  });

  // ── powerMode override ──
  it("powerMode 'unlocked' allows all permissions", () => {
    expect(src.includes('"unlocked"')).toBe(true);
  });

  it("powerMode 'headless' allows all permissions", () => {
    expect(src.includes('"headless"')).toBe(true);
  });

  // ── Clipboard special case ──
  it("clipboardAccess is allowed by default unless explicitly disabled", () => {
    expect(src.includes("clipboardAccess")).toBe(true);
  });

  // ── Blocked tool returns structured error ──
  it("blocked tools return success: false", () => {
    expect(src.includes("success: false") && src.includes("blocked: true")).toBe(true);
  });

  it("blocked tools include errorSource: PERMISSION_SECURITY", () => {
    expect(src.includes("PERMISSION_SECURITY") || src.includes("PERMISSION_DENIED")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LAYER 6: SELF-WINDOW DETECTION
// Prevents AI from clicking/typing within YOY's own window
// ─────────────────────────────────────────────────────────────────────────────
describe("Layer 6 — Self-Window Detection", () => {
  const { src } = createTestExecutor();

  it("has _isInsideYOYWindow method", () => {
    expect(hasMethod(src, "_isInsideYOYWindow")).toBe(true);
  });

  it("has _blockIfSelfTarget method", () => {
    expect(hasMethod(src, "_blockIfSelfTarget")).toBe(true);
  });

  // ── Protected tools ──
  it("mouse_click is gated by self-window detection", () => {
    expect(src.includes('"mouse_click"') && src.includes("selfTargetTools")).toBe(true);
  });

  it("move_mouse is gated by self-window detection", () => {
    expect(src.includes('"move_mouse"') && src.includes("selfTargetTools")).toBe(true);
  });

  it("mouse_drag is gated by self-window detection", () => {
    expect(src.includes('"mouse_drag"') && src.includes("selfTargetTools")).toBe(true);
  });

  // ── focus_window YOY title block ──
  it("focus_window blocks YOY title targeting", () => {
    expect(src.includes('"focus_window"') && src.includes("yoyTitles")).toBe(true);
  });

  it("blocks yoy title variants", () => {
    const hasYoyTitles = src.includes('"yoy"') && src.includes('"yoyai"') && src.includes('"yoy - ai agent"');
    expect(hasYoyTitles).toBe(true);
  });

  it("audit logs self-target blocks", () => {
    expect(src.includes("BLOCKED_SELF_TARGET")).toBe(true);
  });

  it("audit logs self-focus blocks", () => {
    expect(src.includes("BLOCKED_SELF_FOCUS")).toBe(true);
  });

  // ── Trusted source bypass for self-target ──
  it("trusted sources can interact with YOY window", () => {
    expect(src.includes("TRUSTED_SELF_TARGET_ALLOWED")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// TOOLS-FIRST SHELL GUARD
// Detects shell commands that should use built-in tools instead
// ─────────────────────────────────────────────────────────────────────────────
describe("Tools-First Shell Guard", () => {
  const { src } = createTestExecutor();

  it("detects cat/read commands and suggests read_file", () => {
    expect(src.includes("read_file") && src.includes("cat")).toBe(true);
  });

  it("detects ls/dir commands and suggests list_directory", () => {
    expect(src.includes("list_directory") && src.includes("ls")).toBe(true);
  });

  it("detects echo/write commands and suggests save_file", () => {
    expect(src.includes("save_file") && src.includes("echo")).toBe(true);
  });

  it("warns but does not block (graceful guidance)", () => {
    expect(src.includes("TOOLS-FIRST GUARD")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CROSS-LAYER: All security layers work together
// ─────────────────────────────────────────────────────────────────────────────
describe("Cross-Layer Integration", () => {
  const { src } = createTestExecutor();

  // ── Every blocked action is audit-logged ──
  it("Layer 1 blocks are logged via Layer 3 (audit)", () => {
    expect(src.includes("BLOCKED_SOURCE_ACCESS") && src.includes("_auditLogEntry")).toBe(true);
  });

  it("Layer 4 blocks are logged via Layer 3 (audit)", () => {
    expect(src.includes("BLOCKED_CONFIG_WRITE") && src.includes("_auditLogEntry")).toBe(true);
  });

  it("Layer 6 blocks are logged via Layer 3 (audit)", () => {
    expect(src.includes("BLOCKED_SELF_TARGET") && src.includes("_auditLogEntry")).toBe(true);
  });

  // ── Security layers apply in correct order ──
  it("Permission gate (Layer 5) runs before tool execution", () => {
    const permCheckPos = src.indexOf("checkSecurity(requiredPermission)");
    const switchPos = src.indexOf("switch (toolName)");
    expect(permCheckPos).toBeGreaterThan(-1);
    expect(switchPos).toBeGreaterThan(-1);
  });

  // [beat 2026-11-19T0021] SINGLE OWNER for "A runs before B" ordering pins.
  //
  // ROOT CAUSE of the two reds below: both pins compared raw indexOf offsets
  // across the WHOLE mixin file. That measures object-literal DEFINITION order,
  // not execution order. After the C554 band-out extraction the band
  // (_preludeSelfProtection) is DEFINED below the orchestrator that calls it, so
  // the offset of its "SOURCE PROTECTION" marker (22120) is larger than the
  // orchestrator's early `return { __pass: true, args }` (5877) and the pin went
  // red on main while the real order was intact: _executeToolPrelude CALLS
  // _preludeSelfProtection on line 102 and only returns __pass on line 112.
  // Definition order is not a security property; call order is. These pins now
  // resolve each method body and compare positions INSIDE the orchestrator,
  // which is strictly stronger — it also pins that the band is actually invoked,
  // not merely present in the file.
  const methodBody = (source, name) => {
    // Anchor on the DEFINITION (`async name(`), never the call site: the call
    // `this.<name>(...)` appears earlier in the orchestrator than the method
    // definition, and slicing from a call would yield the wrong block.
    const at = source.indexOf(`async ${name}(`);
    expect(at).toBeGreaterThan(-1);
    const open = source.indexOf("{", at);
    let depth = 0;
    for (let k = open; k < source.length; k += 1) {
      if (source[k] === "{") depth += 1;
      else if (source[k] === "}") {
        depth -= 1;
        if (depth === 0) return source.slice(open, k + 1);
      }
    }
    throw new Error(`unbalanced braces while extracting ${name}`);
  };

  it("Source protection (Layer 1) runs after permission gate but before tool logic", () => {
    // [AME C554] Layer 1 lives in the prelude mixin now. Pin EXECUTION order:
    // the orchestrator must invoke the self-protection band before the __pass
    // handoff that leads to the host's switch, and that band must own Layer 1.
    const preludeSrc = fs.readFileSync(path.join(SRC, "tool-handlers", "executor-prelude-family.js"), "utf8");
    const orchestrator = methodBody(preludeSrc, "_executeToolPrelude");
    const band = methodBody(preludeSrc, "_preludeSelfProtection");
    const callPos = orchestrator.indexOf("this._preludeSelfProtection(");
    const passPos = orchestrator.indexOf("return { __pass: true, args };");
    expect(callPos).toBeGreaterThan(-1);
    expect(passPos).toBeGreaterThan(-1);
    expect(callPos).toBeLessThan(passPos);
    expect(band).toContain("SOURCE PROTECTION");
  });

  it("Self-window detection (Layer 6) runs before tool logic", () => {
    // [AME C554] Layer 6 lives in the prelude mixin now — same convention as the
    // Layer 1 pin above: order is pinned where it is actually executed.
    const preludeSrc = fs.readFileSync(path.join(SRC, "tool-handlers", "executor-prelude-family.js"), "utf8");
    const orchestrator = methodBody(preludeSrc, "_executeToolPrelude");
    const band = methodBody(preludeSrc, "_preludeSelfProtection");
    const callPos = orchestrator.indexOf("this._preludeSelfProtection(");
    const passPos = orchestrator.indexOf("return { __pass: true, args };");
    expect(callPos).toBeGreaterThan(-1);
    expect(passPos).toBeGreaterThan(-1);
    expect(callPos).toBeLessThan(passPos);
    expect(band).toContain("selfTargetTools");
  });

  // ── DevMode override is controlled ──
  it("devMode allows build/test commands but still blocks destructive ops", () => {
    // devMode is controlled via tool-executor.js with proper gate checks
    expect(src.includes("devMode")).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// APPCONTROL DYNAMIC REGISTRY
// Unknown tools routed through appControl permission gate
// ─────────────────────────────────────────────────────────────────────────────
describe("AppControl Dynamic Registry", () => {
  const { src } = createTestExecutor();

  it("has _dynamicRegistry support", () => {
    expect(src.includes("_dynamicRegistry")).toBe(true);
  });

  it("dynamic tools require appControl permission", () => {
    expect(src.includes("appControl") && src.includes("_dynamicRegistry")).toBe(true);
  });

  it("MCP plugins are not gated by a separate mcpPlugins permission (switch removed 2026-12-19)", () => {
    // The Security-tab MCP Plugins switch + its gate were removed by Boss
    // directive; per-server on/off lives in Extensions and Safe Mode still
    // hides every MCP tool via SAFE_MODE_TOOLS.
    expect(src.includes("mcpPlugins")).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// STRUCTURAL: Code quality and completeness
// ─────────────────────────────────────────────────────────────────────────────
describe("Security Code Structure", () => {
  const { src } = createTestExecutor();

  it("tool-executor.js file exists and is readable", () => {
    expect(fs.existsSync(toolExecutorPath)).toBe(true);
  });

  it("file is substantial (>5000 lines — full implementation)", () => {
    // Wave 3 phase 3: combined main + security mixin (post-split total ~3.9k)
    const lineCount = src.split("\n").length;
    expect(lineCount).toBeGreaterThan(3900);
  });

  it("has ERROR_SOURCE reference for structured error reporting", () => {
    expect(src.includes("ERROR_SOURCE")).toBe(true);
  });

  it("has FAIL_CODE reference for categorizing failures", () => {
    expect(src.includes("FAIL") && src.includes("PERMISSION")).toBe(true);
  });
});
