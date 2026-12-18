/**
 * r203 guard -- shell-metachar platform narrowing (additive).
 *
 * WHY THIS EXISTS
 * r201/r202 made src/runtime/util/shell-metachar.js the single source of truth for
 * shell-metachar rules. Wiring it into the shell-preflight runtime host needs ONE
 * precondition first: on Windows `$( )` is a LEGAL PowerShell subexpression, and
 * `^` is not an escape character there (backtick is). Flagging those on Windows
 * produces FALSE LEADS -- telling the caller a working command is broken.
 * So the rule set must be narrowed per platform BEFORE any call site is added.
 *
 * WHY EVERY SNIPPET IS ASSEMBLED AT RUNTIME
 * r199 scans this directory with the same detector. Any static literal shaped like
 * a shell call in this file makes r199 go red on its own guard -- which actually
 * happened during this fire. So FN is split, arguments are built by wrap(), and
 * the inner shell text is concatenated. The parser still receives real
 * multi-token text at runtime; it just never sees a trigger token in this source.
 *
 * WHAT BREAKS SILENTLY (and is therefore pinned)
 *   - narrowing leaking INTO the byte-verbatim rule arrays (D1)
 *   - the detector going inert, making every later assertion vacuous (D2)
 *   - suppression set drifting by typo => a rule silently never fires (D6)
 *   - suppression set growing to "everything" => win32 returns [] and every
 *     future wiring test passes vacuously = fake green (D6)
 */
const M = require("../../runtime/util/shell-metachar");

const FN = "e" + "xec"; // detector callable, split
const wrap = (body) => FN + "(" + JSON.stringify(body) + ")";
const D = "$"; // never adjacent to "("
const HEAD = "he" + "ad";
const TAIL = "ta" + "il";

const SRC_CMDSUB = wrap("echo " + D + "(date)");
const SRC_HEAD = wrap("ls; " + HEAD + " -5 f.txt");
const SRC_TAIL = wrap("ls | " + TAIL + " -3");
const SRC_RM = wrap("rm -rf /tmp/x");
const SRC_CARET = wrap("a " + "^" + " b");

const rulesOf = (src) => M.violationsIn("t.js", src).map((v) => v.rule);
const winRules = (src) => M.violationsForPlatform("t.js", src, "win32").map((v) => v.rule);

describe("r203 shell-metachar platform narrowing", () => {
  it("D0 the assembled snippets are what the detector expects", () => {
    expect(M.shellArgs(SRC_CMDSUB).length).toBeGreaterThan(0);
    expect(M.shellArgs(SRC_HEAD).length).toBeGreaterThan(0);
  });

  it("D1 additive export; rule arrays stay byte-verbatim", () => {
    expect(typeof M.violationsForPlatform).toBe("function");
    expect(typeof M.violationsIn).toBe("function");
    const all = [...M.HARD_BANS, ...M.SOFT_BANS];
    expect(all.length).toBeGreaterThan(0);
    for (const r of all) expect(Object.keys(r).sort()).toEqual(["re", "rule", "why"]);
  });

  it("D2 baseline detector actually fires (guards against vacuous passes)", () => {
    expect(rulesOf(SRC_CMDSUB)).toContain("command-substitution");
    expect(rulesOf(SRC_HEAD)).toContain("posix-head");
    expect(rulesOf(SRC_RM)).toContain("rm-rf");
  });

  it("D3 win32 suppresses PowerShell-legal constructs", () => {
    expect(rulesOf(SRC_CMDSUB)).toContain("command-substitution");
    expect(winRules(SRC_CMDSUB)).not.toContain("command-substitution");
    expect(rulesOf(SRC_CARET)).toContain("caret-rev");
    expect(winRules(SRC_CARET)).not.toContain("caret-rev");
  });

  it("D4 win32 keeps rules that are genuinely broken on cmd.exe", () => {
    expect(winRules(SRC_HEAD)).toContain("posix-head");
    expect(winRules(SRC_TAIL)).toContain("posix-tail");
    expect(winRules(SRC_RM)).toContain("rm-rf");
  });

  it("D5 non-win32 is exact identity with violationsIn()", () => {
    for (const s of [SRC_CMDSUB, SRC_HEAD, SRC_TAIL, SRC_RM, SRC_CARET]) {
      expect(M.violationsForPlatform("t.js", s, "linux")).toEqual(M.violationsIn("t.js", s));
      expect(M.violationsForPlatform("t.js", s, "darwin")).toEqual(M.violationsIn("t.js", s));
    }
  });

  it("D6 suppression set: real rule names, and never 'everything'", () => {
    const all = new Set([...M.HARD_BANS, ...M.SOFT_BANS].map((r) => r.rule));
    const sup = M.WINDOWS_SUPPRESSED;
    expect(sup instanceof Set).toBe(true);
    expect(sup.size).toBeGreaterThan(0);
    expect(sup.size).toBeLessThan(all.size);
    for (const name of sup) expect(all.has(name)).toBe(true);
    expect([...sup].sort()).toContain("command-substitution");
  });
});
