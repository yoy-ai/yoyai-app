/**
 * R199 — src/tests shell-command metachar guard (AME, 2026-11-04, fire f0017)
 *
 * [r201 / fire f0026] Detector machinery (rules, allowlist, parser, scanner) moved to
 * the shared helper src/tests/_lib/shell-metachar.js so runtime-side code can reuse ONE
 * rule set. This file keeps the policy checks (G1–G5) only — behaviour is unchanged:
 * same regexes, same 6 allowlist entries, same 300+ file scan surface.
 *
 * Design rationale for each rule lives next to the rule in the helper.
 */
const path = require("path");
const fs = require("fs");
const {
  REPO, TESTS_ROOT, LIB_PATH, walk, violationsIn, scanTree, readCorpus, ALLOW, fmt,
} = require("../../runtime/util/shell-metachar");

const SELF = path.resolve(__filename);

// ─────────────────────────── tests ───────────────────────────
describe("r199: src/tests shell-command metachar guard", () => {
  test("G1 zero unlisted metachar hazards across src/tests", () => {
    const { files, all } = scanTree([SELF]);
    expect(files.length).toBeGreaterThan(300); // 掃描面真係開得到（防 walk() 靜靜雞回空）
    if (all.length) {
      throw new Error(`${all.length} 個未列明嘅 shell metachar：\n` + all.map(fmt).join("\n"));
    }
    expect(all).toEqual([]);
  });

  test("G2 allowlist 冇僵屍條目（修好就要刪）", () => {
    const corpus = readCorpus([SELF]);
    const stale = ALLOW.filter((a) => !corpus.includes(a.snippet));
    expect(stale.map((a) => `${a.rule} :: ${a.snippet} (${a.where})`)).toEqual([]);
  });

  test("G3 detector self-test：紅得有理、綠得有理", () => {
    // 應該紅
    const bad = [
      'execSync("git rev-parse @{u}")',
      'execSync("ls ~/Downloads")',
      'execSync("echo $(date)")',
      'execSync("git log | head -5")',
      'execSync("git log | tail -5")',
      'execSync("rm -rf build")',
      'execSync("cat x 2>/dev/null")',
      'execSync("git log | grep fix")',
      'execSync("npx vitest run || true")',
      'execSync(`git show ${sha}^:src/a.js`)',
    ];
    for (const s of bad) {
      const v = violationsIn("synthetic.js", s);
      expect({ src: s, hit: v.length > 0 }).toEqual({ src: s, hit: true });
    }
    // 應該綠（含兩個平台都成立嘅安全形態）
    const good = [
      'execSync("git init -q .")',
      'execSync("npm --version")',
      'execSync("git rev-parse HEAD")',
      'execSync("git status --porcelain")',
      'execSync("git add -A && git commit -qm init")', // && 兩個 shell 都支援
      'execSync("git show 65add10a^{commit}")',        // allowlist 內
      'execSync(`git -C "${REPO}" rev-parse HEAD`)',
      'execSync(cmd, { encoding: "utf8" })',           // 動態命令：不在範圍
    ];
    for (const s of good) {
      const v = violationsIn("synthetic.js", s);
      expect({ src: s, hit: v.map((x) => x.rule) }).toEqual({ src: s, hit: [] });
    }
  });

  test("G4 守衛自身唔會被自己掃到（唔靠自我豁免造假綠）", () => {
    const files = walk(TESTS_ROOT, []).map((f) => path.resolve(f));
    expect(files).toContain(SELF); // 本檔真係在 src/tests 之下
    expect(path.basename(SELF)).toBe("r199-guard-no-shell-metachar.test.js");
    // 本檔確實含 hazard 字面（allowlist snippet 等）⇒ 證明排除係必要而非裝飾
    const mine = fs.readFileSync(SELF, "utf8");
    expect(mine.includes("cat x 2>/dev/null")).toBe(true);
  });

  test("G5 allowlist 每條 entry 都真係喺佢聲明嘅檔案（r201 之後仍然有意義）", () => {
    // r201: ALLOW 搬入 helper ⇒ helper 必須排除出 G2 corpus，
    //       否則每條 snippet 都會「因為喺 helper 入面」而永遠找得到 = 假綠。
    const corpus = readCorpus([SELF]);
    // helper 檔頭前 300 字只可能喺 helper 自己出現 ⇒ 命中即代表排除失效
    const libSrc = fs.readFileSync(LIB_PATH, "utf8");
    expect(corpus.includes(libSrc.slice(0, 300))).toBe(false);
    for (const a of ALLOW) {
      const abs = path.join(REPO, a.where);
      expect({ where: a.where, exists: fs.existsSync(abs) }).toEqual({ where: a.where, exists: true });
      const text = fs.readFileSync(abs, "utf8");
      expect({ snippet: a.snippet, found: text.includes(a.snippet) }).toEqual({ snippet: a.snippet, found: true });
    }
  });
});
