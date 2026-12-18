/**
 * Second batch from the same ESLint set, and a correction: PR #4906 said the other five regexes "stay linear".
 * That was not verified — my probe hung on the first case and I read the hang as no-signal. Three of them were
 * quadratic; these tests hold them to a time budget so the claim is never made on trust again.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

const budget = (src, input, re) => {
  const t0 = process.hrtime.bigint();
  re.test(input);
  return Number(process.hrtime.bigint() - t0) / 1e6;
};

describe("the remaining flagged regexes are bounded", () => {
  it("model label parsing stays fast on a 200 KB digit run", () => {
    const src = read("src/renderer/js/model-value-rule.js");
    const m = /var lm = (\/.*?\/i)\.exec/.exec(src);
    const k = /var mm = (\/.*?\/i)\.exec/.exec(src);
    expect(m && k).toBeTruthy();
    // eslint-disable-next-line no-eval
    const reM = eval(m[1]);
    // eslint-disable-next-line no-eval
    const reK = eval(k[1]);
    const digits = "9".repeat(200000);
    expect(budget("M", digits + "X", reM)).toBeLessThan(200);
    expect(budget("K", digits + "X", reK)).toBeLessThan(200);
    // and they still parse the real shapes
    expect(reM.exec("4M ctx")[1]).toBe("4");
    expect(reM.exec("1.5M ctx")[1]).toBe("1.5");
    expect(reK.exec("1024K ctx")[1]).toBe("1024");
  });

  it("the token-budget heading check stays fast on a 200 KB whitespace run", () => {
    const src = read("src/runtime/sdk/system-prompt-assembly.js");
    const m = /const _alreadyInjected = (\/.*?\/u)\.test/.exec(src);
    expect(m).toBeTruthy();
    // eslint-disable-next-line no-eval
    const re = eval(m[1]);
    expect(budget("heading", "##" + " ".repeat(200000), re)).toBeLessThan(200);
    // still recognises the real heading form
    expect(re.test("## TOKEN BUDGET STATUS")).toBe(true);
    expect(re.test("## ⚠ TOKEN BUDGET STATUS")).toBe(true);
  });
});
