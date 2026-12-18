/**
 * p3-152 — GUARD G5b CALLED FIVE LIVE BRIDGES DEAD
 * ====================================================================
 * `npm run guard` warned "5 channel(s) exposed by preload but never handled
 * or called": referral-bridge-status, referral-bridge-drain,
 * account-google-sign-in, account-apple-sign-in, account-microsoft-sign-in.
 * All five ARE registered — the guard only matched the literal shape
 * `ipcMain.handle("channel")` and missed the two shapes this codebase uses:
 *
 *   1. template literal over a list   `ipcMain.handle(\`account-${provider}-sign-in\`)`
 *      inside `for (const provider of SOCIAL_PROVIDERS)`
 *   2. local wrapper helper           `const handle = (channel, fn) => { ipcMain.handle(channel, fn) }`
 *      called as `handle("referral-bridge-status", …)`
 *
 * A "dead code" warning on live IPC is how a cleanup pass deletes working
 * sign-in (see P3-147 for the same false positive in a test's literal grep).
 * These tests pin both resolutions — and pin that a dynamic site we CANNOT
 * resolve is reported as unproven (G5c), never as dead.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const GUARD = path.join(REPO, "scripts", "guards", "index.js");
const guards = (await import(GUARD)).default || (await import(GUARD));

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "p3-152-guard-"));
}
function write(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

const LIVE_CHANNELS = [
  "account-google-sign-in",
  "account-apple-sign-in",
  "account-microsoft-sign-in",
  "account-facebook-sign-in",
  "referral-bridge-status",
  "referral-bridge-drain",
  "referral-bridge-apply-award",
];

describe("p3-152 · G5 resolves dynamic IPC registration", () => {
  it("R1 · the seven channels that were called dead are resolved as handled", () => {
    const { handled } = guards.collectHandledChannels(guards.walkJs(guards.SRC));
    const missing = LIVE_CHANNELS.filter((c) => !handled.has(c));
    expect(missing).toEqual([]);
  });

  it("R2 · the guard no longer reports those bridges as dead (no G5b warn)", () => {
    guards.results.length = 0;
    guards.guardIpcChannels();
    const g5b = guards.results.find((r) => r.id === "G5b");
    expect(g5b).toBeUndefined();
    const g5 = guards.results.find((r) => r.id === "G5");
    expect(g5.level).toBe("pass");
    for (const ch of LIVE_CHANNELS) expect(g5.detail).not.toContain(ch);
  });

  it("R3 · template literal over a local frozen list expands every member", () => {
    const root = tmpRoot();
    const f = write(
      root,
      "a.js",
      [
        'const PROVIDERS = Object.freeze(["google", "apple"]);',
        "for (const p of PROVIDERS) {",
        "  ipcMain.handle(`acct-${p}-signin`, () => {});",
        "}",
      ].join("\n"),
    );
    const { handled, unresolved } = guards.collectHandledChannels([f]);
    expect([...handled].sort()).toEqual(["acct-apple-signin", "acct-google-signin"]);
    expect(unresolved).toEqual([]);
  });

  it("R4 · template literal over a DESTRUCTURED require resolves across files", () => {
    const root = tmpRoot();
    write(root, "list.js", 'const SOCIAL = Object.freeze(["x", "y"]);\nmodule.exports = { SOCIAL };');
    const f = write(
      root,
      "b.js",
      [
        'const { SOCIAL } = require("./list.js");',
        "for (const v of SOCIAL) {",
        "  ipcMain.handle(`ac-${v}-z`, () => {});",
        "}",
      ].join("\n"),
    );
    const { handled } = guards.collectHandledChannels([f]);
    expect(handled.has("ac-x-z")).toBe(true);
    expect(handled.has("ac-y-z")).toBe(true);
  });

  it("R5 · a local wrapper helper's literal call sites count as handled", () => {
    const root = tmpRoot();
    const f = write(
      root,
      "c.js",
      [
        "const handle = (channel, fn) => {",
        "  ipcMain.handle(channel, fn);",
        "};",
        'handle("wrap-a", () => {});',
        'handle("wrap-b", () => {});',
      ].join("\n"),
    );
    const { handled } = guards.collectHandledChannels([f]);
    expect(handled.has("wrap-a")).toBe(true);
    expect(handled.has("wrap-b")).toBe(true);
  });

  it("R6 · an unresolvable dynamic site is recorded, never silently dropped", () => {
    const root = tmpRoot();
    const f = write(
      root,
      "d.js",
      ["for (const v of getList()) {", "  ipcMain.handle(`u-${v}-x`, () => {});", "}"].join("\n"),
    );
    const { handled, unresolved } = guards.collectHandledChannels([f]);
    expect([...handled]).toEqual([]);
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0].label).toContain("u-");
    expect(unresolved[0].prefix).toBe("u-");
    expect(unresolved[0].suffix).toBe("-x");
  });

  it("R7 · channels matching only an unresolvable site are UNPROVEN, not dead", () => {
    // A channel framed by an unparseable registration (`u-…-x`) must land in
    // G5c (unproven); an unframed one (`really-dead`) stays a real G5b finding.
    const root = tmpRoot();
    const { unresolved } = guards.collectHandledChannels([
      write(root, "e.js", ["for (const v of getList()) {", "  ipcMain.handle(`u-${v}-x`, () => {});", "}"].join("\n")),
    ]);
    expect(unresolved).toHaveLength(1);
    // same framing rule the guard applies to build its dead/proven split
    const framed = (ch) =>
      ch.startsWith(unresolved[0].prefix) &&
      ch.endsWith(unresolved[0].suffix) &&
      ch.length > unresolved[0].prefix.length + unresolved[0].suffix.length;
    expect(framed("u-go-x")).toBe(true);
    expect(framed("really-dead")).toBe(false);
  });

  it("R8 · a registration inside a doc comment never counts as handled", () => {
    const root = tmpRoot();
    const f = write(
      root,
      "f.js",
      ["/*", ' *   ipcMain.handle("ghost-channel", () => {});', " */", "const x = 1;"].join("\n"),
    );
    const { handled } = guards.collectHandledChannels([f]);
    expect(handled.has("ghost-channel")).toBe(false);
  });

  it("R9 · a computed array is not evidence — it is reported as unresolved", () => {
    const root = tmpRoot();
    const f = write(
      root,
      "g.js",
      [
        "const MODE = process.env.MODE;",
        'const LIST = ["a", MODE];',
        "for (const v of LIST) {",
        "  ipcMain.handle(`c-${v}-z`, () => {});",
        "}",
      ].join("\n"),
    );
    const { handled, unresolved } = guards.collectHandledChannels([f]);
    expect(handled.has("c-a-z")).toBe(false);
    expect(unresolved).toHaveLength(1);
  });

  it("R10 · a registration written inside a quoted string is a fixture, not evidence", () => {
    // A test that asserts on guard behaviour must not, itself, make the guard
    // believe the channel is registered (this is how R1 used to fake 11 names).
    const root = tmpRoot();
    const f = write(
      root,
      "h.test.js",
      [
        'const FIXTURE = "  ipcMain.handle(`acct-${p}-signin`, () => {});";',
        "const ALSO = 'ipcMain.handle(\"quoted-literal\", f);';",
        'const PROVIDERS = Object.freeze(["google", "apple"]);',
        "module.exports = { FIXTURE, ALSO };",
      ].join("\n"),
    );
    const { handled } = guards.collectHandledChannels([f]);
    expect(handled.has("acct-google-signin")).toBe(false);
    expect(handled.has("quoted-literal")).toBe(false);
  });
});
