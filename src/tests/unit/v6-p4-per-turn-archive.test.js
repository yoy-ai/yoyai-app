"use strict";
/**
 * V6 P4 — per-turn archive append from saveTopicHistory().
 *
 * The bug this locks: archive.jsonl was written ONLY by the fold path, so a
 * session that never breached the token budget produced NO archive at all.
 * Cold-start priming / recall_original / archive-prime then had nothing to
 * read — the permanent layer was empty exactly when memory was smallest.
 *
 * Contract proven here:
 *   1. A plain saveTopicHistory() call (no compression anywhere) lands every
 *      message in archive.jsonl.
 *   2. Calling it again with the same messages appends NOTHING (idempotent).
 *   3. Messages the byte-cap will evict from history.json are ALREADY in the
 *      archive (the hook runs before the cap).
 *   4. YOY_HISTORY_PROJECTION=off restores pre-V6 behaviour (no archive file).
 */

import { describe, test, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

import { createRequire } from "module";
const require = createRequire(import.meta.url);

const { TopicManager } = require("../../../src/main/topics/topic-manager");
const hp = require("../../../src/runtime/sdk/history-projection");

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "v6p4-"));
}

function makeTm(root) {
  const tm = new TopicManager(root);
  tm.meta = {
    topics: [{ id: "home", name: "HOME", isHome: true, createdAt: new Date(0).toISOString() }],
    activeTopicId: "home",
  };
  return tm;
}

function archiveOf(root, topicId) {
  const f = path.join(root, "topics", topicId, "archive.jsonl");
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

function mkMsgs(n, prefix, baseTs) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      text: `${prefix} message ${i} ` + "x".repeat(40),
      timestamp: baseTs + i * 1000,
    });
  }
  return out;
}

describe("V6 P4 — per-turn archive append", () => {
  test("a plain saveTopicHistory call writes the archive (no compression needed)", () => {
    const root = tmpRoot();
    const tm = makeTm(root);
    tm.saveTopicHistory("home", mkMsgs(6, "plain", 1700000000000));

    const rows = archiveOf(root, "home");
    expect(rows.length).toBe(6);
    expect(rows.some((r) => r.text.includes("plain message 0"))).toBe(true);
    expect(rows.some((r) => r.text.includes("plain message 5"))).toBe(true);
  });

  test("repeated saves are idempotent — no duplicate archive rows", () => {
    const root = tmpRoot();
    const tm = makeTm(root);
    const msgs = mkMsgs(4, "idem", 1700000000000);
    tm.saveTopicHistory("home", msgs);
    tm.saveTopicHistory("home", msgs);
    tm.saveTopicHistory("home", msgs);

    const rows = archiveOf(root, "home");
    expect(rows.length).toBe(4);
    const hashes = rows.map((r) => r.hash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  test("messages evicted by the byte-cap are ALREADY permanent in the archive", () => {
    const root = tmpRoot();
    const tm = makeTm(root);
    tm.saveTopicHistory("home", mkMsgs(700, "cap", 1700000000000));

    const histFile = path.join(root, "topics", "home", "history.json");
    const onDisk = JSON.parse(fs.readFileSync(histFile, "utf8"));
    expect(onDisk.messages.length).toBeLessThanOrEqual(500);

    const rows = archiveOf(root, "home");
    expect(rows.length).toBeGreaterThanOrEqual(700);

    const inHist = onDisk.messages.some((m) => String(m.text || "").includes("cap message 0"));
    expect(inHist).toBe(false);
    const inArchive = rows.some((r) => r.text.includes("cap message 0"));
    expect(inArchive).toBe(true);
  });

  test("YOY_HISTORY_PROJECTION=off disables the per-turn archive write", () => {
    const root = tmpRoot();
    const tm = makeTm(root);

    const prev = process.env.YOY_HISTORY_PROJECTION;
    process.env.YOY_HISTORY_PROJECTION = "off";
    try {
      expect(hp.isProjectionEnabled()).toBe(false);
      tm.saveTopicHistory("home", mkMsgs(3, "off", 1700000000000));
      expect(archiveOf(root, "home")).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.YOY_HISTORY_PROJECTION;
      else process.env.YOY_HISTORY_PROJECTION = prev;
    }
  });
});
