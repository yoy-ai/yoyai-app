"use strict";
/**
 * w1110-a63 primary-provider probe trail pins — single owner:
 * relay-config-helpers._resolvePrimaryProvider. Contract A63-1..A63-5:
 * bounded catch trail / never rethrow / syntax floor / census zero / one owner.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");
const HELPERS = read("src/chatroom/relay-config-helpers.js");
const WIRING = read("src/chatroom/relay-core-wiring.js");
const PM = read("src/chatroom/pm-run-health-report.js");

describe("W1110-A63 primary-provider probe trail (owner: relay-config-helpers)", () => {
  it("A63-1: owner catch logs '[SmartRouter] primary-provider probe failed' via logger.debug", () => {
    expect(
      /catch\s*\(\s*e\s*\)\s*\{[\s\S]*?logger\.debug\(\s*\[?"\[SmartRouter\] primary-provider probe failed/.test(
        HELPERS,
      ),
      "owner probe catch must keep the bounded logger.debug trail",
    ).toBe(true);
  });

  it("A63-2: owner probe catch never rethrows and never returns early — null fallback intact", () => {
    const m = /catch\s*\(\s*e\s*\)\s*\{/.exec(HELPERS);
    expect(m, "owner probe catch not found").toBeTruthy();
    const open = HELPERS.indexOf("{", m.index + m[0].length - 1);
    let depth = 0;
    let body = "";
    for (let j = open; j < HELPERS.length; j++) {
      if (HELPERS[j] === "{") depth++;
      else if (HELPERS[j] === "}") {
        depth--;
        if (depth === 0) {
          body = HELPERS.slice(open + 1, j);
          break;
        }
      }
    }
    expect(body, "catch body extracted").toBeTruthy();
    const code = body.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
    expect(/\bthrow\b/.test(code), "owner catch must not rethrow").toBe(false);
    expect(/\breturn\b/.test(code), "owner catch must not return early — badge stays active").toBe(false);
    expect(
      HELPERS.trim().endsWith(
        "return null;\n}\n\nmodule.exports = { _resolveRelayConfig, _deriveFailureStatus, _resolvePrimaryProvider };",
      ),
      "null fallback after catch is the contract",
    ).toBe(true);
  });

  it("A63-3: syntax floor — helpers + wiring + pm parse clean (V8, vm.Script)", () => {
    for (const [p, src] of [
      ["src/chatroom/relay-config-helpers.js", HELPERS],
      ["src/chatroom/relay-core-wiring.js", WIRING],
      ["src/chatroom/pm-run-health-report.js", PM],
    ]) {
      expect(() => new vm.Script(src, { filename: p }), p + " must parse").not.toThrow();
    }
  });

  it("A63-4: census audit reports zero findings for all three files", async () => {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("node", ["scripts/audit-silent-catch.cjs"], {
      timeout: 120000,
      cwd: REPO,
      encoding: "utf8",
    });
    for (const f of ["relay-config-helpers.js", "relay-core-wiring.js", "pm-run-health-report.js"]) {
      const hits = out.split("\n").filter((l) => l.includes(f));
      expect(hits, "census must report 0 findings for " + f + ", got: " + hits.join(" | ")).toHaveLength(0);
    }
  });

  it("A63-5: single owner — duplicated probes stay deleted, exactly one probe in helpers", () => {
    for (const [name, src] of [
      ["relay-core-wiring.js", WIRING],
      ["pm-run-health-report.js", PM],
    ]) {
      expect(
        src.includes("_engPrimary = null") || src.includes("_primaryProvider = null"),
        name + " must not carry a hand-copied probe",
      ).toBe(false);
      expect(src.includes("priorityList || []"), name + " must not re-inline priorityList walking").toBe(false);
    }
    expect((HELPERS.match(/_resolvePrimaryProvider/g) || []).length >= 2, "owner declared + exported").toBe(true);
    expect(WIRING).toContain("const _engPrimary = _resolvePrimaryProvider(this);");
    expect(PM).toContain("const _primaryProvider = _resolvePrimaryProvider(relay);");
    expect(WIRING).toContain('require("./relay-config-helpers")');
    expect(PM).toContain('require("./relay-config-helpers")');
  });
});
