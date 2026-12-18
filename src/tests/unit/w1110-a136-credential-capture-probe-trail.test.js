/**
 * Pin test — src/runtime/credential-capture.js 兩個靜默 catch（AME W1110-A136, 16:00 tick）
 *
 * Before:
 *   1. resolveVaultDir() L64 `catch (_) { /* keep looking *\/ }`
 *      → vault 目錄探測失敗時靜默 fall through 去預設路徑。
 *        憑證就寫去第二個位，正正就係 header 講嘅「入咗庫但搵唔到」。
 *        日誌零痕跡。
 *      [2026-12-08 hygiene B1] 出貨 code 唔再寫死任何 agent／機器名：
 *        預設目錄改為 $YOY_DATA_ROOT/profile/credentials，冇 data root 時
 *        ~/YOY/profile/credentials。探測失敗都係回同一條路徑。
 *   2. inferSite() L102 `catch (_) { /* 沙盒/未初始化 *\/ }`
 *      → vault.listCredentials 失敗 = 「已知站點」判定線死咗，只剩 URL 判定。
 *        用戶貼密碼但只寫站名（例如 litecohospitality）→ 靜默 site-unknown 跳過。
 *        分唔清「真係冇站點」同「vault 讀唔到」。
 *
 * Pins:
 *   1. 檔案零殘留空 catch（純註解 body = 0）。
 *   2. resolveVaultDir：探測失敗 → 預設路徑照回（行為不變）+ 只有 1 條
 *      `[credential-capture]` warn，帶失敗路徑；再 call 仍然只 1 條（warn-once）。
 *   2b. [hygiene B1] 出貨 source 唔含任何 agent／機器名（guard，唔係行為 test）。
 *   2c. [hygiene B1] $YOY_DATA_ROOT 有設 → 用 <dataRoot>/profile/credentials。
 *   2d. [hygiene B1] $YOY_DATA_ROOT 冇 → ~/YOY/profile/credentials（唔會跳去第二個位）。
 *   3. inferSite：已知站點查詢失敗 → 回 ""（行為不變）+ 1 條具名 warn；
 *      另一類失敗有自己獨立 warn（分類計數，唔會互相蓋住）。
 *   4. Happy path：目錄存在 / 站點查得到 → 零 warn（唔可以變成每回合噪音）。
 *   5. Hostile getter：被 catch 的 error 有會 throw 嘅 message getter →
 *      唔准二次爆（handler 完全唔讀 caught error 欄位）。
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const nodeRequire = createRequire(import.meta.url);
const realOs = nodeRequire("node:os");
const realPath = nodeRequire("node:path");

const FILE = path.resolve(process.cwd(), "src/runtime/credential-capture.js");
const SRC = fs.readFileSync(FILE, "utf8");

/**
 * 每個 test 用 fresh sandbox => fresh module-scope counter。
 * fs 用 fake（可控 throw），credential-vault 用 fake（可控 listCredentials）。
 */
function loadModule({ existsSync, listCredentials, normaliseSite, env } = {}) {
  const warn = vi.fn();
  const fakeFs = { existsSync: existsSync || (() => false) };
  const fakeVault = {
    normaliseSite: normaliseSite || ((s) => String(s || "").toLowerCase()),
    listCredentials: listCredentials || (() => []),
    detectCredentials: () => [],
    captureCredential: () => ({ ok: true, site: "example.com" }),
    describeMatch: () => "***",
  };
  const sandbox = {
    console: { warn, log: () => {}, error: () => {}, debug: () => {}, info: () => {} },
    process: { env: env || { HOME: "/home/tester" } },
    module: { exports: {} },
    require: (id) => {
      if (id === "fs") return fakeFs;
      if (id === "os") return realOs;
      if (id === "path") return realPath;
      if (id === "./credential-vault") return fakeVault;
      throw new Error(`unexpected require: ${id}`);
    },
    __filename: FILE,
    __dirname: path.dirname(FILE),
  };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: FILE });
  return { mod: sandbox.module.exports, warn };
}

// [hygiene B1] Single default — no agent directory list in the product any more.
const FALLBACK = path.join("/home/tester", "YOY", "profile", "credentials");

describe("W1110-A136 credential-capture probe trail", () => {
  it("A136-1: no empty/comment-only catch bodies left in the file", () => {
    const emptyCatchRe = /catch\s*\([^)]*\)\s*\{\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*)\s*\}/g;
    const leftovers = SRC.match(emptyCatchRe) || [];
    expect(leftovers).toEqual([]);
  });

  it("A136-2b (hygiene B1): shipped source names no agent or workstation", () => {
    expect(SRC).not.toMatch(/GraceRoy|HugoDay|DavidParker|EricChan|CharlesHill|EricRosen/);
    expect(SRC).not.toMatch(/macmini/);
    expect(SRC).not.toMatch(new RegExp("/Users/[a-z0-9]+" + "[/]YOY"));
  });

  it("A136-2c (hygiene B1): $YOY_DATA_ROOT set -> <dataRoot>/profile/credentials", () => {
    const dataRoot = path.join("/home/tester", "Data", "YOY AI");
    const { mod } = loadModule({ env: { HOME: "/home/tester", YOY_DATA_ROOT: dataRoot } });
    expect(mod.resolveVaultDir()).toBe(path.join(dataRoot, "profile", "credentials"));
  });

  it("A136-2d (hygiene B1): no data root -> ~/YOY/profile/credentials (single default, no agent dir)", () => {
    const { mod } = loadModule({ env: { HOME: "/home/tester" }, existsSync: () => true });
    expect(mod.resolveVaultDir()).toBe(FALLBACK);
    expect(FALLBACK).not.toMatch(/GraceRoy|HugoDay|DavidParker|EricChan|Brian/);
  });

  it("A136-2: failed vault-dir probe -> fallback path returned, exactly ONE warn", () => {
    const { mod, warn } = loadModule({
      existsSync: () => {
        throw new Error("EACCES: permission denied");
      },
    });

    const got = mod.resolveVaultDir();
    expect(got).toBe(FALLBACK); // 行為零變：仍然回預設路徑
    expect(warn).toHaveBeenCalledTimes(1); // 探測失敗 = 1 條 warn
    const line = warn.mock.calls[0][0];
    expect(line).toContain("[credential-capture]");
    expect(line).toContain("vault 目錄探測失敗");
    expect(line).toContain(FALLBACK); // 帶具體路徑（問「邊個」有答案）
    expect(line).toContain("只 warn 一次"); // warn-once 契約寫明喺訊息內

    // 再 call 一次（再探測）→ 仍然只有 1 條 warn（熱路徑唔可以爆 log）
    mod.resolveVaultDir();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("A136-3: known-site lookup failure -> still '' + named warn; each class has own warn", () => {
    const { mod, warn } = loadModule({
      existsSync: () => false,
      listCredentials: () => {
        throw new Error("vault not initialised");
      },
    });

    const site = mod.inferSite("我的 litecohospitality 密碼係 hunter2");
    expect(site).toBe(""); // 行為零變：當作無已知站點
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("已知站點查詢失敗");

    // 另一類失敗（vault 目錄探測）要有自己嘅 warn，唔可以被吞
    mod.resolveVaultDir({
      dir: undefined,
    });
    // existsSync 回 false 唔會 throw => 呢個情境冇 probe 失敗，warn 數不變
    expect(warn).toHaveBeenCalledTimes(1);

    // 真正 probe 失敗 => 第 2 條獨立 warn
    const second = loadModule({
      existsSync: () => {
        throw new Error("EACCES");
      },
      listCredentials: () => {
        throw new Error("vault not initialised");
      },
    });
    second.mod.inferSite("我的 litecohospitality 密碼係 hunter2");
    second.mod.resolveVaultDir();
    expect(second.warn).toHaveBeenCalledTimes(2); // 兩類各 1 條
    expect(second.warn.mock.calls.map((c) => c[0]).join("\n")).toContain("vault 目錄探測失敗");
  });

  it("A136-4: happy path -> zero warns (no per-turn noise)", () => {
    const { mod, warn } = loadModule({
      existsSync: (p) => p === FALLBACK,
      listCredentials: () => [{ site: "litecohospitality.com" }],
    });

    expect(mod.resolveVaultDir()).toBe(FALLBACK);
    expect(mod.inferSite("只用站名 litecohospitality 嘅密碼 hunter2")).toBe("litecohospitality.com");
    expect(mod.inferSite("去 https://example.com 嘅密碼 hunter2")).toBe("example.com");
    expect(warn).not.toHaveBeenCalled();
  });

  it("A136-5: hostile getters on caught error must not blow up twice", () => {
    const hostile = {
      get message() {
        throw new Error("getter bomb");
      },
      get code() {
        throw new Error("getter bomb");
      },
      get stack() {
        throw new Error("getter bomb");
      },
    };
    const { mod, warn } = loadModule({
      existsSync: () => {
        throw hostile;
      },
      listCredentials: () => {
        throw hostile;
      },
    });

    // 唔准 throw：handler 完全唔讀 caught error 任何欄位
    expect(() => mod.resolveVaultDir()).not.toThrow();
    expect(() => mod.inferSite("密碼 hunter2")).not.toThrow();
    expect(mod.resolveVaultDir()).toBe(FALLBACK);
    expect(warn).toHaveBeenCalledTimes(2); // 兩類各 1 條，仍然有足跡
  });
});
