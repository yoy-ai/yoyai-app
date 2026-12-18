/**
 * R201 — shared shell-metachar detector contract (AME, 2026-11-04, fire f0026)
 *
 * r199's detector now lives at src/runtime/util/shell-metachar.js so runtime-side
 * code can reuse ONE rule set. Extracting a guard into a lib is risky in a specific
 * way: if the lib lands inside the scanned corpus, the allowlist zombie check goes
 * permanently green (fake green). These tests pin the contract so that cannot happen
 * silently: rule names, scan surface, corpus exclusion and the lib's own cleanliness.
 */
const fs = require("fs");
const path = require("path");

const lib = require("../../runtime/util/shell-metachar");

const {
  REPO,
  TESTS_ROOT,
  LIB_PATH,
  violationsIn,
  scanTree,
  readCorpus,
  ALLOW,
  HARD_BANS,
  SOFT_BANS,
  walk,
  shellArgs,
  fmt,
} = lib;

describe("r201: shared shell-metachar detector", () => {
  test("L1 API surface is complete (guard + runtime callers depend on it)", () => {
    for (const k of [
      "REPO",
      "TESTS_ROOT",
      "LIB_PATH",
      "walk",
      "shellArgs",
      "HARD_BANS",
      "SOFT_BANS",
      "ALLOW",
      "allowed",
      "violationsIn",
      "scanTree",
      "readCorpus",
      "fmt",
    ]) {
      expect({ key: k, present: typeof lib[k] !== "undefined" }).toEqual({ key: k, present: true });
    }
    expect(LIB_PATH.endsWith(path.join("src", "runtime", "util", "shell-metachar.js"))).toBe(true);
    expect(fs.existsSync(LIB_PATH)).toBe(true);
  });

  test("L2 rule set snapshot — 刪規則／改名都會紅（規則係政策，唔可以靜靜雞縮）", () => {
    expect(HARD_BANS.map((r) => r.rule)).toEqual([
      "git-upstream-ref",
      "home-tilde",
      "command-substitution",
      "posix-head",
      "posix-tail",
      "rm-rf",
    ]);
    expect(SOFT_BANS.map((r) => r.rule)).toEqual(["caret-rev", "devnull-redirect", "pipe-grep-family"]);
    for (const r of [...HARD_BANS, ...SOFT_BANS]) {
      expect({
        rule: r.rule,
        hasRe: r.re instanceof RegExp,
        why: typeof r.why === "string" && r.why.length > 10,
      }).toEqual({ rule: r.rule, hasRe: true, why: true });
    }
  });

  test("L3 helper 自己掃自己：零命中（真掃，唔係靠排除造綠）", () => {
    const src = fs.readFileSync(LIB_PATH, "utf8");
    // 直接餵 violationsIn（繞過排除機制）⇒ 證明 helper 內部冇真實 hazard call site
    expect(violationsIn("src/runtime/util/shell-metachar.js", src).map(fmt)).toEqual([]);
    // 但 helper 確實含有規則字面（證明「掃得到」而唔係「掃唔到」）
    expect(src.includes("devnull-redirect")).toBe(true);
    expect(src.includes("@\\{u\\}") || src.includes("@{u}")).toBe(true);
  });

  test("L4 G2 corpus 排除 helper（否則僵屍檢查永久假綠）", () => {
    const corpus = readCorpus([]);
    // helper 檔頭前 300 字只可能喺 helper 自己出現 ⇒ 命中即代表排除失效
    const libSrc = fs.readFileSync(LIB_PATH, "utf8");
    expect(corpus.includes(libSrc.slice(0, 300))).toBe(false);
    // 掃描面仍然係全棵 src/tests（唔可以因為排除一個檔就縮到得幾隻）
    const files = walk(TESTS_ROOT, []);
    expect(files.length).toBeGreaterThan(300);
    // r202: lib 已搬出 src/tests ⇒ LIB_PATH 排除變成 no-op；改為釘死「呼叫者傳入嘅排除」
    //（r199 靠呢個機制排自己；唔釘死就會靜靜雞失效 ⇒ 自我掃描永久假綠）
    const guardSelf = path.join(TESTS_ROOT, "unit", "r199-guard-no-shell-metachar.test.js");
    expect(files.map((f) => path.resolve(f))).toContain(guardSelf);
    const scan = scanTree([guardSelf]);
    expect(scan.files.length).toBe(files.length - 1);
  });

  test("L5 runtime-side 用法：砌 shell 字串之前可以先驗（唔限於 test 檔）", () => {
    // 砌字串而唔寫 literal：否則本檔自己就係一個 hazard call site（G1 會紅，而且紅得正確）
    const call = "exec" + "Sync(";
    const runtimeBad = call + '"git log | head -3")';
    const runtimeWorse = call + '"rm -rf " + dir)';
    const runtimeOk = call + '"git rev-parse HEAD")';
    const dynamic = call + "cmd)";
    expect(violationsIn("src/runtime/x.js", runtimeBad).map((v) => v.rule)).toEqual(["posix-head"]);
    expect(violationsIn("src/runtime/x.js", runtimeWorse).map((v) => v.rule)).toEqual(["rm-rf"]);
    expect(violationsIn("src/runtime/x.js", runtimeOk)).toEqual([]);
    expect(violationsIn("src/runtime/x.js", dynamic)).toEqual([]);
    expect(shellArgs(runtimeBad).map((s) => s.fn)).toEqual(["execSync"]);
    expect(ALLOW.length).toBe(7);
  });
});
