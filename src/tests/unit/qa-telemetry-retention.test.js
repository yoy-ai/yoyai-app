/**
 * qa-telemetry-retention.test.js — retention for the QA telemetry store.
 *
 * Measured 2026-12-23 on a real instance: 220 day-dirs / 4,910 files / 63 MB,
 * oldest 2026-04-02 — nothing ever deleted old day-dirs. These tests lock the
 * prune contract: age-based deletion, date-dir-only, and an off switch.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  createTelemetryLogger,
  pruneTelemetry,
  resolveRetentionDays,
  DEFAULT_RETENTION_DAYS,
} = require("../../qa/telemetry.js");

function makeTmpDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-telemetry-"));
}

function telemetryBase(dataDir) {
  return path.join(dataDir, "system", "qa", "telemetry");
}

function dayDirName(daysAgo) {
  const d = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function seedDayDir(dataDir, daysAgo, fileName = "run-x.jsonl") {
  const dir = path.join(telemetryBase(dataDir), dayDirName(daysAgo));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, fileName), '{"eventType":"seed"}\n', "utf8");
  return dir;
}

describe("qa telemetry retention — pruneTelemetry()", () => {
  let dataDir;

  beforeEach(() => {
    dataDir = makeTmpDataDir();
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("deletes day-dirs past the retention window and keeps fresh ones", () => {
    const oldDir = seedDayDir(dataDir, 60);
    const freshDir = seedDayDir(dataDir, 5);

    const result = pruneTelemetry(dataDir, { retentionDays: 30 });

    expect(result.removed).toContain(path.basename(oldDir));
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(fs.existsSync(freshDir)).toBe(true);
    expect(result.kept).toBeGreaterThanOrEqual(1);
    expect(result.errors).toEqual([]);
  });

  it("never deletes dirs that are not exactly YYYY-MM-DD, nor loose files", () => {
    const base = telemetryBase(dataDir);
    fs.mkdirSync(path.join(base, "keep-me"), { recursive: true });
    fs.writeFileSync(path.join(base, "notes.txt"), "keep", "utf8");
    // a date-like but invalid name must also survive
    fs.mkdirSync(path.join(base, "2026-13-99"), { recursive: true });

    pruneTelemetry(dataDir, { retentionDays: 1 });

    expect(fs.existsSync(path.join(base, "keep-me"))).toBe(true);
    expect(fs.existsSync(path.join(base, "notes.txt"))).toBe(true);
    expect(fs.existsSync(path.join(base, "2026-13-99"))).toBe(true);
  });

  it("retentionDays 0 disables pruning (safety switch)", () => {
    const oldDir = seedDayDir(dataDir, 400);

    const result = pruneTelemetry(dataDir, { retentionDays: 0 });

    expect(result.removed).toEqual([]);
    expect(fs.existsSync(oldDir)).toBe(true);
  });

  it("returns an empty result (no throw) when the store does not exist yet", () => {
    const result = pruneTelemetry(dataDir, { retentionDays: 30 });
    expect(result.removed).toEqual([]);
    expect(Array.isArray(result.errors)).toBe(true);
  });
});

describe("qa telemetry retention — resolveRetentionDays()", () => {
  const original = process.env.YOY_TELEMETRY_RETENTION_DAYS;

  afterEach(() => {
    if (original === undefined) delete process.env.YOY_TELEMETRY_RETENTION_DAYS;
    else process.env.YOY_TELEMETRY_RETENTION_DAYS = original;
  });

  it("defaults to 30 days when nothing is configured", () => {
    delete process.env.YOY_TELEMETRY_RETENTION_DAYS;
    expect(resolveRetentionDays()).toBe(DEFAULT_RETENTION_DAYS);
    expect(DEFAULT_RETENTION_DAYS).toBe(30);
  });

  it("honours an explicit option over the environment", () => {
    process.env.YOY_TELEMETRY_RETENTION_DAYS = "7";
    expect(resolveRetentionDays({ retentionDays: 90 })).toBe(90);
    expect(resolveRetentionDays()).toBe(7);
  });

  it("falls back to the default on a non-numeric value", () => {
    expect(resolveRetentionDays({ retentionDays: "abc" })).toBe(DEFAULT_RETENTION_DAYS);
  });
});

describe("qa telemetry retention — createTelemetryLogger wiring", () => {
  let dataDir;

  beforeEach(() => {
    dataDir = makeTmpDataDir();
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("auto-prunes old day-dirs on logger creation and exposes the result", () => {
    const oldDir = seedDayDir(dataDir, 90);

    const logger = createTelemetryLogger({ dataDir, retentionDays: 30 });

    expect(logger.pruned).toBeTruthy();
    expect(logger.pruned.removed).toContain(path.basename(oldDir));
    expect(fs.existsSync(oldDir)).toBe(false);
  });

  it("autoPrune:false leaves the store untouched", () => {
    const oldDir = seedDayDir(dataDir, 90);

    const logger = createTelemetryLogger({ dataDir, retentionDays: 30, autoPrune: false });

    expect(logger.pruned).toBeNull();
    expect(fs.existsSync(oldDir)).toBe(true);
  });

  it("still writes jsonl entries into today's directory after pruning", () => {
    seedDayDir(dataDir, 90);
    const logger = createTelemetryLogger({ dataDir, retentionDays: 30 });

    const res = logger.logEvent("tool_called", { tool: "x" });

    expect(res.success).toBe(true);
    expect(fs.existsSync(logger.telemetryPath)).toBe(true);
    const lines = fs.readFileSync(logger.telemetryPath, "utf8").trim().split("\n");
    expect(lines.length).toBe(1);
    expect(JSON.parse(lines[0]).eventType).toBe("tool_called");
  });

  it("exposes an on-demand prune() that returns the same shape", () => {
    const logger = createTelemetryLogger({ dataDir, retentionDays: 30, autoPrune: false });
    const result = logger.prune();
    expect(result).toHaveProperty("removed");
    expect(result).toHaveProperty("kept");
    expect(result.retentionDays).toBe(30);
  });
});
