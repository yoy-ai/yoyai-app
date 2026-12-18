/**
 * R199 — src/tests shell-command metachar guard (AME, 2026-11-04, fire f0017)
 *
 * 為何要有呢隻 guard：
 *   f0010/f0012 追查 `execSync` 引號／metachar 事故時發現，測試檔用 shell 字串跑命令，
 *   一旦含 POSIX-only 語法（`@{u}`、`~/`、`$()`、`head`/`tail`、`2>/dev/null | grep`），
 *   在 Windows（cmd.exe）就會靜靜雞失敗或者語意走樣 —— 而失敗嘅測試最鍾意被當成「已知噪音」。
 *
 * 設計原則（承 f0012 §7 建議）：唔一刀切禁 `execSync`，只禁**講得出理由**嘅高危 pattern。
 *   A. HARD_BANS   —— 全樹零容忍。recon 實測 994 檔 / 221 call site：全部 0 命中 ⇒ 將來一出現即紅。
 *   B. SOFT_BANS   —— 高危但**目前有 5 個合法既存用法**，用「內容錨定 allowlist」逐條列明理由。
 *                     allowlist 唔用數字、唔用行號、唔用 SHA，只認命令文字本身 ⇒ 檔案搬遷／行數變動都唔會失效。
 *   C. G2 STALENESS —— allowlist 每條都要仲在樹上；有人修好之後唔刪 entry，guard 會叫佢刪（防止 allowlist 靜靜擴大）。
 *   D. G3 SELF-TEST —— 用合成字串直接餵 detector，證明「紅得有理、綠得有理」。
 *                      ⚠️ 冇呢一項嘅 pattern guard 就係假綠工廠：regex 打錯只會永遠 pass。
 *
 * Fixture-free: 純檔案讀取，唔 spawn 任何 process。
 */
//
// ── r201 (fire f0026) ─────────────────────────────────────────────────────
// 本檔由 r199 guard 抽出嚟，成為唯一一份規則來源（single source of truth）：
//   • guard 側：r199 用 scanTree() 掃 src/tests
//   • runtime 側：src/** 可以 require 本檔，喺砌 shell 字串之前用 violationsIn()
// 規則／allowlist 屬 byte-verbatim 搬遷，冇改過一條 regex。
// ⚠️ LIB_PATH 永遠排除喺 scanTree() / readCorpus() 之外：否則 ALLOW snippet
//    會因為「喺 helper 自己入面」而永遠找得到 ⇒ G2 僵屍檢查變永久假綠。
// ── r202 (fire f0038) ─────────────────────────────────────────────────────
// 由 src/tests/_lib/ 搬入 src/runtime/util/：r201 之後嘅目標係「一次定義、兩邊用」，
// 但產品碼 require 測試樹係方向相反嘅依賴 ⇒ 搬出嚟先令 runtime 合法可用。
// r202 guard（D2）釘死：src/** 產品碼對 src/tests 零 require。
// 深度不變（util → runtime → src → repo 仍係 3 層）⇒ REPO / TESTS_ROOT 計法零改動。
// 規則陣列、allowlist、每條 why 全部 byte-verbatim（本腳本切片搬遷 + 讀回比較）。

const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..", "..");
const TESTS_ROOT = path.join(REPO, "src", "tests");
const LIB_PATH = path.resolve(__filename);

// ─────────────────────────── harvest ───────────────────────────
function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules") walk(p, out);
    } else if (/\.(js|cjs)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/** 取出 execSync(...) / exec(...) 第一個參數嘅原始文字（會 balanced-paren、跨字串）。 */
function shellArgs(src) {
  const res = [];
  const re = /\b(execSync|exec)\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex;
    let depth = 1;
    let inS = null;
    let out = "";
    while (i < src.length && depth > 0) {
      const c = src[i];
      if (inS) {
        if (c === "\\") { out += c + (src[i + 1] || ""); i += 2; continue; }
        if (c === inS) inS = null;
      } else if (c === '"' || c === "'" || c === "`") {
        inS = c;
      } else if (c === "(") {
        depth++;
      } else if (c === ")") {
        depth--;
        if (depth === 0) break;
      } else if (c === "," && depth === 1) {
        break;
      }
      out += c;
      i++;
    }
    res.push({ fn: m[1], arg: out, line: src.slice(0, m.index).split("\n").length });
  }
  return res;
}

// ─────────────────────────── rules ───────────────────────────
// 只掃「第一參數以字串/template 開頭」嘅 call（變數傳入嘅動態命令唔在此守衛範圍，屬 code review）。

const HARD_BANS = [
  { rule: "git-upstream-ref", re: /@\{u\}/,
    why: "@{u} 係 git 對 upstream 嘅 reflog 展開，喺 detached HEAD / 無 upstream 時會有 shell 引號風險" },
  { rule: "home-tilde", re: /(^|[\s"'`=(])~(\/|$)/,
    why: "cmd.exe 唔會展開 ~ ⇒ Windows 會當成字面資料夾名" },
  { rule: "command-substitution", re: /\$\(/,
    why: "cmd.exe 唔識 $( ) ⇒ 會原樣傳落去，測試靜靜雞比錯 input" },
  { rule: "posix-head", re: /(^|[\s|;&(])head\s+-?\S*/,
    why: "head 唔係 Windows 內建指令；同 f0012 §8 記錄嘅 PS 5.1 坑一致" },
  { rule: "posix-tail", re: /(^|[\s|;&(])tail\s+-?\S*/,
    why: "同上：tail 唔係 Windows 內建指令" },
  { rule: "rm-rf", re: /\brm\s+-[a-z]*r/,
    why: "測試入面遞歸刪除，Windows 亦無 rm；破壞性最高嘅一種 shell 字串" },
];

const SOFT_BANS = [
  { rule: "caret-rev", re: /\^/,
    why: "cmd.exe 用 ^ 做轉義字元；git 修訂語法嘅 ^ 屬平台脆弱寫法（唔可以無端增加）" },
  { rule: "devnull-redirect", re: /[12]?>\s*\/dev\/null/,
    why: "/dev/null 係 POSIX-only；Windows 會當成檔名去開" },
  { rule: "pipe-grep-family", re: /\|\s*(grep|sed|awk|wc|sort|uniq)\b|\|\|\s*true/,
    why: "管道到 POSIX 工具喺 cmd.exe 唔成立；`|| true` 亦無意義" },
];

/**
 * 內容錨定 allowlist —— 每條都係「命令文字片段 + 理由」，冇行號、冇 count、冇 SHA。
 * G2 會驗證每條仍然存在，否則要求刪除（防止 allowlist 靜靜擴大）。
 */
const ALLOW = [
  { rule: "caret-rev", snippet: "65add10a^{commit}",
    where: "src/tests/unit/r41-nerve-getformattedstatus-restore.test.js",
    why: "`git cat-file -e <sha>^{commit}` 係 git 自己嘅 peel 語法，兩個平台都經 git 解析；作歷史證據保留" },
  { rule: "caret-rev", snippet: "65add10a^:src/chatroom/nerve-endpoints.js",
    where: "src/tests/unit/r41-nerve-getformattedstatus-restore.test.js",
    why: "同上：`git show <sha>^:<path>` 取 parent 版本，屬 pinned 歷史 fixture" },
  { rule: "caret-rev", snippet: "^:src/runtime/sdk/agent.js",
    where: "src/tests/unit/p3-85-turn-heartbeat.test.js",
    why: "`git show <cand>^:<path>` 取修復前版本做對照；字串經 execSync 傳 git，無 cmd 轉義路徑" },
  { rule: "caret-rev", snippet: "^:src/runtime/loop-engine/shell-preflight.js",
    where: "src/tests/unit/p3-86-self-silenced-stderr.test.js",
    why: "同上（template 插值版本），屬 pinned 歷史 fixture" },
  { rule: "caret-rev", snippet: "if (bin.indexOf(\"/\") !== -1 && !fs.existsSync(bin)",
    where: "src/tests/unit/w1110-a115-capability-probe-silent-catch-sentinel.test.js",
    why: "test 對 runtime 探測代碼做 byte-verbatim 斷言：`^` 來自 JS regex `[^}]*`（catch-block match pattern），唔係 shell 命令；arg 提取窗口掃埋隔籬斷言行先誤中" },
  { rule: "devnull-redirect", snippet: "system_profiler SPDisplaysDataType 2>/dev/null | grep Resolution",
    where: "src/tests/e2e/desktop-browser-benchmark.test.js",
    why: "e2e benchmark 明確以 macOS 為前提（system_profiler 本身就係 macOS 專屬）；喺 Windows 呢個 test 會早退" },
  { rule: "pipe-grep-family", snippet: "system_profiler SPDisplaysDataType 2>/dev/null | grep Resolution",
    where: "src/tests/e2e/desktop-browser-benchmark.test.js",
    why: "同上一條同一個命令（同一 call site 同時觸發兩條規則）" },
];

function allowed(rule, arg) {
  return ALLOW.some((a) => a.rule === rule && arg.includes(a.snippet));
}

function violationsIn(fileRel, src) {
  const out = [];
  for (const { fn, arg, line } of shellArgs(src)) {
    const t = arg.trim();
    if (!/^["'`]/.test(t)) continue; // 非字面起首 ⇒ 動態命令，唔在本守衛範圍
    for (const r of HARD_BANS) {
      if (r.re.test(arg)) out.push({ fileRel, line, fn, rule: r.rule, arg, why: r.why, tier: "HARD" });
    }
    for (const r of SOFT_BANS) {
      if (r.re.test(arg) && !allowed(r.rule, arg)) {
        out.push({ fileRel, line, fn, rule: r.rule, arg, why: r.why, tier: "SOFT" });
      }
    }
  }
  return out;
}

/** 永遠排除 helper 自己 + 呼叫者傳入嘅檔（通常係 guard 自己）⇒ 防止自我掃描假綠。 */
function excludedSet(extra = []) {
  const skip = new Set([LIB_PATH]);
  for (const p of extra) skip.add(path.resolve(p));
  return skip;
}

function scanTree(excludeAbs = []) {
  const skip = excludedSet(excludeAbs);
  const files = walk(TESTS_ROOT, []).filter((f) => !skip.has(path.resolve(f)));
  const all = [];
  for (const f of files) {
    all.push(...violationsIn(path.relative(REPO, f).replace(/\\/g, "/"), fs.readFileSync(f, "utf8")));
  }
  return { files, all };
}

/** G2 用：把（排除 helper 同呼叫者之後嘅）src/tests 全文串埋一齊。 */
function readCorpus(excludeAbs = []) {
  const skip = excludedSet(excludeAbs);
  return walk(TESTS_ROOT, [])
    .filter((f) => !skip.has(path.resolve(f)))
    .map((f) => fs.readFileSync(f, "utf8"))
    .join("\n");
}
const fmt = (v) =>
  `[${v.tier}:${v.rule}] ${v.fileRel}:${v.line}  ${v.fn}(${v.arg.trim().slice(0, 110).replace(/\s+/g, " ")})\n      ↳ ${v.why}`;



// -- r203 -- platform narrowing (ADDITIVE; violationsIn above is untouched) --------
// `$( )` is a LEGAL PowerShell subexpression and `^` is not an escape character
// there (backtick is), so flagging them on Windows produces FALSE LEADS: it tells
// the caller a working command is broken. Conversely head/tail/rm//dev/null are
// genuinely absent from cmd.exe, so those must still fire.
// The rule arrays above stay byte-verbatim -- the narrowing lives in this separate
// label set, never inside a rule entry (r203 D1 pins that).
const WINDOWS_SUPPRESSED = new Set([
  "git-upstream-ref",
  "command-substitution",
  "caret-rev",
  "pipe-grep-family",
]);

/** All violations for a platform. Non-win32 is exact identity with violationsIn(). */
function violationsForPlatform(fileRel, src, platform) {
  const all = violationsIn(fileRel, src);
  if (platform !== "win32") return all;
  return all.filter((v) => !WINDOWS_SUPPRESSED.has(v.rule));
}
// ── r204 ── command-STRING form of the same rule set (ADDITIVE) ──────
// violationsIn() parses JS, so it can only judge `exec(...)` call sites. The runtime
// preflight has no call site — it has the command STRING the agent just tried. Same
// regex arrays, same WINDOWS_SUPPRESSED narrowing, and deliberately NO allowlist: an
// allowlist is a statement about repo source files, never about a command that just
// failed in the agent's hands.
function metacharRulesForCommand(cmd, platform) {
  if (typeof cmd !== "string" || cmd.length === 0) return [];
  const hits = [];
  for (const r of HARD_BANS.concat(SOFT_BANS)) {
    if (platform === "win32" && WINDOWS_SUPPRESSED.has(r.rule)) continue;
    if (r.re.test(cmd)) {
      hits.push({ rule: r.rule, tier: HARD_BANS.indexOf(r) === -1 ? "SOFT" : "HARD", why: r.why });
    }
  }
  return hits;
}

module.exports = {
  REPO, TESTS_ROOT, LIB_PATH,
  walk, shellArgs,
  HARD_BANS, SOFT_BANS, ALLOW, allowed,
  violationsIn, violationsForPlatform, WINDOWS_SUPPRESSED, excludedSet, scanTree, readCorpus, fmt,
  metacharRulesForCommand,
};
