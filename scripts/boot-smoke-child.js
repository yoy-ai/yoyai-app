#!/usr/bin/env node
/**
 * YOY AI — BOOT SMOKE child (run by scripts/boot-smoke.js via fork)
 * ====================================================================
 * Loads every file of the boot closure deepest-first on plain node with:
 *   - `electron` replaced by a deep stub (never loads the real binary)
 *   - HOME/TMPDIR redirected to a scratch dir (no real user dirs touched)
 *   - external deps that fail to load on plain node -> stubbed + WARN
 *     (environment limitation, not a repo bug; every stub is reported)
 *   - heavy subsystem spawns (child_process) + network (fetch) suppressed
 *     and counted — a boot smoke verifies module-LOAD integrity, not
 *     service availability. Real boot HAS models present; this env does
 *     not, and letting Kokoro/embedder spawn would download 100s of MB.
 *   - in-repo relative requires are ALWAYS real — a module-scope throw
 *     (TDZ / missing import / closure TypeError) or a hang is the FAIL
 *     signal this whole smoke exists to catch.
 * Two passes, in ONE child, ordering deliberate:
 *   Pass 1 — main-process graph (NO window global: main files that branch
 *            on `typeof window` must take the main branch).
 *   Pass 2 — browser-context seeds (preload scripts) with window/document/
 *            navigator stubs installed AFTER pass 1, mirroring Electron.
 * Prints `SMOKE-MARK <file>` to stderr before each require so a timeout
 * attributes the hang to the exact module.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const util = require("util");
const Module = require("module");
const cp = require("child_process");

const ROOT = process.env.YOY_SMOKE_ROOT;
const SMOKE_HOME = process.env.YOY_SMOKE_HOME;
process.env.HOME = SMOKE_HOME;
process.env.TMPDIR = SMOKE_HOME;
if (process.env.APPDATA) process.env.APPDATA = path.join(SMOKE_HOME, "appdata");

// ---------- deep stub ----------
function deepStub(label) {
  const fn = function () {
    return deepStub(`${label}()`);
  };
  return new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => label;
      if (k === "toString") return () => label;
      if (k === "valueOf") return () => 0;
      if (k === Symbol.toStringTag) return "Stub";
      if (k === util.inspect.custom) return () => `[stub ${label}]`;
      if (k === "then") return undefined; // never a thenable
      if (k === "catch" || k === "finally") return undefined;
      if (k === "prototype") return t.prototype;
      return deepStub(`${label}.${String(k)}`);
    },
    apply() {
      return deepStub(`${label}()`);
    },
    construct() {
      return deepStub(`new ${label}`);
    },
    has() {
      return true;
    },
    set() {
      return true;
    },
  });
}

// ---------- electron stub: sane primitives where boot code needs them ----------
const appBase = {
  getPath: (p) => path.join(SMOKE_HOME, "userData", String(p)),
  getName: () => "yoyai-boot-smoke",
  getVersion: () => "1.6.0-smoke",
  isReady: () => true,
  whenReady: () => Promise.resolve(),
  getLocale: () => "en-US",
  getSystemLocale: () => "en-US",
  getAppMetrics: () => [],
  commandLine: { appendSwitch: () => {}, appendArgument: () => {} },
  isPackaged: false,
};
const appStub = new Proxy(appBase, {
  get(t, k) {
    if (k in t) return t[k];
    return deepStub(`app.${String(k)}`); // setName, setAppUserModelId, on, ...
  },
  set() {
    return true;
  },
});
const electronStub = new Proxy(
  {},
  {
    get(t, k) {
      const key = String(k);
      if (key === "app") return appStub;
      if (key === "ipcMain" || key === "ipcRenderer") {
        const h = { on: () => h, handle: () => h, removeHandler: () => h, once: () => h, removeAllListeners: () => h };
        return h;
      }
      if (key === "contextBridge") return { exposeInMainWorld: () => {} };
      return deepStub(`electron.${key}`);
    },
  },
);

// ---------- side-effect suppression (nothing silent — all counted) ----------
const suppressed = { spawns: 0, fetches: 0 };
for (const m of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
  cp[m] = function () {
    suppressed.spawns++;
    return m.endsWith("Sync")
      ? { status: 0, stdout: "", stderr: "[boot-smoke] spawn suppressed" }
      : deepStub(`cp.${m}()`);
  };
}
globalThis.fetch = function smokeFetch() {
  suppressed.fetches++;
  return Promise.reject(new Error("boot-smoke: network disabled (fail-fast)"));
};

// ---------- module loading policy ----------
const realLoad = Module._load;
const stubbedExternals = [];
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") return electronStub;
  if (!request.startsWith(".") && !path.isAbsolute(request)) {
    try {
      return realLoad.call(this, request, parent, isMain);
    } catch (e) {
      stubbedExternals.push({
        module: request.split("/")[0],
        error: String(e && e.message ? e.message : e).slice(0, 200),
      });
      return deepStub(`ext:${request}`);
    }
  }
  return realLoad.call(this, request, parent, isMain);
};

// ---------- browser-context globals for preload pass ----------
function installBrowserGlobals() {
  // In a real renderer, window IS globalThis. Mirror that.
  // Node ≥21 defines navigator as a getter-only global — plain assignment
  // throws, so use defineProperty and fall back loudly per-property.
  globalThis.window = globalThis;
  globalThis.self = globalThis;
  const stubs = {
    document: deepStub("document"),
    navigator: deepStub("navigator"),
    location: deepStub("location"),
    localStorage: deepStub("localStorage"),
    sessionStorage: deepStub("sessionStorage"),
  };
  for (const [k, v] of Object.entries(stubs)) {
    try {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    } catch {
      try {
        globalThis[k] = v;
      } catch {
        process.stderr.write(`SMOKE-WARN cannot install browser global: ${k}\n`);
      }
    }
  }
}

// ---------- run ----------
process.on("message", (msg) => {
  if (!msg || !msg.__smokeStart) return;
  const order = msg.order || [];
  const browserOrder = msg.browserOrder || [];
  const allowlistPath = process.env.YOY_SMOKE_ALLOWLIST;
  const allow = fs.existsSync(allowlistPath)
    ? new Set(JSON.parse(fs.readFileSync(allowlistPath, "utf8")).map((e) => e.file))
    : new Set();

  const throws = [];
  const allowedSkips = [];
  let loaded = 0;
  const mainRequire = Module.createRequire(path.join(ROOT, "src/main.js"));

  function requireOne(rel) {
    const abs = path.join(ROOT, rel);
    process.stderr.write(`SMOKE-MARK ${rel}\n`);
    try {
      // bust cache so the run sees the file as boot would (first load)
      const resolved = mainRequire.resolve(abs);
      delete require.cache[resolved];
      require(resolved);
      loaded++;
    } catch (e) {
      const entry = {
        file: rel,
        error: String(e && e.stack ? e.stack.split("\n").slice(0, 2).join(" | ") : e).slice(0, 300),
      };
      if (allow.has(rel)) allowedSkips.push(entry);
      else throws.push(entry);
      // Node does NOT cache modules that throw, so the parent would re-run
      // this file and re-throw (wrong attribution + double count). Stub it in
      // cache instead — this also lets ONE run surface EVERY zombie instead
      // of failing fast on the first.
      try {
        const resolved = mainRequire.resolve(abs);
        require.cache[resolved] = {
          id: resolved,
          filename: resolved,
          loaded: true,
          exports: deepStub(`poison:${rel}`),
        };
      } catch {}
    }
  }

  for (const rel of order) requireOne(rel); // pass 1: main graph, no window
  installBrowserGlobals();
  for (const rel of browserOrder) requireOne(rel); // pass 2: preloads

  process.send({
    __smokeResult: true,
    loaded,
    throws,
    warns: stubbedExternals,
    allowedSkips,
    suppressed,
  });
  // give IPC a tick to flush, then exit cleanly
  setTimeout(() => process.exit(0), 50);
});
