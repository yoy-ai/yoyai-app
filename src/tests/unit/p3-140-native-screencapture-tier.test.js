/**
 * p3-140-native-screencapture-tier.test.js — [P3-140 2026-10-31]
 *
 * The live failure this pins (Brian + DavidParker, MacBook, 2026-10-31):
 *
 *   04:21:21Z take_screenshot {"app":"Preview"}
 *   08:17:41Z perceive        (Stripe dashboard)
 *   09:20:03Z take_screenshot {"app":"Google Chrome"}
 *   09:20:42Z perceive        (Supabase sign-in)
 *   09:23:43Z take_screenshot {"app":"Google Chrome"}
 *
 * Every one: "ZERO capturable displays … 4-5 capturable window(s) DO exist, so
 * this is NOT a permission problem: the display is asleep, the Mac is locked …
 * `caffeinate -u -t 5`, then retry this same call." Brian retried three times in
 * three minutes and stayed blind.
 *
 * Ground truth measured on the same machine right after, Electron 34.4.0:
 *   screen sources                    0
 *   window sources                    5, every thumbnail 0x0 / 0 bytes
 *   getMediaAccessStatus("screen")    "granted"
 *   /usr/sbin/screencapture -x -t png 3420x2214 RGBA PNG, 141 KB
 *
 * So the permission was granted, the display was awake, the window list proves
 * nothing (it enumerates with empty thumbnails while capture is dead), and the
 * OS could still capture. A tier that does not depend on Electron restores the
 * capability; "success" must mean a real PNG on disk, never exit code 0.
 */
import { describe, it, expect, afterEach } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");
const Module = require("module");

const {
  captureWithScreencapture,
  inspectPng,
  MIN_USABLE_BYTES,
} = require("../../tool-handlers/screencapture-native.js");
const {
  applyScreenshotDevMixin,
} = require("../../tool-handlers/screenshot-dev-tools.js");

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function fakePng(width, height, padTo) {
  const head = Buffer.alloc(33);
  PNG_MAGIC.copy(head, 0);
  head.writeUInt32BE(13, 8); // IHDR length
  head.write("IHDR", 12, "ascii");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  const size = Math.max(padTo || MIN_USABLE_BYTES + 512, 34);
  const buf = Buffer.alloc(size);
  head.copy(buf, 0);
  return buf;
}

function tmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-140-"));
  return path.join(dir, name || "shot.png");
}

function mkHost(overrides = {}) {
  class Host {}
  applyScreenshotDevMixin(Host);
  const h = new Host();
  h.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-140-host-"));
  h.__nut = { load: () => false };
  h.notifications = [];
  h._notifyFileSaved = async (p) => {
    h.notifications.push(p);
  };
  Object.assign(h, overrides);
  return h;
}

// Swap `require("electron")` for a controlled stub (the real module is not
// loadable in a node test run, and the failure shape we need IS "what does the
// tool do when desktopCapturer hands back nothing").
let _restore = null;
function stubElectron(fake) {
  const orig = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return fake;
    return orig.call(this, request, parent, isMain);
  };
  _restore = () => {
    Module._load = orig;
  };
}
afterEach(() => {
  if (_restore) {
    _restore();
    _restore = null;
  }
});

describe("P3-140 inspectPng: a frame is real or it is not", () => {
  it("zero bytes is a refused frame, not a screenshot", () => {
    const p = tmpFile("empty.png");
    fs.writeFileSync(p, Buffer.alloc(0));
    const r = inspectPng(p);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/0 bytes/);
  });

  it("a file under the usable floor is rejected with its size", () => {
    const p = tmpFile("tiny.png");
    fs.writeFileSync(p, fakePng(10, 10, 200));
    const r = inspectPng(p);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/only 200 bytes/);
  });

  it("a big non-PNG is rejected by magic, not by size", () => {
    const p = tmpFile("nope.png");
    fs.writeFileSync(p, Buffer.alloc(4096, 7));
    const r = inspectPng(p);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/not a PNG/);
  });

  it("a real PNG reports bytes and dimensions", () => {
    const p = tmpFile("good.png");
    fs.writeFileSync(p, fakePng(3420, 2214));
    const r = inspectPng(p);
    expect(r.ok).toBe(true);
    expect(r.width).toBe(3420);
    expect(r.height).toBe(2214);
    expect(r.bytes).toBeGreaterThan(MIN_USABLE_BYTES);
  });

  it("a missing file is unreadable, never silently ok", () => {
    const r = inspectPng(tmpFile("absent.png"));
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/unreadable/);
  });
});

describe("P3-140 captureWithScreencapture: exit 0 is not success", () => {
  it("is macOS-only and says which host it refused", async () => {
    const r = await captureWithScreencapture({ destPath: tmpFile(), platform: "linux" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/macOS-only \(this host is linux\)/);
  });

  it("needs a destination path", async () => {
    const r = await captureWithScreencapture({ platform: "darwin" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/destination path/);
  });

  it("a non-zero exit relays the binary's own stderr", async () => {
    const r = await captureWithScreencapture({
      destPath: tmpFile(),
      platform: "darwin",
      runner: async () => ({ ok: false, code: 1, killed: false, stderr: "screencapture: no session", stdout: "" }),
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/failed \(exit 1\)/);
    expect(r.error).toMatch(/no session/);
  });

  it("a killed process is reported as a timeout, not as a capture", async () => {
    const r = await captureWithScreencapture({
      destPath: tmpFile(),
      platform: "darwin",
      timeoutMs: 1234,
      runner: async () => ({ ok: false, code: -1, killed: true, stderr: "", stdout: "" }),
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/killed after 1234 ms/);
  });

  it("exit 0 with no file is a failure (the silent-empty-capture trap)", async () => {
    const r = await captureWithScreencapture({
      destPath: tmpFile(),
      platform: "darwin",
      runner: async () => ({ ok: true, code: 0, killed: false, stderr: "", stdout: "" }),
    });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/exited 0 but left no usable frame/);
  });

  it("a stale frame from an earlier attempt is never returned", async () => {
    const dest = tmpFile("stale.png");
    fs.writeFileSync(dest, fakePng(100, 100));
    const r = await captureWithScreencapture({
      destPath: dest,
      platform: "darwin",
      runner: async () => ({ ok: true, code: 0, killed: false, stderr: "", stdout: "" }),
    });
    expect(r.success).toBe(false);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("a valid frame becomes success with via/dimensions", async () => {
    const dest = tmpFile();
    const r = await captureWithScreencapture({
      destPath: dest,
      platform: "darwin",
      runner: async () => {
        fs.writeFileSync(dest, fakePng(3420, 2214));
        return { ok: true, code: 0, killed: false, stderr: "", stdout: "" };
      },
    });
    expect(r.success).toBe(true);
    expect(r.via).toBe("screencapture");
    expect(r.width).toBe(3420);
    expect(r.height).toBe(2214);
    expect(r.path).toBe(dest);
  });

  it.runIf(process.platform === "darwin")(
    "the real binary on this host produces a full-resolution PNG",
    async (ctx) => {
      const dest = tmpFile("real.png");
      const r = await captureWithScreencapture({ destPath: dest, platform: "darwin" });
      if (!r.success) {
        // A locked/headless machine legitimately has no frame; that is not a
        // regression in this tier, and the failure text proves it said so.
        expect(String(r.error)).toMatch(/screencapture -x`|no usable frame/);
        ctx.skip();
        return;
      }
      expect(r.via).toBe("screencapture");
      expect(r.width).toBeGreaterThan(200);
      expect(r.height).toBeGreaterThan(200);
      expect(fs.statSync(dest).size).toBe(r.bytes);
    },
  );
});

describe("P3-140 wiring: the OS tier runs before the agent is told it is blind", () => {
  const emptyElectron = (status = "granted") => ({
    desktopCapturer: { getSources: async () => [] },
    systemPreferences: { getMediaAccessStatus: () => status },
    screen: { getPrimaryDisplay: () => ({ size: { width: 1710, height: 1107 }, scaleFactor: 2 }) },
  });

  it("take_screenshot falls through to the native tier and reports success", async () => {
    stubElectron(emptyElectron());
    const h = mkHost();
    h._nativeTierAllowed = () => true;
    h._nativeScreenCapture = async (dest) => {
      fs.writeFileSync(dest, fakePng(3420, 2214));
      return { success: true, path: dest, via: "screencapture", bytes: 4096, width: 3420, height: 2214 };
    };
    const r = await h._doTakeScreenshot({});
    expect(r.success).toBe(true);
    expect(r.via).toBe("screencapture");
    expect(fs.existsSync(r.path)).toBe(true);
    // [re-pin 2026-11-19] 78496af15 "stop auto-posting every screenshot into the chatroom" made silence the
    // contract: a successful capture is the agent's internal artifact and must NOT auto-post. Asserting zero is what
    // catches a regression back to chat spam — the old pin asserted the opposite.
    expect(h.notifications).toHaveLength(0);
  });

  it("captureFullNative falls through to the native tier too (region/zoom path)", async () => {
    stubElectron(emptyElectron());
    const h = mkHost();
    h._nativeTierAllowed = () => true;
    h._nativeScreenCapture = async (dest) => {
      fs.writeFileSync(dest, fakePng(3420, 2214));
      return { success: true, path: dest, via: "screencapture" };
    };
    const dest = tmpFile("full.png");
    const r = await h._captureFullNative(dest);
    expect(r.success).toBe(true);
    expect(r.via).toBe("screencapture");
  });

  it("watch_screen frames use the native tier and stay silent", async () => {
    stubElectron(emptyElectron());
    const h = mkHost();
    h._nativeTierAllowed = () => true;
    h._nativeScreenCapture = async (dest) => {
      fs.writeFileSync(dest, fakePng(1280, 800));
      return { success: true, path: dest, via: "screencapture" };
    };
    const r = await h._captureScreenFrameSilent(tmpFile("frame.png"));
    expect(r.success).toBe(true);
    expect(r.via).toBe("screencapture");
    expect(h.notifications).toHaveLength(0); // silent by contract
  });

  it("when every tier fails the message names the MEASURED permission, not a guess", async () => {
    stubElectron(emptyElectron("granted"));
    const h = mkHost();
    h._nativeTierAllowed = () => true;
    h._nativeScreenCapture = async () => ({
      success: false,
      error: "`screencapture -x` exited 0 but left no usable frame — the capture file is 0 bytes",
    });
    const r = await h._doTakeScreenshot({});
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Screen Recording = granted/);
    expect(r.error).toMatch(/capture pipeline is dead/);
    expect(r.error).toMatch(/fallback was tried/);
    expect(r.error).not.toMatch(/caffeinate/);
  });

  it("outside Electron no tier is attempted — a test run never grabs the screen", async () => {
    const h = mkHost();
    expect(h._nativeTierAllowed()).toBe(false);
    const r = await h._nativeScreenCapture(tmpFile("never.png"));
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/not running under Electron/);
  });
});
