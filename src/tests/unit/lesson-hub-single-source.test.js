/**
 * [P2-6 2026-10-25] Lesson-hub SINGLE SOURCE OF TRUTH — split-brain regression.
 *
 * Root cause this pins: since the 2026-09-24 shared-knowledge → internal-docs
 * migration the WRITER (agent-helpers._mirrorLearningToHub) targeted
 * ~/YOY/internal-docs/learning while the READER (paths.getDciLearningDir)
 * still resolved the legacy ~/YOY/shared-knowledge/learning. On the MacBook
 * the two sets were 99% disjoint (4,691 vs 8,780 files, 84 shared names), so
 * the "cross-agent memory sharing" mirror was write-only:
 *   - MacBook agents read only their own 4,691 raw lessons,
 *   - Mini1 had no shared-knowledge at all → fell back to a per-instance dir,
 *   - Mini2 read a copy last touched 2026-08-24 (and could not pull either).
 * Net effect: no agent ever saw another agent's lesson for six weeks.
 *
 * Contract now pinned:
 *   1. internal-docs/learning (synced by hq-hub.sh every 30 min) wins.
 *   2. shared-knowledge/learning stays as a legacy fallback (old installs).
 *   3. neither dir → per-instance local dir (standard product installs).
 *   4. YOY_DCI_LEARNING_DIR override still wins (test isolation, R12-F003).
 *   5. the mirror must NOT write a twin file when the reader already reads the
 *      same dir (1x growth per event), but must still run its git commit.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const PATHS_MOD = path.join(REPO_ROOT, "src", "runtime", "paths.js");
const HELPERS_MOD = path.join(REPO_ROOT, "src", "runtime", "sdk", "agent-helpers.js");

function freshPaths() {
  delete require.cache[require.resolve(PATHS_MOD)];
  return require(PATHS_MOD);
}

describe("[P2-6] lesson hub single source of truth", () => {
  let tmpHome;
  let realHomedir;

  beforeEach(() => {
    realHomedir = os.homedir;
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "p26-home-"));
    os.homedir = () => tmpHome;
    delete process.env.YOY_DCI_LEARNING_DIR;
  });

  afterEach(() => {
    os.homedir = realHomedir;
    delete process.env.YOY_DCI_LEARNING_DIR;
    try {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    } catch (_) {
      /* tmp cleanup is best-effort */
    }
  });

  const hub = () => path.join(tmpHome, "YOY", "internal-docs", "learning");
  const legacy = () => path.join(tmpHome, "YOY", "shared-knowledge", "learning");

  it("reads the SYNCED hub (internal-docs) when both hubs exist", () => {
    fs.mkdirSync(hub(), { recursive: true });
    fs.mkdirSync(legacy(), { recursive: true });
    expect(freshPaths().getDciLearningDir("/data/David")).toBe(hub());
  });

  it("falls back to the legacy shared-knowledge hub when internal-docs is absent", () => {
    fs.mkdirSync(legacy(), { recursive: true });
    expect(freshPaths().getDciLearningDir("/data/David")).toBe(legacy());
  });

  it("falls back to the per-instance local dir when no hub exists (product install)", () => {
    expect(freshPaths().getDciLearningDir("/data/User")).toBe(
      path.join("/data/User", "profile", "memories", "dci", "learning"),
    );
  });

  it("YOY_DCI_LEARNING_DIR override still wins over both hubs", () => {
    fs.mkdirSync(hub(), { recursive: true });
    fs.mkdirSync(legacy(), { recursive: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p26-override-"));
    process.env.YOY_DCI_LEARNING_DIR = tmp;
    expect(freshPaths().getDciLearningDir("/data/David")).toBe(tmp);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("precedence order is pinned in source (internal-docs before shared-knowledge)", () => {
    const src = fs.readFileSync(PATHS_MOD, "utf8");
    const hubIdx = src.indexOf('"internal-docs", "learning"');
    const legacyIdx = src.indexOf('"shared-knowledge", "learning"');
    expect(hubIdx).toBeGreaterThan(-1);
    expect(legacyIdx).toBeGreaterThan(-1);
    expect(hubIdx).toBeLessThan(legacyIdx);
  });

  it("writer target matches reader target (no silent re-split)", () => {
    fs.mkdirSync(hub(), { recursive: true });
    const src = fs.readFileSync(HELPERS_MOD, "utf8");
    // the mirror's _root literal must stay internal-docs
    expect(src).toMatch(/_os\.homedir\(\),\s*"YOY",\s*"internal-docs"/);
    expect(freshPaths().getDciLearningDir("/data/Fay")).toBe(hub());
  });

  it("does NOT write a twin file when DCI dir IS the hub (1x growth), raw file untouched", () => {
    fs.mkdirSync(hub(), { recursive: true });
    const raw = path.join(hub(), "lesson_1792915407397.md");
    fs.writeFileSync(raw, "# raw lesson already here\n", "utf8");
    const before = fs.readdirSync(hub()).sort();

    delete require.cache[require.resolve(HELPERS_MOD)];
    const { _mirrorLearningToHub } = require(HELPERS_MOD);
    const ret = _mirrorLearningToHub(path.join("/data", "Fay"), "lesson", "hub dedupe probe", "x".repeat(300));

    // commit side effect still attempted → function reports success
    expect(ret).toBe(true);
    // but no second copy of the same event
    expect(fs.readdirSync(hub()).sort()).toEqual(before);
  });

  it("still writes the twin file when DCI dir is NOT the hub (legacy install)", () => {
    fs.mkdirSync(hub(), { recursive: true });
    const before = fs.readdirSync(hub()).length;

    // legacy mode: make the reader resolve the legacy dir instead of the hub
    fs.mkdirSync(legacy(), { recursive: true });
    process.env.YOY_DCI_LEARNING_DIR = legacy();

    delete require.cache[require.resolve(HELPERS_MOD)];
    const { _mirrorLearningToHub } = require(HELPERS_MOD);
    const ret = _mirrorLearningToHub(path.join("/data", "Eric"), "failure", "legacy mirror probe", "y".repeat(300));

    expect(ret).toBe(true);
    expect(fs.readdirSync(hub()).length).toBe(before + 1);
  });
});
