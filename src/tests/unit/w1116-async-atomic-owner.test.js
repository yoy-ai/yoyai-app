/**
 * W1116 — PIN: the ASYNC atomic-write owner must give every concurrent awaiter
 * its OWN temp path, and must carry the sync twin's guarantees (mode, cleanup,
 * mkdir, owner-controlled name).
 *
 * WHY THIS EXISTS (debt queue row 5.0, filed 2026-11-16 18:33, shipped 18:35)
 * ------------------------------------------------------------------------------
 * src/runtime/file-agent/ingestion-coordinator.js:329 wrote its checkpoint via
 *
 *   const tmp = path.join(dir, CHECKPOINT_FILE + ".tmp");
 *   await fs.promises.writeFile(tmp, ...);
 *   await fs.promises.rename(tmp, path.join(dir, CHECKPOINT_FILE));
 *
 * ONE shared temp name for every concurrent saveCheckpoint(). tmp+rename is
 * atomic for READERS but NOT for concurrent WRITERS: writer A renames the temp
 * away, writer B's rename then fails ENOENT. That is the r02 race shape, and it
 * is why the site sat in the ratchet BASELINE instead of being fixed.
 *
 * The site could NOT be mechanically swapped to writeFileAtomicSync: this path
 * awaits on purpose (B2, 2026-08-22 — "async write, never blocks the main
 * process"), so the sync owner would trade a rare rename race for blocking the
 * event loop on every checkpoint save. The missing piece was an awaitable OWNER,
 * which is what this PR adds. This file is the tripwire for it.
 *
 * The sync tests (w1116-atomic-write-mode-passthrough) deliberately do NOT cover
 * interleaved awaits — a sync write has no interleaving to get wrong. Every
 * guarantee re-derived below is one the async twin could plausibly lose.
 *
 * WHAT IS PINNED
 * --------------
 *   A1. Awaitable; writes content; leaves no residue.
 *   A2. THE ROW'S REQUIREMENT: N concurrent awaiters on ONE target observe N
 *       DISTINCT temp paths, and none of them dies ENOENT.
 *   A3. No reader ever sees a partial/empty target while writers are in flight.
 *   A4. `mode` survives the rename (SECRETS-class passthrough), measured on the
 *       real inode — and is NOT applied when absent.
 *   A5. A failed write leaves no temp residue (the owner unlinks its own temp).
 *   A6. A non-numeric mode is ignored, not thrown on.
 *
 * HOW THE TEMP NAMES ARE OBSERVED: fs.promises.rename is wrapped with a spy that
 * CALLS THROUGH to the real implementation and records args[0]. The names are
 * therefore the owner's genuine output, not fabricated by the test; if the owner
 * reverted to a fixed temp the recorded set collapses to size 1 and A2 fails.
 */
import fs from "fs";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkTmpDir, rmTmpDir } from "../helpers/tmp-dir.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "../../runtime/util/atomic-write.js");
const nodeRequire = createRequire(import.meta.url);

/** Single owner for "what mode will the kernel actually give me" (umask-aware). */
const appliedMode = (requested) => requested & ~process.umask();
const permBits = (filePath) => fs.statSync(filePath).mode & 0o777;

function freshUtil() {
  delete nodeRequire.cache[nodeRequire.resolve(SRC)];
  return nodeRequire(SRC);
}

const dirs = [];
function makeCase(name) {
  const dir = mkTmpDir("w1116-async-");
  dirs.push(dir);
  return { util: freshUtil(), dir, target: path.join(dir, name) };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length) rmTmpDir(dirs.pop());
});

describe("W1116 async atomic-write owner", () => {
  it("A1: is awaitable and writes the payload with no residue", async () => {
    const { util, dir, target } = makeCase("state.json");

    const ret = util.writeFileAtomic(target, '{"a":1}', "utf8");
    expect(typeof ret.then).toBe("function"); // a promise, not a blocking call
    await ret;

    expect(fs.readFileSync(target, "utf8")).toBe('{"a":1}');
    expect(fs.readdirSync(dir)).toEqual(["state.json"]);
  });

  it("A2: N concurrent awaiters get N DISTINCT temp paths and none hits ENOENT", async () => {
    const { util, dir, target } = makeCase("checkpoint.json");

    const seen = [];
    const real = fs.promises.rename;
    vi.spyOn(fs.promises, "rename").mockImplementation(async (from, to) => {
      seen.push(from); // records the OWNER's temp name, then calls through
      return real(from, to);
    });

    const N = 12;
    const results = await Promise.allSettled(
      Array.from({ length: N }, (_, i) => util.writeFileAtomic(target, JSON.stringify({ i }), "utf8")),
    );

    // No writer may lose the race. Before the fix this is where ENOENT appeared.
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected, `unexpected failures: ${rejected.map((r) => r.reason?.code)}`).toEqual([]);

    // The row's actual requirement: one temp per awaiter, all different.
    // [RE-PIN 2026-12-07 W1207] `seen` counts rename CALLS, not writers: since the
    // rename retry, a refused replace is retried on the SAME temp, so under real
    // concurrency the call count is >= N (measured 18 calls for 12 writers). What
    // must hold is N distinct temps.
    expect(seen.length).toBeGreaterThanOrEqual(N);
    expect(new Set(seen).size).toBe(N);
    // ...and none of them is the bare shared `<target>.tmp` shape that caused it.
    expect(seen.some((p) => p.endsWith(".checkpoint.json.tmp"))).toBe(false);

    // Target is intact, parseable, and is exactly one of the payloads.
    expect(Number.isInteger(JSON.parse(fs.readFileSync(target, "utf8")).i)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(["checkpoint.json"]);
  });

  it("A3: a concurrent reader never observes an empty or partial target", async () => {
    const { util, target } = makeCase("hot.json");
    const payload = JSON.stringify({ pad: "x".repeat(4096) });
    await util.writeFileAtomic(target, payload, "utf8");

    const writes = Array.from({ length: 8 }, () => util.writeFileAtomic(target, payload, "utf8"));
    const reads = [];
    for (let i = 0; i < 40; i += 1) {
      reads.push(fs.readFileSync(target, "utf8")); // never "" / never half a file
      await new Promise((r) => setImmediate(r));
    }
    await Promise.all(writes);

    expect(reads.every((r) => r.length > 0)).toBe(true);
    expect(reads.every((r) => r === payload)).toBe(true);
  });

  it("A4: async mode passthrough survives rename, and default does not inherit it", async () => {
    const { util, target } = makeCase("secret.bin");

    await util.writeFileAtomic(target, Buffer.from([7, 8, 9]), "utf8", { mode: 0o600 });

    expect(permBits(target)).toBe(appliedMode(0o600));
    expect([...fs.readFileSync(target)]).toEqual([7, 8, 9]);

    // Inverse: a default write must NOT acquire the restrictive mode.
    const plain = path.join(path.dirname(target), "plain.json");
    await util.writeFileAtomic(plain, "ok", "utf8");
    expect(permBits(plain)).toBe(appliedMode(0o666));
  });

  it("A5: a failed write leaves NO temp residue", async () => {
    const { util, dir, target } = makeCase("blocked.json");
    fs.mkdirSync(target); // rename(tmp, <dir>) cannot succeed

    await expect(util.writeFileAtomic(target, "nope", "utf8")).rejects.toThrow();

    // Only the blocking directory the test created — no `.blocked.json.*.tmp`.
    expect(fs.readdirSync(dir).filter((f) => f.includes(".tmp"))).toEqual([]);
  });

  it("A6: a non-numeric mode is ignored, not thrown on", async () => {
    const { util, target } = makeCase("lenient.json");

    await expect(util.writeFileAtomic(target, "ok", "utf8", { mode: "0600" })).resolves.toBeUndefined();

    expect(permBits(target)).toBe(appliedMode(0o666));
    expect(fs.readFileSync(target, "utf8")).toBe("ok");
  });

  it("A7: writeJsonAtomic round-trips and honours spacing", async () => {
    const { util, target } = makeCase("round.json");

    await util.writeJsonAtomic(target, { a: 1 }, 0);

    expect(fs.readFileSync(target, "utf8")).toBe('{"a":1}');
  });

  it("A8: source pin — the temp name is unique and the async twin is exported", () => {
    const src = fs.readFileSync(SRC, "utf8");

    // The async owner must derive its temp from pid + timestamp + randomness,
    // i.e. the same uniqueness rule as the sync twin. A fixed `${x}.tmp` here
    // reintroduces the exact bug the row was filed for.
    expect(src).toMatch(/async function writeFileAtomic\b/);
    expect(src).toMatch(/process\.pid[\s\S]{0,80}Date\.now\(\)[\s\S]{0,80}Math\.random/);
    expect(src).toMatch(/module\.exports\s*=\s*\{[^}]*writeFileAtomic\b/);
    expect(src).toMatch(/module\.exports\s*=\s*\{[^}]*writeJsonAtomic\b/);
  });
});
