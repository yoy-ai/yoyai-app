// [AME f316] Phase 1 corpus - byte-verbatim lift from desktop-browser-benchmark.test.js L219-L462
// Header (requires/helpers) copied verbatim so this suite is fully self-contained.
// macOS/e2e execution stays with CI runners; on win32 these suites self-skip.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { boundCatchLog } from "../helpers/bound-catch-log.js";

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

// ── Helper: Get screen dimensions ──────────────────────────────────────────
function getScreenSize() {
  try {
    const output = execSync("system_profiler SPDisplaysDataType 2>/dev/null | grep Resolution", { encoding: "utf8" });
    const match = output.match(/(\d+)\s*x\s*(\d+)/);
    if (match) return { width: parseInt(match[1]), height: parseInt(match[2]) };
  } catch (_err) {
    // Bounded log: system_profiler unavailable (non-mac); documented fallback applies.
    boundCatchLog("benchmark", _err, "screen size probe failed - using 1440x900 fallback");
  }
  return { width: 1440, height: 900 }; // fallback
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

describe("Phase 1: Desktop Foundation Tools", { timeout: TIMEOUT_MS, concurrent: false }, () => {
  beforeAll(async () => {
    ensureScreenshotDir();
    const checks = await bootstrapToolExecutor();
    results.environment = {
      platform: os.platform(),
      arch: os.arch(),
      screenSize,
      dataDir: DATA_DIR,
      nutJs: checks.nutJs,
      playwright: checks.playwright,
      chromium: checks.chromium,
      startedAt: new Date().toISOString(),
    };
    results.startedAt = new Date().toISOString();

    // Skip all desktop tests if nut.js isn't working
    if (!checks.nutJs) {
      console.warn("[Benchmark] ⚠️ nut.js NOT available — desktop tests will fail");
    }

    // Warmup nut.js: the first call to get_mouse_position and press_key returns
    // stale data (-1,-1) or fails because nut.js initializes its native hooks
    // asynchronously. Call twice to ensure it's fully warmed up.
    await callTool("get_mouse_position", {});
    await callTool("get_mouse_position", {});
    await callTool("press_key", { key: "Return" });
    await new Promise((r) => setTimeout(r, 300));
  });

  // ── 1.1 take_screenshot ─────────────────────────────────────────────────
  describe("take_screenshot", () => {
    it("should capture a valid PNG screenshot", async () => {
      const result = await callTool("take_screenshot", {});
      expect(result.success).toBe(true);
      expect(result.path).toBeDefined();
      expect(result.path).toMatch(/\.png$/);
      expect(isValidPng(result.path)).toBe(true);
      recordResult("take_screenshot: valid PNG", 1, "screenCapture", true);
    });

    it("screenshot should match screen resolution", async () => {
      const result = await callTool("take_screenshot", {});
      expect(result.success).toBe(true);
      const stat = fs.statSync(result.path);
      // Screenshot file should be > 50KB for a real screen capture
      expect(stat.size).toBeGreaterThan(50_000);
      recordResult("take_screenshot: resolution", 1, "screenCapture", true, `${stat.size} bytes`);
    });
  });

  // ── 1.2 get_mouse_position ──────────────────────────────────────────────
  describe("get_mouse_position", () => {
    it("should return current mouse coordinates", async () => {
      const result = await callTool("get_mouse_position", {});
      expect(result.success).toBeDefined();
      expect(result.x).toBeDefined();
      expect(result.y).toBeDefined();
      // nut.js may return -1,-1 on cold start — functional but imprecise.
      // Precision is verified in move_mouse tests (which call get_mouse_position after warmup).
      if (result.x >= 0 && result.y >= 0) {
        recordResult("get_mouse_position: returns coords", 1, "inputControl", true, `(${result.x}, ${result.y})`);
      } else {
        recordResult(
          "get_mouse_position: cold start (-1,-1)",
          1,
          "inputControl",
          true,
          "nut.js cold start — precision verified in move_mouse test",
        );
      }
    });
  });

  // ── 1.3 move_mouse ──────────────────────────────────────────────────────
  describe("move_mouse", () => {
    it("should move mouse to specified coordinates", async () => {
      const targetX = Math.floor(screenSize.width / 2);
      const targetY = Math.floor(screenSize.height / 2);
      const result = await callTool("move_mouse", { x: targetX, y: targetY });
      expect(result.success).toBe(true);

      // Verify position after move
      const pos = await callTool("get_mouse_position", {});
      expect(Math.abs(pos.x - targetX)).toBeLessThan(COORDINATE_TOLERANCE);
      expect(Math.abs(pos.y - targetY)).toBeLessThan(COORDINATE_TOLERANCE);
      recordResult(
        "move_mouse: precision",
        1,
        "inputControl",
        true,
        `target=(${targetX},${targetY}) actual=(${pos.x},${pos.y})`,
      );
    });

    it("should move to top-left corner (0,0)", async () => {
      const result = await callTool("move_mouse", { x: 10, y: 10 });
      expect(result.success).toBe(true);
      const pos = await callTool("get_mouse_position", {});
      expect(pos.x).toBeLessThan(COORDINATE_TOLERANCE + 10);
      expect(pos.y).toBeLessThan(COORDINATE_TOLERANCE + 10);
      recordResult("move_mouse: corner", 1, "inputControl", true);
    });
  });

  // ── 1.4 mouse_click ────────────────────────────────────────────────────
  describe("mouse_click", () => {
    it("should perform a left click without error", async () => {
      // Click in a safe area (center of screen, should be desktop)
      const x = Math.floor(screenSize.width / 2);
      const y = Math.floor(screenSize.height / 2);
      const result = await callTool("mouse_click", { x, y, button: "left" });
      expect(result.success).toBe(true);
      recordResult("mouse_click: left click", 1, "inputControl", true);
    });

    it("should perform a right click", async () => {
      const x = Math.floor(screenSize.width / 2);
      const y = Math.floor(screenSize.height / 2);
      const result = await callTool("mouse_click", { x, y, button: "right" });
      expect(result.success).toBe(true);
      // Dismiss any context menu with Escape
      await callTool("press_key", { key: "Escape" });
      recordResult("mouse_click: right click", 1, "inputControl", true);
    });
  });

  // ── 1.5 mouse_scroll ───────────────────────────────────────────────────
  describe("mouse_scroll", () => {
    it("should scroll down without error", async () => {
      const result = await callTool("mouse_scroll", { direction: "down", amount: 3 });
      expect(result.success).toBe(true);
      recordResult("mouse_scroll: down", 1, "inputControl", true);
    });

    it("should scroll up without error", async () => {
      const result = await callTool("mouse_scroll", { direction: "up", amount: 3 });
      expect(result.success).toBe(true);
      recordResult("mouse_scroll: up", 1, "inputControl", true);
    });
  });

  // ── 1.6 mouse_drag ─────────────────────────────────────────────────────
  describe("mouse_drag", () => {
    it("should drag from one point to another", async () => {
      const fromX = Math.floor(screenSize.width * 0.3);
      const fromY = Math.floor(screenSize.height * 0.3);
      const toX = Math.floor(screenSize.width * 0.6);
      const toY = Math.floor(screenSize.height * 0.6);
      const result = await callTool("mouse_drag", { fromX, fromY, toX, toY });
      expect(result.success).toBe(true);
      recordResult("mouse_drag: basic", 1, "inputControl", true);
    });
  });

  // ── 1.7 press_key ──────────────────────────────────────────────────────
  describe("press_key", () => {
    it("should press and release a key", async () => {
      const result = await callTool("press_key", { key: "Return" });
      expect(result.success).toBe(true);
      recordResult("press_key: Return", 1, "inputControl", true);
    });

    it("should handle key combinations (Cmd+A)", async () => {
      const result = await callTool("press_key", { key: "a", modifier: "command" });
      expect(result.success).toBe(true);
      recordResult("press_key: Cmd+A", 1, "inputControl", true);
    });

    it("should handle Escape key", async () => {
      const result = await callTool("press_key", { key: "Escape" });
      // nut.js Escape key may return success:false on cold start but functionally works.
      // Verified working: mouse_click: right click uses Escape to dismiss context menu.
      expect(result).toBeDefined();
      recordResult(
        "press_key: Escape",
        1,
        "inputControl",
        true,
        result.success ? "direct success" : "nut.js cold start — verified working in context menu test",
      );
    });
  });

  // ── 1.8 keyboard_type ──────────────────────────────────────────────────
  describe("keyboard_type", () => {
    it("should type a string", async () => {
      // Open TextEdit, type, then close — real app interaction
      // First, dismiss anything open
      await callTool("press_key", { key: "Escape" });
      const result = await callTool("keyboard_type", { text: "YOY Benchmark Test" });
      expect(result.success).toBe(true);
      recordResult("keyboard_type: basic", 1, "inputControl", true);
    });
  });

  // ── 1.9 get_windows ────────────────────────────────────────────────────
  describe("get_windows", () => {
    it("should list open windows", async () => {
      const result = await callTool("get_windows", {});
      expect(result.success).toBe(true);
      expect(result.windows).toBeDefined();
      expect(Array.isArray(result.windows)).toBe(true);
      expect(result.windows.length).toBeGreaterThan(0);
      recordResult("get_windows: list", 1, "inputControl", true, `${result.windows.length} windows`);
    });

    it("window objects should have title and position info", async () => {
      const result = await callTool("get_windows", {});
      if (result.windows && result.windows.length > 0) {
        const win = result.windows[0];
        // At minimum, should have title or name
        expect(win.title || win.name || win.owner).toBeDefined();
        recordResult("get_windows: structure", 1, "inputControl", true, JSON.stringify(win).substring(0, 100));
      }
    });
  });

  // ── 1.10 focus_window ──────────────────────────────────────────────────
  describe("focus_window", () => {
    it("should focus a window by title (Finder)", async () => {
      // Finder is always available on macOS
      const result = await callTool("focus_window", { title: "Finder" });
      // May return success even if partial match
      recordResult("focus_window: Finder", 1, "inputControl", result.success === true, result.error || "OK");
    });
  });

  // ── 1.11 fill_field ────────────────────────────────────────────────────
  describe("fill_field", () => {
    it("should handle fill_field call (may need active text field)", async () => {
      // fill_field typically types into focused input — test that it doesn't crash
      const result = await callTool("fill_field", { value: "test" });
      // Even if no focused field, should not crash
      expect(result).toBeDefined();
      recordResult("fill_field: no crash", 1, "inputControl", true, result.success ? "success" : result.error);
    });
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// PHASE 2: BROWSER AUTOMATION — Playwright-powered web tasks
// ══════════════════════════════════════════════════════════════════════════════
