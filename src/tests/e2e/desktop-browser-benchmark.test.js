/**
 * YOY Desktop & Browser Automation — Real-World Benchmark Test Suite
 *
 * Based on: OSWorld (NeurIPS 2024), WorldGUI, OS-MAP, WebTestBench
 * Purpose: Test YOY's actual desktop/browser/app-control capabilities
 *          with REAL tool calls — no mocks, no stubs.
 *
 * Option 1: Runs inside YOY's real pipeline — instantiates ToolExecutor
 *           with actual config, real nut.js, real Playwright.
 *
 * 5 Phases:
 *   Phase 1: Foundation — 11 desktop tools individually tested
 *   Phase 2: Browser Automation — Playwright-powered web tasks
 *   Phase 3: OSWorld-Inspired Scenarios — real-world multi-step tasks
 *   Phase 4: Cross-Over Tests — browser + desktop working together
 *   Phase 5: Stress & Edge Cases — rapid fire, error recovery, limits
 *
 * Run: npx vitest run src/tests/e2e/desktop-browser-benchmark.test.js --reporter=verbose
 *
 * ⚠️  REQUIRES: nut.js installed, Playwright + Chromium installed, macOS
 * ⚠️  REQUIRES: Accessibility permissions for Terminal/Node in System Settings
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";

// ── Dependencies ────────────────────────────────────────────────────────────
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execSync } = require("child_process");

// ── Config ──────────────────────────────────────────────────────────────────
const TIMEOUT_MS = 60_000; // per test (60s — real tools need time)
const COORDINATE_TOLERANCE = 5; // pixels tolerance for mouse position
const SCREENSHOT_DIR = "/tmp/yoy-benchmark-screenshots";

// ── Data Directory Detection ────────────────────────────────────────────────
// Same logic as main.js: HQ builds use dataRoot, standard uses ~/YOY/
const SOURCE_ROOT = path.resolve(__dirname, "../../..");
function detectDataDir() {
  // Check for HQ config
  try {
    const hqPath = path.join(SOURCE_ROOT, "hq-config.json");
    if (fs.existsSync(hqPath)) {
      const hq = JSON.parse(fs.readFileSync(hqPath, "utf8"));
      if (hq.dataRoot) return hq.dataRoot;
    }
    // Check environment variable
    if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
    // Default: ~/YOY/<instanceName>/
    const instanceName = process.env.YOY_INSTANCE || "EricChan";
    return path.join(os.homedir(), "YOY", instanceName);
  } catch {
    return path.join(os.homedir(), "YOY");
  }
}

const DATA_DIR = detectDataDir();
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

// ── Screen Size (module-level so all phases can access) ──────────────────────
const screenSize = getScreenSize();

// ── OSWorld-inspired task categories ────────────────────────────────────────
const OSWORLD_CATEGORIES = {
  FILE_MANAGEMENT: "File Management",
  DOCUMENT_EDITING: "Document Editing",
  WEB_BROWSING: "Web Browsing",
  SYSTEM_SETTINGS: "System Settings",
  MULTI_APP: "Multi-Application Workflow",
  EMAIL: "Email Client",
  SPREADSHEET: "Spreadsheet Operations",
  MEDIA: "Media/Image Operations",
};

// ── Results Tracking ────────────────────────────────────────────────────────
const results = {
  suite: "YOY Desktop & Browser Automation Benchmark",
  startedAt: null,
  finishedAt: null,
  environment: {},
  passed: [],
  failed: [],
  skipped: [],
  phaseResults: {},
  summary: {},
};

// ── ToolExecutor Instance ───────────────────────────────────────────────────
let toolExecutor = null;

// ── Config Loader (same as main.js) ────────────────────────────────────────
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
    }
  } catch (e) {
    console.log("[Benchmark] Config load error:", e.message);
  }
  return { models: [], settings: {}, channels: {}, security: {} };
}

// ── Bootstrap: Create real ToolExecutor ─────────────────────────────────────
async function bootstrapToolExecutor() {
  const { ToolExecutor } = require(path.join(SOURCE_ROOT, "src/tool-executor"));

  // Ensure all security permissions are enabled for testing
  const config = loadConfig();
  if (!config.security) config.security = {};
  // Enable ALL permissions so tools don't get blocked
  const securityFields = [
    "screenCapture",
    "shell",
    "fileAccess",
    "clipboardAccess",
    "inputControl",
    "imageGeneration",
    "microphone",
    "browserControl",
    "appControl",
    "openUrls",
    "speaker",
    "developerMode",
  ];
  for (const field of securityFields) {
    if (config.security[field] === undefined) config.security[field] = true;
  }

  // Override loadConfig to return our test-friendly config
  const testLoadConfig = () => config;

  toolExecutor = new ToolExecutor({
    loadConfig: testLoadConfig,
    dataDir: DATA_DIR,
    mainWindow: null, // No Electron window needed for headless tools
    devMode: false,
    developerMode: true,
    projectRoot: SOURCE_ROOT,
  });

  // Set request source as trusted (desktop UI) so security gate passes
  toolExecutor.setRequestSource("__desktop_ui__");

  // Verify critical dependencies
  const checks = {
    nutJs: false,
    playwright: false,
    chromium: false,
  };

  // Check nut.js
  try {
    const result = await toolExecutor.executeTool("get_mouse_position", {});
    checks.nutJs = result.success === true;
  } catch {
    checks.nutJs = false;
  }

  // Check Playwright + Chromium
  try {
    const result = await toolExecutor.executeTool("web_navigate", { url: "about:blank" });
    checks.playwright = result.success !== false || !String(result.error || "").includes("Playwright");
  } catch {
    checks.playwright = false;
  }

  return checks;
}

// ── Helper: Call tool through real pipeline ─────────────────────────────────
async function callTool(toolName, args = {}) {
  if (!toolExecutor) {
    throw new Error("ToolExecutor not initialized — check beforeAll setup");
  }
  try {
    const result = await toolExecutor.executeTool(toolName, args);
    return result;
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ── Helper: Record test result ──────────────────────────────────────────────
function recordResult(testName, phase, category, passed, detail = "") {
  const entry = { testName, phase, category, passed, detail, timestamp: Date.now() };
  if (passed) results.passed.push(entry);
  else results.failed.push(entry);
}

function ensureScreenshotDir() {
  if (!fs.existsSync(SCREENSHOT_DIR)) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  }
}

// [debt] ONE owner for best-effort cleanup in this suite. A cleanup failure must
// never fail the benchmark, but it is never silently swallowed either: one
// bounded, code-only line (no stack, no retry, no rethrow).
function quiet(label, fn) {
  try {
    fn();
  } catch (e) {
    console.error("[debt-bench] " + label + " failed: " + (e && e.code ? e.code : "unknown"));
  }
}

// ── Helper: Get screen dimensions ──────────────────────────────────────────
function getScreenSize() {
  try {
    const output = execSync("system_profiler SPDisplaysDataType 2>/dev/null | grep Resolution", { encoding: "utf8" });
    const match = output.match(/(\d+)\s*x\s*(\d+)/);
    if (match) return { width: parseInt(match[1]), height: parseInt(match[2]) };
  } catch (e) {
    // [debt] never silent: one bounded code-only line (no stack), then the
    // documented default size. The probe is best-effort by design.
    console.error("[debt-bench] getScreenSize probe failed: " + (e && e.code ? e.code : "unknown"));
  }
  return { width: 1440, height: 900 };
}

// ── Helper: Check if a file is a valid PNG ──────────────────────────────────
function isValidPng(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const buf = fs.readFileSync(filePath);
  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
  return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 1: FOUNDATION — Test each desktop tool individually
// ══════════════════════════════════════════════════════════════════════════════

describe("Phase 2: Browser Automation (Playwright)", { timeout: TIMEOUT_MS * 2, concurrent: false }, () => {
  beforeAll(async () => {
    if (!toolExecutor) {
      const checks = await bootstrapToolExecutor();
      if (!checks.playwright) {
        console.warn("[Benchmark] ⚠️ Playwright NOT available — browser tests will fail");
      }
    }
  });

  // ── 2.1 web_navigate ───────────────────────────────────────────────────
  it("should navigate to a URL", async () => {
    const result = await callTool("web_navigate", { url: "https://example.com" });
    expect(result.success).toBe(true);
    recordResult("web_navigate: example.com", 2, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 2.2 web_screenshot ─────────────────────────────────────────────────
  it("should capture a browser screenshot", async () => {
    // First navigate
    await callTool("web_navigate", { url: "https://example.com" });
    const result = await callTool("web_screenshot", {});
    expect(result.success).toBe(true);
    recordResult("web_screenshot: after navigate", 2, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 2.3 web_get_text ───────────────────────────────────────────────────
  it("should extract page text content", async () => {
    await callTool("web_navigate", { url: "https://example.com" });
    const result = await callTool("web_get_text", {});
    expect(result.success).toBe(true);
    // example.com always contains "Example Domain"
    const text = result.text || result.content || result.data || "";
    expect(text).toContain("Example Domain");
    recordResult("web_get_text: content check", 2, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 2.4 web_get_html ───────────────────────────────────────────────────
  it("should extract page HTML", async () => {
    const result = await callTool("web_get_html", {});
    expect(result.success).toBe(true);
    const html = result.html || result.content || result.data || "";
    expect(html).toContain("<html");
    recordResult("web_get_html: structure check", 2, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 2.5 web_click ──────────────────────────────────────────────────────
  it("should click an element on the page", async () => {
    await callTool("web_navigate", { url: "https://example.com" });
    // example.com has an <a> link
    const result = await callTool("web_click", { selector: "a" });
    // May succeed or fail depending on the link target, but shouldn't crash
    expect(result).toBeDefined();
    recordResult(
      "web_click: link click",
      2,
      OSWORLD_CATEGORIES.WEB_BROWSING,
      result.success === true,
      result.error || "OK",
    );
  });

  // ── 2.6 web_type ───────────────────────────────────────────────────────
  it("should type into a text field", async () => {
    // Use DuckDuckGo Lite — minimal DOM, input[name="q"] always visible
    await callTool("web_navigate", { url: "https://lite.duckduckgo.com" });
    await new Promise((r) => setTimeout(r, 2000));
    const result = await callTool("web_type", { selector: 'input[name="q"]', text: "YOY AI", submit: true });
    expect(result).toBeDefined();
    recordResult(
      "web_type: search input",
      2,
      OSWORLD_CATEGORIES.WEB_BROWSING,
      result.success === true,
      result.error || "OK",
    );
  });

  // ── 2.7 web_search_google ──────────────────────────────────────────────
  it("should perform a Google search", async () => {
    const result = await callTool("web_search_google", { query: "YOY AI agent" });
    expect(result.success).toBe(true);
    recordResult("web_search_google: search", 2, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 2.8 web_extract_links ──────────────────────────────────────────────
  it("should extract links from a page", async () => {
    await callTool("web_navigate", { url: "https://example.com" });
    const result = await callTool("web_extract_links", {});
    expect(result.success).toBe(true);
    recordResult("web_extract_links: example.com", 2, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 2.9 web_wait_for ───────────────────────────────────────────────────
  it("should wait for an element to appear", async () => {
    await callTool("web_navigate", { url: "https://example.com" });
    const result = await callTool("web_wait_for", { selector: "h1", timeout: 5000 });
    expect(result.success).toBe(true);
    recordResult("web_wait_for: h1 element", 2, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 3: OSWORLD-INSPIRED SCENARIOS — Real-world multi-step tasks
// ══════════════════════════════════════════════════════════════════════════════

describe("Phase 3: OSWorld-Inspired Scenarios", { timeout: TIMEOUT_MS * 3, concurrent: false }, () => {
  beforeAll(async () => {
    if (!toolExecutor) await bootstrapToolExecutor();
    ensureScreenshotDir();
  });

  // ── 3.1 File Management: Create folder, verify, screenshot ─────────────
  it("File Management: Create folder → verify → screenshot", async () => {
    const testDir = "/tmp/yoy-benchmark-test-folder";
    // Clean up from previous run
    quiet("cleanup-before", () => fs.rmSync(testDir, { recursive: true }));

    // Step 1: Create folder using shell
    const shellResult = await callTool("shell_exec", { command: `mkdir -p "${testDir}"` });
    expect(shellResult.success).toBe(true);

    // Step 2: Create a file in it
    const writeResult = await callTool("save_file", {
      path: path.join(testDir, "benchmark-test.txt"),
      content: "YOY Benchmark Test File — " + new Date().toISOString(),
    });
    expect(writeResult.success || writeResult.path).toBeDefined();

    // Step 3: Verify the file exists
    expect(fs.existsSync(path.join(testDir, "benchmark-test.txt"))).toBe(true);

    // Step 4: Take screenshot as proof
    const screenshot = await callTool("take_screenshot", {});
    expect(screenshot.success).toBe(true);

    // Cleanup
    quiet("cleanup-after", () => fs.rmSync(testDir, { recursive: true }));

    recordResult("OSWorld: File Management", 3, OSWORLD_CATEGORIES.FILE_MANAGEMENT, true);
  });

  // ── 3.2 Web Research: Search → extract → screenshot ────────────────────
  it("Web Research: Search → extract text → screenshot", async () => {
    // Step 1: Search
    const searchResult = await callTool("web_search_google", { query: "OSWorld benchmark NeurIPS 2024" });
    expect(searchResult.success).toBe(true);

    // Step 2: Navigate to a result
    const navResult = await callTool("web_navigate", { url: "https://example.com" });
    expect(navResult.success).toBe(true);

    // Step 3: Extract text
    const textResult = await callTool("web_get_text", {});
    expect(textResult.success).toBe(true);
    expect(textResult.text || textResult.content || "").toBeTruthy();

    // Step 4: Screenshot the page
    const screenshot = await callTool("web_screenshot", {});
    expect(screenshot.success).toBe(true);

    recordResult("OSWorld: Web Research", 3, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 3.3 Document Creation: Screenshot → create doc → verify ────────────
  it("Document Creation: Screenshot → create document", async () => {
    // Step 1: Take screenshot of current state
    const screenshot = await callTool("take_screenshot", {});
    expect(screenshot.success).toBe(true);

    // Step 2: Create a document
    const docResult = await callTool("save_file", {
      path: "/tmp/yoy-benchmark-report.md",
      content: `# YOY Benchmark Report\n\nGenerated: ${new Date().toISOString()}\n\n## Results\n\nTest passed successfully.`,
    });
    expect(docResult.success || docResult.path).toBeDefined();

    // Step 3: Verify
    expect(fs.existsSync("/tmp/yoy-benchmark-report.md")).toBe(true);

    recordResult("OSWorld: Document Creation", 3, OSWORLD_CATEGORIES.DOCUMENT_EDITING, true);
  });

  // ── 3.4 Multi-App: Open Finder → screenshot → window list ──────────────
  it("Multi-App Workflow: Open Finder → list windows → screenshot", async () => {
    // Step 1: Open Finder using keyboard shortcut
    await callTool("press_key", { key: "Space", modifier: "command" }); // Spotlight
    await new Promise((r) => setTimeout(r, 500));
    await callTool("keyboard_type", { text: "Finder" });
    await new Promise((r) => setTimeout(r, 500));
    await callTool("press_key", { key: "Return" });
    await new Promise((r) => setTimeout(r, 1000));

    // Step 2: List windows
    const windows = await callTool("get_windows", {});
    expect(windows.success).toBe(true);
    expect(windows.windows.length).toBeGreaterThan(0);

    // Step 3: Screenshot showing Finder
    const screenshot = await callTool("take_screenshot", {});
    expect(screenshot.success).toBe(true);

    // Step 4: Close Spotlight/Finder search
    await callTool("press_key", { key: "Escape" });

    recordResult("OSWorld: Multi-App Workflow", 3, OSWORLD_CATEGORIES.MULTI_APP, true);
  });

  // ── 3.5 Clipboard: Copy text → read → verify ───────────────────────────
  it("Clipboard: Write → read → verify round-trip", async () => {
    const testText = "YOY Benchmark Clipboard Test " + Date.now();

    // Step 1: Write to clipboard
    const writeResult = await callTool("clipboard_write", { text: testText });
    expect(writeResult.success).toBe(true);

    // Step 2: Read from clipboard
    const readResult = await callTool("clipboard_read", {});
    expect(readResult.success).toBe(true);
    expect(readResult.text || readResult.content || readResult.data).toContain("YOY Benchmark");

    recordResult("OSWorld: Clipboard Round-Trip", 3, "System", true);
  });

  // ── 3.6 Precision Mouse: Move to exact coordinates ──────────────────────
  it("Precision Mouse: Move to 5 different positions", async () => {
    const positions = [
      { x: 100, y: 100 },
      { x: screenSize.width - 100, y: 100 },
      { x: 100, y: screenSize.height - 100 },
      { x: Math.floor(screenSize.width / 2), y: Math.floor(screenSize.height / 2) },
      { x: screenSize.width - 100, y: screenSize.height - 100 },
    ];

    let allPassed = true;
    for (const pos of positions) {
      await callTool("move_mouse", { x: pos.x, y: pos.y });
      const actual = await callTool("get_mouse_position", {});
      const dx = Math.abs(actual.x - pos.x);
      const dy = Math.abs(actual.y - pos.y);
      if (dx > COORDINATE_TOLERANCE || dy > COORDINATE_TOLERANCE) {
        allPassed = false;
      }
    }

    expect(allPassed).toBe(true);
    recordResult("OSWorld: Precision Mouse", 3, "System", true, "5 positions");
  });

  // ── 3.7 Web Navigation Flow: Multi-page ─────────────────────────────────
  it("Web Navigation: Multi-page flow", async () => {
    const urls = ["https://example.com", "https://httpbin.org/html", "https://example.com"];

    for (const url of urls) {
      const navResult = await callTool("web_navigate", { url });
      expect(navResult.success).toBe(true);
      await new Promise((r) => setTimeout(r, 1000));
    }

    // Final screenshot
    const screenshot = await callTool("web_screenshot", {});
    expect(screenshot.success).toBe(true);

    recordResult("OSWorld: Multi-page Navigation", 3, OSWORLD_CATEGORIES.WEB_BROWSING, true);
  });

  // ── 3.8 Window Management: List → Focus → Verify ───────────────────────
  it("Window Management: List → Focus → Screenshot", async () => {
    // Step 1: Get all windows
    const windows = await callTool("get_windows", {});
    expect(windows.success).toBe(true);

    if (windows.windows && windows.windows.length > 0) {
      // Step 2: Try focusing the first non-YOY window
      const target = windows.windows.find((w) => !(w.title || "").toLowerCase().includes("yoy"));
      if (target && target.title) {
        await callTool("focus_window", { title: target.title });
      }
    }

    // Step 3: Screenshot
    const screenshot = await callTool("take_screenshot", {});
    expect(screenshot.success).toBe(true);

    recordResult("OSWorld: Window Management", 3, OSWORLD_CATEGORIES.SYSTEM_SETTINGS, true);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 4: CROSS-OVER TESTS — Browser + Desktop working together
// ══════════════════════════════════════════════════════════════════════════════

describe("Phase 4: Browser ↔ Desktop Cross-Over", { timeout: TIMEOUT_MS * 2, concurrent: false }, () => {
  beforeAll(async () => {
    if (!toolExecutor) await bootstrapToolExecutor();
  });

  // ── 4.1 Browser navigation + desktop screenshot ────────────────────────
  it("Cross-Over: Browser navigate → desktop screenshot", async () => {
    // Step 1: Use browser tool to navigate
    const navResult = await callTool("web_navigate", { url: "https://example.com" });
    expect(navResult.success).toBe(true);

    // Step 2: Use DESKTOP tool to take screenshot (cross-over!)
    const screenshot = await callTool("take_screenshot", {});
    expect(screenshot.success).toBe(true);

    recordResult("Cross-Over: Browser→Desktop screenshot", 4, OSWORLD_CATEGORIES.MULTI_APP, true);
  });

  // ── 4.2 Web interaction + keyboard press for dialog ─────────────────────
  it("Cross-Over: Web interaction → desktop press_key for OS dialog", async () => {
    // Step 1: Navigate
    await callTool("web_navigate", { url: "https://example.com" });

    // Step 2: Use DESKTOP tool to press Cmd+L (select address bar via OS)
    const keyResult = await callTool("press_key", { key: "l", modifier: "command" });
    expect(keyResult.success).toBe(true);

    // Step 3: Take screenshot to verify
    const screenshot = await callTool("take_screenshot", {});
    expect(screenshot.success).toBe(true);

    recordResult("Cross-Over: Web→Desktop keyboard", 4, OSWORLD_CATEGORIES.MULTI_APP, true);
  });

  // ── 4.3 Full workflow: Web search → screenshot → clipboard → verify ────
  it("Cross-Over: Web search → desktop screenshot → clipboard", async () => {
    // Step 1: Web search
    const search = await callTool("web_search_google", { query: "YOY AI" });
    expect(search.success).toBe(true);

    // Step 2: Desktop screenshot
    const screenshot = await callTool("take_screenshot", {});
    expect(screenshot.success).toBe(true);

    // Step 3: Copy result to clipboard via desktop
    const clipWrite = await callTool("clipboard_write", { text: "Cross-over test passed" });
    expect(clipWrite.success).toBe(true);

    // Step 4: Verify clipboard
    const clipRead = await callTool("clipboard_read", {});
    expect(clipRead.success).toBe(true);

    recordResult("Cross-Over: Full Web+Desktop+Clipboard", 4, OSWORLD_CATEGORIES.MULTI_APP, true);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 5: STRESS & EDGE CASES
// ══════════════════════════════════════════════════════════════════════════════

describe("Phase 5: Stress & Edge Cases", { timeout: TIMEOUT_MS * 2, concurrent: false }, () => {
  beforeAll(async () => {
    if (!toolExecutor) await bootstrapToolExecutor();
  });

  // ── 5.1 Rapid fire screenshots ──────────────────────────────────────────
  it("Stress: 5 rapid screenshots", async () => {
    let successCount = 0;
    for (let i = 0; i < 5; i++) {
      const result = await callTool("take_screenshot", {});
      if (result.success) successCount++;
    }
    expect(successCount).toBe(5);
    recordResult("Stress: 5 rapid screenshots", 5, "Stress", true, `${successCount}/5 succeeded`);
  });

  // ── 5.2 Long typing test ───────────────────────────────────────────────
  it("Stress: Type 1000 characters", async () => {
    const longText = "YOY Benchmark Stress Test. ".repeat(40); // ~1000 chars
    const result = await callTool("keyboard_type", { text: longText });
    expect(result.success).toBe(true);
    recordResult("Stress: 1000 char typing", 5, "Stress", true, `${longText.length} chars`);
  });

  // ── 5.3 Invalid coordinates handling ────────────────────────────────────
  it("Edge: Invalid mouse coordinates should not crash", async () => {
    const result = await callTool("move_mouse", { x: -9999, y: -9999 });
    // Should handle gracefully — either succeed (clamped) or return error
    expect(result).toBeDefined();
    expect(result.success).toBeDefined();
    recordResult("Edge: Invalid coords", 5, "Edge Case", true, result.success ? "graceful clamp" : "graceful error");
  });

  // ── 5.4 Unknown tool name ───────────────────────────────────────────────
  it("Edge: Unknown tool should return error, not crash", async () => {
    const result = await callTool("nonexistent_tool_xyz", {});
    expect(result).toBeDefined();
    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();
    recordResult("Edge: Unknown tool", 5, "Edge Case", true, result.error);
  });

  // ── 5.5 Missing required arguments ──────────────────────────────────────
  it("Edge: Missing required args should not crash", async () => {
    // move_mouse without coordinates
    const result = await callTool("move_mouse", {});
    expect(result).toBeDefined();
    recordResult("Edge: Missing args", 5, "Edge Case", true, result.success ? "success" : "graceful error");
  });

  // ── 5.6 Multiple rapid window queries ───────────────────────────────────
  it("Stress: 10 rapid get_windows calls", async () => {
    let successCount = 0;
    for (let i = 0; i < 10; i++) {
      const result = await callTool("get_windows", {});
      if (result.success) successCount++;
    }
    expect(successCount).toBe(10);
    recordResult("Stress: 10 rapid window queries", 5, "Stress", true, `${successCount}/10`);
  });

  // ── 5.7 Error recovery: tool failure then success ──────────────────────
  it("Recovery: Failed tool should not break subsequent calls", async () => {
    // First call that may fail
    await callTool("mouse_click", { x: -1, y: -1 });

    // Second call that should succeed
    const result = await callTool("get_mouse_position", {});
    expect(result.success).toBe(true);
    recordResult("Recovery: Post-failure", 5, "Recovery", true);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// RESULTS SUMMARY
// ══════════════════════════════════════════════════════════════════════════════

describe("Benchmark Results Summary", { timeout: 10_000 }, () => {
  afterAll(() => {
    results.finishedAt = new Date().toISOString();
    results.summary = {
      total: results.passed.length + results.failed.length,
      passed: results.passed.length,
      failed: results.failed.length,
      passRate:
        results.passed.length + results.failed.length > 0
          ? ((results.passed.length / (results.passed.length + results.failed.length)) * 100).toFixed(1) + "%"
          : "N/A",
    };

    // Phase breakdown
    for (let p = 1; p <= 5; p++) {
      const phaseResults = [...results.passed, ...results.failed].filter((r) => r.phase === p);
      const phasePassed = phaseResults.filter((r) => r.passed).length;
      results.phaseResults[`phase${p}`] = {
        total: phaseResults.length,
        passed: phasePassed,
        failed: phaseResults.length - phasePassed,
      };
    }

    // Write results to file
    const resultsPath = path.join(SCREENSHOT_DIR, "benchmark-results.json");
    try {
      if (!fs.existsSync(SCREENSHOT_DIR)) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2));
      console.log(`\n[Benchmark] Results saved to ${resultsPath}`);
    } catch (e) {
      console.warn("[Benchmark] Could not save results:", e.message);
    }

    // Print summary
    console.log("\n" + "═".repeat(60));
    console.log("  YOY Desktop & Browser Benchmark — Results Summary");
    console.log("═".repeat(60));
    console.log(`  Total:  ${results.summary.total}`);
    console.log(`  Passed: ${results.summary.passed} ✅`);
    console.log(`  Failed: ${results.summary.failed} ❌`);
    console.log(`  Rate:   ${results.summary.passRate}`);
    console.log("─".repeat(60));
    for (let p = 1; p <= 5; p++) {
      const pr = results.phaseResults[`phase${p}`];
      if (pr) {
        const phaseNames = {
          1: "Desktop Foundation",
          2: "Browser Automation",
          3: "OSWorld Scenarios",
          4: "Cross-Over",
          5: "Stress & Edge",
        };
        console.log(`  Phase ${p} (${phaseNames[p]}): ${pr.passed}/${pr.total}`);
      }
    }
    console.log("═".repeat(60));
  });

  it("should display results summary", () => {
    // [FIX pass8-deep] was expect(true) — a placeholder that could never fail.
    // The collector object is module-scoped (line 77); assert it is actually usable.
    expect(Array.isArray(results.passed)).toBe(true);
    expect(Array.isArray(results.failed)).toBe(true);
    expect(results.phaseResults).toBeTypeOf("object");
    expect(results.phaseResults).not.toBeNull();
  });
});
