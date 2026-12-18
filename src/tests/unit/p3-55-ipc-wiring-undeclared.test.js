// P3-55 — [2026-10-29] C426 regression pin: ipc-wiring must not reference
// undeclared identifiers (boot killer).
//
// fc93f940 extracted main.js IPC wiring into src/main/ipc-wiring.js and passed a
// bare `memorySystem` to memory-import-handlers — but `memorySystem` was never
// destructured from ctx (the commit's own header says "live bindings
// (DATA_DIR/mainWindow/memorySystem) via ctx getters" — the ctx. was dropped on
// exactly one of them). Result: ReferenceError on EVERY boot; Grace/Hugo/Fay/
// Eric crash-looped and auto-restart stayed blocked (2026-10-11 no-self-restart
// policy) until a manual fix landed.
//
// This is the SAME failure class as C390 (`opts` never existed in scope) and the
// cascade `compressionTier` P0 — hence: pin the whole DI surface of the module.
"use strict";

const fs = require("fs");
const path = require("path");

const FILE = path.resolve(__dirname, "../../main/ipc-wiring.js");
const src = fs.readFileSync(FILE, "utf8");

// Identifiers createIpcWiring may reference: Node builtins, requires, the ctx
// destructuring list, locals declared in the file. Anything else bare = boot bomb.
const allowed = new Set([
  "module",
  "exports",
  "require",
  "ctx",
  "ipcMain",
  "app",
  "dialog",
  "fs",
  "loadConfig",
  "saveConfig",
  "checkSecurity",
  "autoUpdater",
  "dualUpdater",
  "getPath",
  "WORKSPACE_DIR",
  "BrowserWindow",
  "fileAgent",
  "gmailSync",
  "gmailOAuth",
  "detectProvider",
  "listProviders",
  "getProviderSettings",
  "sessionTrustedTools",
  "relayState",
  "HQ_CONFIG",
  "registerFileUtilityHandlers",
  "createIpcWiring",
  "registerKbHandlers",
]);

test("P3-55: no bare undeclared identifiers in ipc-wiring DI surface (memorySystem class of bug)", () => {
  // every `identifier,` or `identifier:` key inside object literals that is NOT
  // preceded by `.` and not a method key — cheap lexical scan of shorthand deps
  const shorthand = src.match(/(^|\n)\s{2}([a-zA-Z_$][\w$]*),/g) || [];
  const bare = shorthand.map((m) => m.trim().replace(/,$/, "")).filter((id) => !allowed.has(id));
  expect(bare).toEqual([]);
  // and the specific fix is present:
  expect(src).toContain("memorySystem: ctx.memorySystem,");
});

test("P3-55: memory-import-handlers deps object carries the live ctx binding", () => {
  const i = src.indexOf('require("../ipc/memory-import-handlers").register(ipcMain, {');
  expect(i).toBeGreaterThan(-1);
  const chunk = src.slice(i, i + 400);
  expect(chunk).toContain("memorySystem: ctx.memorySystem");
  expect(chunk).not.toMatch(/\n\s+memorySystem,\s*\n/); // bare shorthand must stay dead
});
