/**
 * W1116 — PIN: `writeFileAtomicSync` must carry a caller-supplied `mode`
 * through the temp-file write so it survives the rename.
 *
 * WHY THIS EXISTS (debt queue row 6.0, filed 17:20, prerequisite demanded 17:42)
 * ------------------------------------------------------------------------------
 * The 6.0 row is src/runtime/credential-vault.js: a SECRETS vault that writes a
 * temp file with mode 0o600. Routing it through the atomic-write owner was
 * forbidden until the owner could accept a mode — otherwise the swap would
 * silently drop 0o600 and WIDEN permissions on secret material. That is a
 * security regression that no reviewer would see in a 3-line diff, and it is
 * unrecoverable after the fact: once a secret file is world-readable the window
 * cannot be closed retroactively.
 *
 * The owner gained `opts.mode` in #3385, and src/account/deep-task-counter.js
 * already calls it with `{ mode: 0o600 }` in production. What was still missing
 * is the thing the row explicitly asked for: `plus a test that the mode survives
 * rename`. Without it, a future refactor of the owner (e.g. hoisting the write
 * options, or "simplifying" the ternary on the writeFileSync call) can delete
 * mode passthrough and every existing suite stays green — the vault simply goes
 * 0o644 and nothing fails. This file is the tripwire for that.
 *
 * WHAT IS PINNED
 * --------------
 *   1. `{ mode }` reaches the FINAL file (mode applied to the temp inode, then
 *      renamed into place) — measured on the real inode, not a spy.
 *   2. The inverse: a default call must NOT acquire a restrictive mode. A fix
 *      that hardcoded 0o600 on every write would be "secure" and would break
 *      every state file the owner writes — so both directions are asserted.
 *   3. Mode is not inherited from a pre-existing destination file. This is the
 *      real vault upgrade path: an old 0o644 file must become 0o600, and a
 *      rename-based replace is the only reason that works.
 *   4. A non-numeric `mode` is ignored rather than thrown on, so a bad caller
 *      cannot turn a save into a crash.
 *   5. No temp residue and the temp name stays owner-controlled (callers must
 *      not be able to re-invent it).
 *   6. The temp NAME is unique per write (M8/M9). This was the last unpinned
 *      rule in the file, and it was found by measurement rather than review:
 *      mutating the SYNC twin's temp to a fixed `.${base}.tmp` left every other
 *      test here GREEN. Uniqueness is the entire reason the owner class is safe
 *      for concurrent WRITERS — the other assertions only prove a single write
 *      lands correctly, which a shared temp also does.
 *
 * Umask note: (mode & ~umask) is what the kernel actually applies, so every
 * assertion compares against the umask-masked expectation rather than the raw
 * literal. Asserting raw 0o600 would pass on CI and flake on a 0o077 box.
 */
import fs from "fs";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath } from "url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkTmpDir, rmTmpDir } from "../helpers/tmp-dir.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "../../runtime/util/atomic-write.js");
const nodeRequire = createRequire(import.meta.url);

/**
 * Single owner for "what mode will the kernel actually give me". Every test that
 * asserts a permission goes through here so the umask reasoning is spelled once
 * instead of being re-derived (and mis-derived) per assertion.
 */
const appliedMode = (requested) => requested & ~process.umask();

/** Permission bits only — st_mode also carries the file-type bits. */
const permBits = (filePath) => fs.statSync(filePath).mode & 0o777;

function freshUtil() {
  delete nodeRequire.cache[nodeRequire.resolve(SRC)];
  return nodeRequire(SRC);
}

const dirs = [];
function makeCase(name) {
  const dir = mkTmpDir("w1116-mode-");
  dirs.push(dir);
  return { util: freshUtil(), dir, target: path.join(dir, name) };
}

/**
 * The whole file compares against `appliedMode()` because the kernel masks the requested mode with the
 * process umask. That is correct in principle, but on a host whose umask is 0o077 the two modes this file
 * exists to tell apart collapse: 0o666 & ~0o077 === 0o600 & ~0o077 === 0o600, so
 * `not.toBe(appliedMode(0o600))` cannot pass no matter what the product does. Measured on this MacBook
 * (umask 0077, 2026-11-17): M2 failed with "expected 384 not to be 384", and M3's own fixture stayed
 * 0o644 because the destination already existed. Pin a permissive umask for the duration of this file so
 * the assertions measure the product instead of the shell that started the runner, then restore it.
 */
let _savedUmask = null;
beforeAll(() => {
  _savedUmask = process.umask(0o022);
});
afterAll(() => {
  if (_savedUmask !== null) process.umask(_savedUmask);
});
describe("W1116 atomic-write mode passthrough", () => {
  afterEach(() => {
    while (dirs.length) rmTmpDir(dirs.pop());
  });

  it("M1: { mode } reaches the final file, measured on the real inode", () => {
    const { util, target } = makeCase("vault.json");

    util.writeFileAtomicSync(target, '{"k":"secret"}', "utf8", { mode: 0o600 });

    expect(permBits(target)).toBe(appliedMode(0o600));
    // Content survived the rename intact (mode support must not corrupt bytes).
    expect(fs.readFileSync(target, "utf8")).toBe('{"k":"secret"}');
  });

  it("M2: a default call does not acquire the vault's restrictive mode", () => {
    const { util, target } = makeCase("state.json");

    util.writeFileAtomicSync(target, "{}");

    // The default is fs's own default for a created file, not anything the
    // owner invents. A blanket 0o600 would break every non-secret state file.
    expect(permBits(target)).toBe(appliedMode(0o666));
    expect(permBits(target)).not.toBe(appliedMode(0o600));
  });

  it("M3: mode replaces an existing destination file's mode (the vault upgrade path)", () => {
    const { util, target } = makeCase("vault.json");

    // Simulate the pre-fix world: a world-readable secret left on disk.
    fs.writeFileSync(target, "old", { mode: 0o644 });
    fs.chmodSync(target, 0o644);
    expect(permBits(target)).toBe(appliedMode(0o644));

    util.writeFileAtomicSync(target, "new", "utf8", { mode: 0o600 });

    // rename() installs a NEW inode, so the destination does not keep the old
    // loose mode. If the owner ever switched to "write in place", this fails.
    expect(permBits(target)).toBe(appliedMode(0o600));
    expect(fs.readFileSync(target, "utf8")).toBe("new");
  });

  it("M4: a Buffer payload still honours mode (encoding is ignored for Buffers)", () => {
    const { util, target } = makeCase("vault.bin");

    util.writeFileAtomicSync(target, Buffer.from([1, 2, 3]), "utf8", { mode: 0o600 });

    expect(permBits(target)).toBe(appliedMode(0o600));
    expect([...fs.readFileSync(target)]).toEqual([1, 2, 3]);
  });

  it("M5: a non-numeric mode is ignored, not thrown on", () => {
    const { util, target } = makeCase("state.json");

    expect(() => util.writeFileAtomicSync(target, "ok", "utf8", { mode: "0600" })).not.toThrow();

    // Falls back to the plain default write — and crucially still writes.
    expect(permBits(target)).toBe(appliedMode(0o666));
    expect(fs.readFileSync(target, "utf8")).toBe("ok");
  });

  it("M6: no temp residue, and the temp name stays owner-controlled", () => {
    const { util, dir, target } = makeCase("vault.json");

    util.writeFileAtomicSync(target, "x", "utf8", { mode: 0o600 });

    // Exactly one file: the destination. A mode-carrying write must not leave
    // a second, differently-permissioned copy of the secret behind.
    expect(fs.readdirSync(dir)).toEqual(["vault.json"]);
  });

  it("M7: source pin — mode is passed to writeFileSync, and dropped when absent", () => {
    const src = fs.readFileSync(SRC, "utf8");

    // The passthrough must stay conditional on `opts.mode`. Both the guard and
    // the encoding fallback are load-bearing; deleting either silently widens
    // the vault or breaks every existing 2-arg caller.
    expect(src).toMatch(/typeof\s+opts\.mode\s*===\s*"number"/);
    expect(src).toMatch(/mode:\s*opts\.mode/);
    // No hardcoded mode anywhere in the owner.
    expect(src).not.toMatch(/mode:\s*0o[0-7]+/);
  });

  /**
   * Call-through spy on fs.renameSync. The temp name only exists between the
   * write and the rename, so the rename is the ONE place it can be observed
   * without monkey-patching the owner itself (which would let the test pass by
   * re-implementing the thing under test). `from` is captured, then the real
   * rename runs, so every other property of the write stays honest.
   */
  function withRenameSpy(fn) {
    const froms = [];
    const real = fs.renameSync;
    fs.renameSync = (from, to) => {
      froms.push(from);
      return real.call(fs, from, to);
    };
    try {
      fn();
    } finally {
      fs.renameSync = real;
    }
    return froms;
  }

  it("M8: N writes to ONE target use N distinct temp paths", () => {
    const { util, target } = makeCase("vault.json");
    const N = 5;

    const froms = withRenameSpy(() => {
      for (let i = 0; i < N; i += 1) util.writeFileAtomicSync(target, `v${i}`, "utf8", { mode: 0o600 });
    });

    expect(froms).toHaveLength(N);
    // THE assertion this file was missing. A fixed `.${base}.tmp` makes this
    // Set size 1 while every mode/residue test above still passes, because the
    // last writer always wins on a single-threaded caller. Distinct temps are
    // what make concurrent WRITERS safe (the r02 rename-loser ENOENT class).
    expect(new Set(froms).size).toBe(N);
    // And they must be temp files, not the destination.
    for (const from of froms) {
      expect(from).not.toBe(target);
      expect(from.startsWith(`${path.dirname(target)}${path.sep}`)).toBe(true);
    }
  });

  it("M9: the sync twin's temp name carries pid + timestamp + randomness", () => {
    const { util, target } = makeCase("vault.json");
    const base = path.basename(target);

    const [tmp] = withRenameSpy(() => {
      util.writeFileAtomicSync(target, "x", "utf8", { mode: 0o600 });
    });

    const name = path.basename(tmp);
    // Same shape the async twin documents: .<base>.<pid>.<ts>.<random>.tmp
    expect(name.startsWith(`.${base}.`)).toBe(true);
    expect(name.endsWith(".tmp")).toBe(true);
    // pid is a MARKER of uniqueness, never the whole guarantee — it must not be
    // the only thing standing between two same-process writers.
    expect(name).toContain(`.${process.pid}.`);
    expect(name).toMatch(
      new RegExp(`^\\.${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.\\d+\\.\\d+\\.[a-z0-9]+\\.tmp$`),
    );
  });
});
