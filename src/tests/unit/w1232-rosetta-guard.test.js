/**
 * w1232 — Rosetta guard (2026-12-21)
 * ─────────────────────────────────────────────────────────────────────────
 * macOS 26.4+ shows "Support Ending for Intel-based Apps" when a Rosetta-
 * translated app launches; Rosetta is removed in macOS 28. If an Apple Silicon
 * user installed the x64 DMG by mistake we show a one-time (per version)
 * notice and link them to the arm64 build.
 *
 * Contract pinned here:
 *   - native arm64 (not translated) → no dialog, returns false
 *   - translated → dialog with 2 buttons; "Download" opens the URL; "Later" does not
 *   - shown once per version (flag file in userData), re-shown after version bump
 *   - a throwing dialog never breaks the caller (fail-open)
 */
const { describe, it, expect } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");

const { maybeWarnRosetta, isRosetta, DOWNLOAD_URL } = require("../../main/rosetta-guard.js");

function stubApp(userDir, translated) {
  return {
    runningUnderARM64Translation: translated,
    getPath: () => userDir,
  };
}

describe("w1232 — rosetta guard", () => {
  it("isRosetta: only darwin + translated", () => {
    expect(isRosetta({ runningUnderARM64Translation: true }, "darwin")).toBe(true);
    expect(isRosetta({ runningUnderARM64Translation: false }, "darwin")).toBe(false);
    expect(isRosetta({ runningUnderARM64Translation: true }, "linux")).toBe(false);
    expect(isRosetta(null, "darwin")).toBe(false);
  });

  it("native build → no dialog, returns false", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rosetta-native-"));
    let calls = 0;
    const res = maybeWarnRosetta({
      app: stubApp(dir, false),
      platform: "darwin",
      version: "1.7.3",
      dialog: { showMessageBoxSync: () => (calls++, 1) },
      shell: { openExternal: () => {} },
    });
    expect(res).toBe(false);
    expect(calls).toBe(0);
  });

  it("translated → dialog shown; Download opens the URL; shown once per version", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rosetta-hit-"));
    let calls = 0;
    const opened = [];
    const dialog = { showMessageBoxSync: (opts) => (calls++, opts.buttons.length === 2 ? 0 : 1) };
    const shell = { openExternal: (u) => opened.push(u) };
    const app = stubApp(dir, true);

    expect(maybeWarnRosetta({ app, platform: "darwin", version: "1.7.3", dialog, shell })).toBe(true);
    expect(calls).toBe(1);
    expect(opened).toEqual([DOWNLOAD_URL]);

    // same version again → suppressed
    maybeWarnRosetta({ app, platform: "darwin", version: "1.7.3", dialog, shell });
    expect(calls).toBe(1);

    // new version → shown again
    maybeWarnRosetta({ app, platform: "darwin", version: "1.7.4", dialog, shell });
    expect(calls).toBe(2);
  });

  it("Later does not open the URL", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rosetta-later-"));
    let opened = 0;
    maybeWarnRosetta({
      app: stubApp(dir, true),
      platform: "darwin",
      version: "1.7.3",
      dialog: { showMessageBoxSync: () => 1 },
      shell: { openExternal: () => opened++ },
    });
    expect(opened).toBe(0);
  });

  it("a throwing dialog never throws out (fail-open)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rosetta-throw-"));
    expect(() =>
      maybeWarnRosetta({
        app: stubApp(dir, true),
        platform: "darwin",
        version: "1.7.3",
        dialog: {
          showMessageBoxSync: () => {
            throw new Error("dialog exploded");
          },
        },
        shell: { openExternal: () => {} },
      }),
    ).not.toThrow();
  });
});
