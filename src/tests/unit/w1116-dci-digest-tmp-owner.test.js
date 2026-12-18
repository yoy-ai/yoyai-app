/**
 * W1116 — DCIStore.writeDigest must not hand-roll its own temp path.
 *
 * ROOT CAUSE (measured on origin/main a93c01c81, 2026-11-16 19:34):
 *   writeDigest() built `filepath + ".tmp"` — a FIXED name with no pid, no
 *   timestamp and no randomness — then wrote and renamed it. Two concurrent
 *   digests for the SAME session therefore shared ONE temp path: the rename
 *   loser died ENOENT and the digest was silently lost. Measured 8 concurrent
 *   writers -> 7 rejected (ENOENT). This is the r02 rename-race class.
 *
 * The fix routes the write through the async owner in
 * src/runtime/util/atomic-write.js, which owns the unique temp name, the
 * mkdir, the rename and the temp self-cleanup. This test pins that: if anyone
 * re-hand-rolls a temp here, the concurrency case goes red again.
 *
 * The assertion below is deliberately a CONCURRENCY assertion, not a
 * source-text assertion — a grep for `.tmp` would pass on any rename that
 * merely looks different while still sharing a path.
 */
const assert = require("assert");
const os = require("os");
const path = require("path");
const fs = require("fs");

const { DCIStore } = require("../../memory-dci-pure/store");
const { getPath } = require("../../runtime/paths");

function tmpDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "w1116-dci-digest-"));
}

describe("W1116 DCIStore.writeDigest temp-path ownership", () => {
  it("8 concurrent digests for one session all succeed (no shared temp)", async () => {
    const dir = tmpDataDir();
    try {
      const store = new DCIStore(dir);
      const digest = [{ batch: 1, summary: "s".repeat(4096) }];

      const settled = await Promise.allSettled(Array.from({ length: 8 }, () => store.writeDigest("sess-race", digest)));

      const rejected = settled.filter((r) => r.status === "rejected");
      assert.deepStrictEqual(
        rejected.map((r) => String((r.reason && (r.reason.code || r.reason.message)) || r.reason)),
        [],
        "every concurrent writeDigest must resolve — a rejection here means two writers shared one temp path (rename loser ENOENT)",
      );
      for (const r of settled) assert.strictEqual(r.value.written, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves exactly one valid digest file and no temp residue", async () => {
    const dir = tmpDataDir();
    try {
      const store = new DCIStore(dir);
      const digestDir = getPath("dciDigests", dir);

      await Promise.all([
        store.writeDigest("sess-a", [{ batch: 1, summary: "a" }]),
        store.writeDigest("sess-a", [{ batch: 2, summary: "b" }]),
      ]);

      const entries = fs.readdirSync(digestDir);
      assert.deepStrictEqual(entries, ["sess-a.json"], "no .tmp residue may survive a completed write");

      const parsed = JSON.parse(fs.readFileSync(path.join(digestDir, "sess-a.json"), "utf8"));
      assert.strictEqual(parsed.sessionId, "sess-a");
      assert.strictEqual(parsed.batches, 1);
      assert.ok(Array.isArray(parsed.digest));
      // One of the two concurrent payloads must have landed INTACT. A torn write
      // would fail the JSON.parse above; this pins that the winner is a complete
      // document, not a half-renamed one.
      assert.deepStrictEqual(
        [1, 2].includes(parsed.digest[0].batch),
        true,
        "winning digest must be one of the two complete payloads",
      );
      assert.ok(typeof parsed.digestedAt === "string" && parsed.digestedAt.length > 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
