/**
 * Row 259 regression — diagnostics export must be reachable from the renderer
 * and must accept the natural caller payload (a single string note).
 *
 * Defect (row 259): the main-side channel diagnostics:export-local existed
 * (beta-feedback-ipc-handlers.js:100) but preload-parts/ipc-events.js never
 * wrapped it, so window.electronAPI.diagnosticsExportLocal was undefined for
 * every user. Latent crash: handler passed params?.notes (string) straight to
 * exportLocalDiagnostics opts.extraNotes, and local-diagnostics called .map
 * on it -> TypeError.
 *
 * Fix under test:
 *   A. preload exposes diagnosticsExportLocal -> routes to diagnostics:export-local
 *   B. local-diagnostics coerces a string extraNotes into [notes] (no .map crash)
 */
const path = require("path");
const fs = require("fs");
const os = require("os");

const REPO = path.resolve(__dirname, "../../..");
const PART = path.join(REPO, "src/preload-parts/ipc-events.js");
const DIAG = require(path.join(REPO, "src/account/local-diagnostics.js"));

describe("row 259 — diagnostics preload bridge + string-notes coercion", () => {
  it("A: preload exposes diagnosticsExportLocal routing to diagnostics:export-local", () => {
    const partSrc = fs.readFileSync(PART, "utf8");
    expect(partSrc).toContain("diagnosticsExportLocal");
    const calls = [];
    const mock = {
      invoke: (...a) => {
        calls.push(["invoke", ...a]);
        return Promise.resolve({ success: true });
      },
      send: () => {},
      on: () => {},
      removeAllListeners: () => {},
    };
    const ns = require(PART)(mock);
    expect(typeof ns.diagnosticsExportLocal).toBe("function");
    ns.diagnosticsExportLocal({ trigger: "manual", notes: "user note" });
    expect(calls[0]).toEqual(["invoke", "diagnostics:export-local", { trigger: "manual", notes: "user note" }]);
  });

  it("B: string extraNotes is coerced to [notes] — no TypeError on .map", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "row259-diag-"));
    fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
    fs.mkdirSync(path.join(dir, "system", "logs"), { recursive: true });
    const res = DIAG.exportLocalDiagnostics({
      dataDir: dir,
      trigger: "manual",
      extraNotes: "plain string note from renderer",
    });
    expect(res.success).toBe(true);
    const bundle = JSON.parse(fs.readFileSync(res.path, "utf8"));
    expect(Array.isArray(bundle.user_notes)).toBe(true);
    expect(bundle.user_notes).toEqual(["plain string note from renderer"]);
  });

  it("B2: null/empty extraNotes yields [] (both call styles safe)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "row259-diag-"));
    fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
    fs.mkdirSync(path.join(dir, "system", "logs"), { recursive: true });
    const a = DIAG.exportLocalDiagnostics({ dataDir: dir, trigger: "manual", extraNotes: null });
    const b = DIAG.exportLocalDiagnostics({ dataDir: dir, trigger: "manual", extraNotes: "" });
    expect(a.success && b.success).toBe(true);
    expect(JSON.parse(fs.readFileSync(a.path, "utf8")).user_notes).toEqual([]);
    expect(JSON.parse(fs.readFileSync(b.path, "utf8")).user_notes).toEqual([]);
  });
});
