/**
 * W1116 — telegram-offset-checkpoint must not hand-roll its own temp path.
 *
 * ROOT CAUSE (debt row 263, filed 2026-11-20 on origin/main d3611063f):
 *   _saveOffsetCheckpoint minted `p + ".tmp"` — a FIXED name with no pid, no
 *   timestamp and no randomness — then writeFileSync+renameSync'd it. Two
 *   concurrent saves to the SAME checkpoint path (two handler instances
 *   sharing one data dir, or a stale crash-left temp met by the next writer)
 *   therefore shared ONE temp path: the rename loser died ENOENT and that
 *   save's offset+dedup window was silently lost — the phantom-replay guard
 *   this module exists to provide, missing exactly when it matters. Same
 *   r02 rename-race class the DCI digest owner was fixed for (w1116).
 *
 * The fix routes the write through writeFileAtomicSync in
 * src/runtime/util/atomic-write.js, the single owner of the unique temp name
 * (pid+ts+random), the rename and the temp self-cleanup. This test pins that
 * with a CONCURRENCY-shaped assertion (two writers, one target), not a
 * source-text grep — a differently-spelled shared temp would pass a grep but
 * still lose one writer.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

const { applyTelegramOffsetCheckpoint } = require("../../chatroom/telegram-offset-checkpoint");

function tmpDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "w1116-toc-"));
}

function makeHandler(dataDir) {
  function TelegramHandler() {
    this.relay = { dataDir };
    this.offset = 0;
    this.processedMessages = new Set();
  }
  applyTelegramOffsetCheckpoint(TelegramHandler);
  return new TelegramHandler();
}

describe("W1116 telegram-offset-checkpoint temp-path ownership", () => {
  it("two concurrent-style writers to ONE checkpoint never share a temp path", () => {
    const dir = tmpDataDir();
    const h1 = makeHandler(dir);
    const h2 = makeHandler(dir);
    h1.offset = 7001;
    h2.offset = 7002;

    const target = h1._offsetCheckpointPath();
    const froms = [];
    const origRename = fs.renameSync;
    fs.renameSync = function spyRename(from, to) {
      froms.push(from);
      return origRename.call(fs, from, to);
    };
    try {
      // Interleaved saves: h1, h2, h1, h2 ... with force=true (throttle off).
      // With the old fixed `p + ".tmp"`, every one of these renames the SAME
      // temp — the set below collapses to 1 and any real interleaving loses
      // a writer to ENOENT.
      for (let i = 0; i < 4; i += 1) {
        h1._saveOffsetCheckpoint(true);
        h2._saveOffsetCheckpoint(true);
      }
    } finally {
      fs.renameSync = origRename;
    }

    assert.strictEqual(froms.length, 8, "every save must perform exactly one rename");
    assert.strictEqual(new Set(froms).size, 8, "each save must mint its OWN temp path — a shared fixed temp is the r02 rename-loser race");
    for (const from of froms) {
      assert.notStrictEqual(from, target, "temp must never be the destination itself");
      assert.ok(from.startsWith(`${path.dirname(target)}${path.sep}`), "temp must live beside the target");
    }
    // No temp residue: successful renames consume their temps.
    const residue = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"));
    assert.deepStrictEqual(residue, [], "no .tmp residue may survive the saves");
  });

  it("saved checkpoint round-trips as valid JSON (guard against broken payload shape)", () => {
    const dir = tmpDataDir();
    const h = makeHandler(dir);
    h.offset = 9001;
    h.processedMessages = new Set([11, 22, 33]);

    h._saveOffsetCheckpoint(true);

    const p = h._offsetCheckpointPath();
    const d = JSON.parse(fs.readFileSync(p, "utf8"));
    assert.strictEqual(d.offset, 9001);
    assert.deepStrictEqual(d.updateIds, [11, 22, 33]);
    assert.ok(Number.isFinite(d.ts));

    // And the loader restores it (same semantics the module shipped with).
    const h2 = makeHandler(dir);
    h2._loadOffsetCheckpoint();
    assert.strictEqual(h2.offset, 9001);
    assert.ok(h2.processedMessages.has(11) && h2.processedMessages.has(33));
  });
});
