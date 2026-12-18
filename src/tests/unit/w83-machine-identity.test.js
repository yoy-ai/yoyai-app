import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const {
  getMachineIdentity,
  getMachineId,
  _resetCache,
  _deriveId,
  FILE_NAME,
} = require("../../account/machine-identity.js");

describe("machine-identity", () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-mid-"));
    _resetCache();
  });

  afterEach(() => {
    _resetCache();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  it("creates a 32-char id and persists it", () => {
    const first = getMachineIdentity({ dir });
    expect(first.machineId).toMatch(/^[a-f0-9]{32}$/);
    expect(first.source).toBe("created");
    expect(fs.existsSync(path.join(dir, FILE_NAME))).toBe(true);
  });

  it("returns the SAME id after a restart (anti re-trial)", () => {
    const first = getMachineIdentity({ dir });
    _resetCache(); // simulate app restart
    const second = getMachineIdentity({ dir });
    expect(second.machineId).toBe(first.machineId);
    expect(second.source).toBe("disk");
  });

  it("does not leak hostname or username into the file", () => {
    getMachineIdentity({ dir });
    const raw = fs.readFileSync(path.join(dir, FILE_NAME), "utf8");
    expect(raw).not.toContain(os.hostname());
    try {
      const u = os.userInfo().username;
      if (u && u.length > 3) expect(raw).not.toContain(`"${u}"`);
    } catch (_) {
      /* sandboxed */
    }
  });

  it("regenerates when the file is corrupt", () => {
    const first = getMachineIdentity({ dir });
    fs.writeFileSync(path.join(dir, FILE_NAME), "{garbage");
    _resetCache();
    const second = getMachineIdentity({ dir });
    expect(second.machineId).toMatch(/^[a-f0-9]{32}$/);
    expect(second.source).toBe("created");
    expect(second.machineId).not.toBe(first.machineId);
  });

  it("never crashes on an unwritable directory (falls back to ephemeral)", () => {
    const bad = path.join(dir, "file-not-dir");
    fs.writeFileSync(bad, "x");
    const r = getMachineIdentity({ dir: bad });
    expect(r.machineId).toMatch(/^[a-f0-9]{32}$/);
    expect(r.source).toBe("ephemeral");
  });

  it("getMachineId returns the bare id", () => {
    expect(getMachineId({ dir })).toMatch(/^[a-f0-9]{32}$/);
  });

  it("derivation is deterministic for a given salt", () => {
    expect(_deriveId("same-salt")).toBe(_deriveId("same-salt"));
    expect(_deriveId("same-salt")).not.toBe(_deriveId("other-salt"));
  });

  it("writes the file with owner-only permissions", () => {
    if (process.platform === "win32") return;
    getMachineIdentity({ dir });
    const mode = fs.statSync(path.join(dir, FILE_NAME)).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});
