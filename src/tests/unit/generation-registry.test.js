/**
 * generation-registry.test.js — unit tests for the request-level dedup registry
 * covering image, video, AND music generation (music added 2026-08-18).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";
import { createGenerationRegistry, requestKey } from "../../tools/generation-registry.js";

let tmpDir;
let reg;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "genreg-"));
  reg = createGenerationRegistry(tmpDir);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("requestKey", () => {
  it("produces identical keys for identical requests", () => {
    const a = requestKey({ type: "image", prompt: "a red car", model: "dall-e-3" });
    const b = requestKey({ type: "image", prompt: "a red car", model: "dall-e-3" });
    expect(a).toBe(b);
  });

  it("differentiates image vs video vs music types", () => {
    const img = requestKey({ type: "image", prompt: "a red car" });
    const vid = requestKey({ type: "video", prompt: "a red car" });
    const mus = requestKey({ type: "music", prompt: "a red car" });
    expect(img).not.toBe(vid);
    expect(img).not.toBe(mus);
    expect(vid).not.toBe(mus);
  });

  it("differentiates model/provider for music", () => {
    const a = requestKey({ type: "music", prompt: "lofi beat", model: "minimax" });
    const b = requestKey({ type: "music", prompt: "lofi beat", model: "elevenlabs" });
    expect(a).not.toBe(b);
  });
});

describe("createGenerationRegistry", () => {
  it("marks in-flight and detects a duplicate", () => {
    reg.markInFlight({ type: "music", prompt: "test song", model: "minimax" });
    const hit = reg.lookup({ type: "music", prompt: "test song", model: "minimax" });
    expect(hit).not.toBeNull();
    expect(hit.entry.state).toBe("in-flight");
  });

  it("marks completed and persists to disk", () => {
    const key = reg.markInFlight({ type: "video", prompt: "car flips", model: "fal/kling" });
    reg.markCompleted(key, { localPath: "/tmp/vid.mp4", url: "https://x/vid.mp4" });
    expect(reg.get(key).state).toBe("completed");
    expect(reg.get(key).localPath).toBe("/tmp/vid.mp4");

    // survives restart (new instance reads same file)
    const reg2 = createGenerationRegistry(tmpDir);
    expect(reg2.get(key).state).toBe("completed");
  });

  it("marks failed so a re-ask can retry", () => {
    const key = reg.markInFlight({ type: "image", prompt: "sunset", model: "dall-e-3" });
    reg.markFailed(key, "boom");
    expect(reg.get(key).state).toBe("failed");
  });

  it("redelivers a completed local file", async () => {
    const localPath = path.join(tmpDir, "song.mp3");
    fs.writeFileSync(localPath, "fake-audio");
    const key = reg.markInFlight({ type: "music", prompt: "beat", model: "m" });
    reg.markCompleted(key, { localPath });
    const notified = [];
    const ok = await reg.redeliver(key, (fp, fn) => notified.push([fp, fn]));
    expect(ok).toBe(true);
    expect(notified.length).toBe(1);
  });

  it("does NOT redeliver a missing file", async () => {
    const key = reg.markInFlight({ type: "music", prompt: "beat", model: "m" });
    reg.markCompleted(key, { localPath: "/nonexistent/never.mp3" });
    const ok = await reg.redeliver(key, () => {});
    expect(ok).toBe(false);
  });

  it("prunes stale entries older than maxAge", () => {
    const key = reg.markInFlight({ type: "image", prompt: "old", model: "m" });
    reg.markCompleted(key, { localPath: "/tmp/x.png" });
    // Backdate
    reg.get(key).startedAt = Date.now() - 10 * 24 * 60 * 60 * 1000; // 10 days (prune keys off startedAt)
    reg.prune(7 * 24 * 60 * 60 * 1000);
    expect(reg.get(key)).toBeNull();
  });
});
