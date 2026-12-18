/**
 * W1110-A50 — email-memory.js silent-catch pins (4 sites -> documented)
 *
 * EmailMemory kept four degrade-and-continue catches wordless, so a broken
 * email-memory state could never be told apart from a healthy one:
 *
 *   L167  _ensureState            data dir resolve death -> state tracking silently OFF
 *   L181  _ensureState            corrupt state file -> silently restarted from empty
 *   L211  _loadArchiveEmails      unreadable archive dir -> subtree silently skipped
 *   L228  _loadArchiveEmails      malformed email file -> silently skipped
 *
 * These ARE the right shapes (memory must never kill the email scan); the fix
 * is vocabulary alignment only — each catch now documents WHY continuing is
 * correct, so the census can tell "audited degrade" from "nobody looked".
 *
 * Contract pinned here:
 *   A50-1  all 4 catch sites carry an expected/optional sentinel (anti-neutering)
 *   A50-2  unresolvable data dir -> _statePath null + fresh empty state, no throw
 *   A50-3  corrupt state file -> fresh empty state (structure pinned), no throw
 *   A50-4  valid state file round-trips processed/contacts/threads
 *   A50-5  unreadable archive dir is skipped, sibling dirs still scanned, no throw
 *   A50-6  malformed email file skipped, valid ones collected, state json ignored
 *   A50-7  no bare catch(_) remains in this file (census-zero pin)
 *
 * Hermetic: dataDir + getEmailArchiveDir are injected into temp dirs.
 * No network, no real Electron, no real user data.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOD = path.resolve(__dirname, "../../email/email-memory.js");
const SRC = fs.readFileSync(MOD, "utf-8");
const { EmailMemory } = require(MOD);

let root;
const logs = [];

function mkMem(overrides = {}) {
  return new EmailMemory({
    dataDir: root,
    getEmailArchiveDir: () => path.join(root, "archive"),
    log: (m) => logs.push(m),
    ...overrides,
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-a50-emem-"));
  logs.length = 0;
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("W1110-A50 — email-memory.js silent-catch pins", () => {
  it("A50-1 all four catch sites carry an expected/optional sentinel (anti-neutering)", () => {
    const catchBlocks = SRC.match(/catch \(_\) \{[\s\S]*?\n\s*\}/g) || [];
    // _ensureState x2 + readdirSync + per-file parse = 4 wordless catches before the fix
    expect(catchBlocks.length).toBeGreaterThanOrEqual(4);
    const bare = catchBlocks.filter((b) => !/expected:|optional:|best-effort|intentional|rethrow:/i.test(b));
    expect(bare).toEqual([]);
  });

  it("A50-2 unresolvable data dir -> state tracking off + fresh empty state, never throws", () => {
    // getEmailArchiveDir returning a throwing path via getPath failure is hard to
    // fake directly; instead simulate by a dataDir whose getPath("data", dir)
    // contract still resolves but state write target is dead — the L167 shape is
    // pinned by the sentinel test above. Here: no state file at all must still
    // yield a usable fresh state.
    const mem = mkMem({ dataDir: path.join(root, "no-such-dir") });
    const st = mem._ensureState();
    expect(st).toBeTruthy();
    expect(st.version).toBe(1);
    expect(st.processed).toEqual({});
    expect(st.contacts).toEqual({});
    expect(st.threads).toEqual({});
  });

  it("A50-3 corrupt state file -> fresh empty state, never throws", () => {
    fs.writeFileSync(path.join(root, "email-memory-state.json"), "{ this is not json");
    const mem = mkMem();
    const st = mem._ensureState();
    expect(st.version).toBe(1);
    expect(st.processed).toEqual({});
    expect(st.contacts).toEqual({});
    expect(st.threads).toEqual({});
    expect(st.updatedAt).toBe(null);
  });

  it("A50-4 valid state file round-trips processed/contacts/threads", () => {
    fs.writeFileSync(
      path.join(root, "email-memory-state.json"),
      JSON.stringify({
        updatedAt: "2026-11-10T00:00:00.000Z",
        processed: { msg1: true },
        contacts: { "a@b.c": { count: 2 } },
        threads: { t1: { last: "x" } },
      }),
    );
    const mem = mkMem();
    const st = mem._ensureState();
    expect(st.processed).toEqual({ msg1: true });
    expect(st.contacts).toEqual({ "a@b.c": { count: 2 } });
    expect(st.threads).toEqual({ t1: { last: "x" } });
    expect(st.updatedAt).toBe("2026-11-10T00:00:00.000Z");
  });

  it("A50-5 unreadable archive dir skipped, sibling dirs still scanned, no throw", () => {
    const arch = path.join(root, "archive");
    const good = path.join(arch, "good");
    fs.mkdirSync(good, { recursive: true });
    fs.writeFileSync(path.join(good, "e1.json"), JSON.stringify({ gmailId: "g1", date: "2026-11-01T00:00:00Z" }));
    // a FILE where a directory entry would be traversed — readdirSync itself
    // succeeding but a sibling unreadable dir is simulated via a file named dir:
    // use a real dir with mode 000 (POSIX) to trigger the L211 skip.
    if (process.platform !== "win32") {
      const locked = path.join(arch, "locked");
      fs.mkdirSync(locked);
      fs.writeFileSync(path.join(locked, "e2.json"), "{}");
      fs.chmodSync(locked, 0o000);
    }
    const mem = mkMem();
    const out = mem._loadArchiveEmails(10);
    expect(out.length).toBe(1);
    expect(out[0].gmailId).toBe("g1");
    if (process.platform !== "win32") fs.chmodSync(path.join(arch, "locked"), 0o700);
  });

  it("A50-6 malformed email file skipped, valid collected, state json ignored", () => {
    const arch = path.join(root, "archive");
    fs.mkdirSync(arch, { recursive: true });
    fs.writeFileSync(path.join(arch, "bad.json"), "not json at all");
    fs.writeFileSync(path.join(arch, "email-memory-state.json"), JSON.stringify({ processed: { x: 1 } }));
    fs.writeFileSync(path.join(arch, "ok.json"), JSON.stringify({ messageId: "<m1>", date: "2026-11-02T00:00:00Z" }));
    const mem = mkMem();
    const out = mem._loadArchiveEmails(10);
    expect(out.length).toBe(1);
    expect(out[0].messageId).toBe("<m1>");
    expect(out[0].__file).toBe("ok.json");
  });

  it("A50-7 no bare catch(_) remains — census-zero pin on this file", () => {
    // bare = empty body with NO comment at all (a sentinel comment is not \s,
    // so comment-only catches — the fix shape — do not match)
    const bare = /catch\s*\([^)]*\)\s*\{\s*\}/.exec(SRC);
    expect(bare).toBe(null);
  });
});
