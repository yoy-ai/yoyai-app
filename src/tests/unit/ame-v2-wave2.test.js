/** [AME v2 Wave 2] learning loop — regression suite.
 *  learn-recorder (signature dedup via pattern-hub, relevant retrieval) /
 *  metrics-recorder (jsonl + summary) / disease-ledger (table lookup) /
 *  deterministic-failure fence (no-reroll-without-new-evidence).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert";
import { describe, it, beforeEach } from "vitest";

import { recordLearning, getRelevantPatterns, signatureOf } from "../../runtime/ame/learn-recorder";
import { recordTick, summarizeMetrics } from "../../runtime/ame/metrics-recorder";
import disease from "../../runtime/ame/disease-ledger";
import { MissionStore } from "../../runtime/ame/mission-store";
import { mkTmpDir } from "../helpers/tmp-dir.js";

// pattern-hub resolves its shared dir from env — isolate per test run
beforeEach(() => {
  process.env.YOY_PATTERN_HUB = fs.mkdtempSync(path.join(os.tmpdir(), "ame-hub-"));
});

const tmpDir = (p) => mkTmpDir(p);

describe("wave2.1/2.2 learn-recorder", () => {
  it("records a learning and dedupes by signature (count++, not new rows)", () => {
    const dataDir = tmpDir("ame-d1-");
    const r1 = recordLearning({
      dataDir,
      text: "PowerShell Set-Content adds BOM that kills JSON.parse on mission.json",
    });
    assert.ok(r1.ok);
    const r2 = recordLearning({
      dataDir,
      text: "PowerShell Set-Content adds BOM that kills JSON.parse on mission.json",
    });
    assert.ok(r2.ok);
    assert.equal(r1.signature, r2.signature, "same text → same signature");
    const patterns = getRelevantPatterns(dataDir, "mission.json parse failure", { limit: 10 });
    const hit = patterns.find((p) => p.signature === r1.signature);
    assert.ok(hit, "pattern retrievable");
    assert.ok(Number(hit.count) >= 2, "hub merged occurrences (count++)");
  });

  it("numbers are normalised in signatures (pid churn does not fork entries)", () => {
    const s1 = signatureOf("electron pid 41982 died with SIGABRT");
    const s2 = signatureOf("electron pid 987654321 died with SIGABRT");
    assert.equal(s1, s2);
  });

  it("retrieval ranks by overlap with upcoming work context", () => {
    const dataDir = tmpDir("ame-d2-");
    recordLearning({ dataDir, text: "atomic write tmp+rename required for config.json", dimension: "atomic-write" });
    recordLearning({ dataDir, text: "telegram webhook retry storm needs backoff", dimension: "networking" });
    const pats = getRelevantPatterns(dataDir, "fix the config.json torn write in atomic write path", { limit: 2 });
    assert.ok(pats.length >= 1);
    assert.match(pats[0].note, /atomic write/);
  });
});

describe("wave2.6 metrics-recorder", () => {
  it("appends one jsonl row per tick and summarizes honestly", () => {
    const dir = tmpDir("ame-m1-");
    assert.ok(recordTick(dir, { tick: 1, actionsUsed: 40, unitsDone: 2, reason: "ok" }));
    assert.ok(recordTick(dir, { tick: 2, actionsUsed: 15, unitsDone: 0, reason: "drained-clean" }));
    assert.ok(recordTick(dir, { tick: 3, actionsUsed: 0, unitsDone: 0, budgetBlocked: true, reason: "budget floor" }));
    const s = summarizeMetrics(dir, 24);
    assert.equal(s.ticks, 3);
    assert.equal(s.actionsUsed, 55);
    assert.equal(s.unitsDone, 2);
    assert.equal(s.emptyTicks, 2);
    assert.equal(s.budgetBlockedTicks, 1);
    assert.equal(s.actionsPerUnit, 28); // 55/2 rounded
    assert.ok(s.lastAt);
  });
});

describe("wave2.3 disease-ledger", () => {
  it("upsert / isKnown / query / counts roundtrip", () => {
    const dir = tmpDir("ame-dl-");
    const r = disease.upsert(dir, { key: "src/chatroom/relay.js:61", status: "cured-lane", ref: "e7d24c6fa" });
    assert.ok(r.ok && r.created);
    assert.ok(disease.isKnown(dir, "src/chatroom/relay.js:61"));
    assert.ok(!disease.isKnown(dir, "src/nope.js:1"));
    disease.upsert(dir, { key: "src/ai/failover.js:708", status: "open" });
    disease.upsert(dir, { key: "src/ai/failover.js:708", status: "rowed", ref: "aa98ca1e6" }); // update path
    const c = disease.counts(dir);
    assert.equal(c.total, 2);
    assert.equal(c.rowed, 1);
    assert.equal(c["cured-lane"], 1);
    const open = disease.query(dir, "open");
    assert.equal(open.length, 0, "updated entry no longer open");
  });

  it("invalid status rejected, corrupt file tolerated", () => {
    const dir = tmpDir("ame-dl2-");
    assert.equal(disease.upsert(dir, { key: "x:1", status: "maybe" }).ok, false);
    fs.writeFileSync(path.join(dir, "disease-ledger.json"), "{torn", "utf-8");
    assert.equal(disease.isKnown(dir, "x:1"), false);
    assert.equal(disease.counts(dir).total, 0);
  });
});

describe("wave2.4 deterministic-failure fence", () => {
  it("fenced unit is not runnable; reason names it; new evidence is the only way back", () => {
    const dir = tmpDir("ame-f1-");
    const s = new MissionStore({ dir: path.join(dir, "m-fence") });
    s.create({ objective: "reroll guard", plan: [{ id: "u1", title: "near-miss task" }] });
    assert.equal(s.hasRunnableWork().runnable, true);
    s.markDeterministicFailure("u1", "score:0.9988-twice-identical", "OSWorld deterministic red");
    const w = s.hasRunnableWork();
    assert.equal(w.runnable, false);
    assert.match(w.reason, /deterministic-failure/);
    assert.equal(s.nextRunnable(), null);
    // new evidence reopens (R&D-mode exit)
    assert.ok(s.reportNewEvidence("u1", "evaluator config diff found — root cause patched"));
    assert.equal(s.hasRunnableWork().runnable, true);
  });

  it("fence survives replans (_normUnit preserves deterministicFailure)", () => {
    const dir = tmpDir("ame-f2-");
    const s = new MissionStore({ dir: path.join(dir, "m-fence2") });
    s.create({ objective: "replan survival", plan: [{ id: "u1", title: "x" }] });
    s.markDeterministicFailure("u1", "fp");
    s.applyReplan((units) => units, "no-op replan");
    const d = s.load();
    assert.ok(d.units[0].deterministicFailure, "fence must survive replan normalisation");
  });

  it("marking a DONE unit is refused (never un-ship shipped work)", () => {
    const dir = tmpDir("ame-f3-");
    const s = new MissionStore({ dir: path.join(dir, "m-fence3") });
    s.create({ objective: "done stays done", plan: [{ id: "u1", title: "x" }] });
    s.startUnit("u1");
    s.completeUnit("u1", { ok: true });
    assert.equal(s.markDeterministicFailure("u1", "fp"), false);
  });
});
