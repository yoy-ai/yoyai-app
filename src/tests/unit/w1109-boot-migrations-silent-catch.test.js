/**
 * W1109 pin test — boot-migrations silent-catch sweep (2 sites -> 0 unacknowledged)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex).
 * Census contract: file findings = 0 (was 2 EMPTY — runBootConfigMigrations()
 * catches at L16 clipboardAccess migration + L53 approvedTools rename).
 * Behaviour contract: both migrations still run exactly as before (same guards,
 * same writes, same one-time semantics); a throwing loadConfig/saveConfig now
 * leaves a non-fatal console.warn trail instead of vanishing.
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "main", "boot-migrations.js");
const { src, unhandled } = unhandledCatches(FILE);
const { runBootConfigMigrations } = require("../../main/boot-migrations");

describe("W1109 boot-migrations silent-catch pin", () => {
  test("all catch blocks are acknowledged (census contract: 0 findings)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("both swallowed sites now emit a non-fatal diagnostic trail", () => {
    expect(src).toMatch(/clipboardAccess default migration skipped \(non-fatal\)/);
    expect(src).toMatch(/approvedTools rename migration skipped \(non-fatal\)/);
    // [2026-11-11 re-anchor] conflict resolution kept the W1109 twin (99d8db45e,
    // 7s earlier than ee0800696) which uses console.error — equally visible,
    // more defensive e?.message || e. Pin error level.
    // [2026-11-24 re-anchor] a third acknowledged site arrived with the approval
    // scope migration (bare approvals for argument-scoped tools are dropped, and
    // a failure to do that is reported at error level — it must never be silent,
    // because the whole point is that nobody re-checks it).
    expect(src.match(/console\.error\(\s*\n?\s*"\[Migration\] ⚠️/g) || []).toHaveLength(3);
  });

  test("clipboardAccess migration behaviour preserved (only when undefined, save once)", () => {
    const cfg = { security: {} };
    const saved = [];
    runBootConfigMigrations({ loadConfig: () => cfg, saveConfig: (c) => saved.push(c) });
    expect(cfg.security.clipboardAccess).toBe(true);
    expect(saved).toHaveLength(1);
  });

  test("clipboardAccess not touched when the user already set it (no hijack)", () => {
    const cfg = { security: { clipboardAccess: false } };
    const saved = [];
    runBootConfigMigrations({ loadConfig: () => cfg, saveConfig: (c) => saved.push(c) });
    expect(cfg.security.clipboardAccess).toBe(false);
    expect(saved).toHaveLength(0);
  });

  test("throwing loadConfig no longer escapes — boot continues with warn trail", () => {
    // [2026-11-11 re-anchor] twin version (99d8db45e) trails at console.error
    const warns = [];
    const orig = console.error;
    console.error = (...a) => warns.push(a.join(" "));
    try {
      expect(() =>
        runBootConfigMigrations({
          loadConfig: () => {
            throw new Error("CONFIG_FILE undefined");
          },
          saveConfig: () => {},
        }),
      ).not.toThrow();
    } finally {
      console.error = orig;
    }
    expect(warns.some((w) => /non-fatal/.test(w))).toBe(true);
  });

  test("approvedTools rename behaviour preserved (legacy -> unified, removed dropped, dedupe)", () => {
    const cfg = {
      security: { clipboardAccess: true },
      approvedTools: ["run_command", "write_file", "list_files", "get_weather", "transcribe", "shell_exec"],
    };
    let saves = 0;
    runBootConfigMigrations({
      loadConfig: () => cfg,
      saveConfig: () => {
        saves += 1;
      },
    });
    // [2026-11-24 re-anchor] the rename still happens, then the argument-scope
    // migration removes the bare names it produced: shell_exec / save_file are
    // argument-scoped, so a bare entry for them is exactly the over-grant the
    // 2026-11-24 security work exists to remove. list_directory has no argument
    // scope, so it survives.
    expect(cfg.approvedTools).toEqual(["list_directory"]);
    expect(saves).toBe(2); // rename write + scope-drop write, both real changes
  });

  test("approvedTools untouched when no legacy names present (idempotent)", () => {
    const cfg = { security: { clipboardAccess: true }, approvedTools: ["shell_exec", "save_file"] };
    let saves = 0;
    runBootConfigMigrations({
      loadConfig: () => cfg,
      saveConfig: () => {
        saves += 1;
      },
    });
    // bare, argument-scoped approvals are dropped (see 2026-11-24 row); the important
    // half of this pin is that a SECOND run writes nothing.
    expect(cfg.approvedTools).toEqual([]);
    expect(saves).toBe(1);
    // second boot: nothing left to drop → no write, no churn
    runBootConfigMigrations({
      loadConfig: () => cfg,
      saveConfig: () => {
        saves += 1;
      },
    });
    expect(cfg.approvedTools).toEqual([]);
    expect(saves).toBe(1, "idempotent: the second run must not rewrite config");
  });

  test("module export shape intact for main.js wiring", () => {
    expect(typeof runBootConfigMigrations).toBe("function");
    expect(src).toMatch(/module\.exports = \{ runBootConfigMigrations \};/);
  });
});
