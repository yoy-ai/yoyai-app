// hq-config-loader.test.js — guards for the 2026-11-01 fail-loud + BOM-strip fix
// Incident class: PowerShell BOM → JSON.parse throw → silent null fallback →
// HQ agent ran on the standard data root (another user's LIVE tree) for 3h.
// Rules under test:
//   R1 no env var → null, no throw (standard product untouched)
//   R2 valid config (with BOM!) → parsed object, BOM tolerated
//   R3 invalid JSON → THROWS (never falls back)
//   R4 missing file → THROWS (never falls back)
//   R5 non-object JSON (e.g. `[1]`, `"str"`) → THROWS
//   R6 `~/...` dataRoot resolved to homedir
// (vitest globals: describe/it/expect/afterAll — no import per repo convention)
const fs = require("node:fs");
const path = require("path");
const os = require("os");
const { loadHqConfig } = require("../../main/hq-config-loader");
const { rmTmpDir } = require("../helpers/tmp-dir.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hqcfg-"));
const p = (n) => path.join(tmp, n);
afterAll(() => {
  rmTmpDir(tmp);
});

const valid = JSON.stringify({ displayName: "t", instanceLock: "t", dataRoot: "/tmp/x" });

describe("hq-config-loader (2026-11-01 Felix-Ho incident guards)", () => {
  it("R1: no env var → null (standard product unchanged)", () => {
    expect(loadHqConfig(undefined)).toBe(null);
    expect(loadHqConfig("")).toBe(null);
  });

  it("R2: UTF-8 BOM (PowerShell 5.1 class) is tolerated", () => {
    fs.writeFileSync(p("bom.json"), "\uFEFF" + valid, "utf8");
    const cfg = loadHqConfig(p("bom.json"));
    expect(cfg.instanceLock).toBe("t");
  });

  it("R3: invalid JSON throws with the incident rule in the message", () => {
    fs.writeFileSync(p("bad.json"), "{ not json", "utf8");
    expect(() => loadHqConfig(p("bad.json"))).toThrow(/refusing to fall back/);
  });

  it("R4: missing file throws (no silent standard-root fallback)", () => {
    expect(() => loadHqConfig(p("nope.json"))).toThrow(/unreadable/);
  });

  it("R5: non-object JSON throws", () => {
    fs.writeFileSync(p("arr.json"), "[1,2]", "utf8");
    expect(() => loadHqConfig(p("arr.json"))).toThrow(/JSON object/);
  });

  it("R6: tilde dataRoot resolved to homedir", () => {
    fs.writeFileSync(p("tilde.json"), JSON.stringify({ dataRoot: "~/YOY/Test" }), "utf8");
    const cfg = loadHqConfig(p("tilde.json"));
    expect(cfg.dataRoot).toBe(path.join(os.homedir(), "YOY/Test"));
  });
});
