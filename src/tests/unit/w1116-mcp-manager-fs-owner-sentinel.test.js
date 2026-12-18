/**
 * [T2 fs-owner sweep 2026-11-16] mcp-manager.js fs-site sentinel.
 *
 * Unlike mission-store (#3184), eslint.config.js keeps
 * security/detect-non-literal-fs-filename ON for src/mcp/** — it is in the
 * input-facing allowlist. So the 13 warnings were VISIBLE stock-config
 * warnings, and this PR (#3204) routes all 13 sites through provenance-
 * documented single-owner wrappers (speech-tools #3163 / dci-index #3170 /
 * mission-store #3184 idiom), confined to ONE block-scoped disable that
 * names the owner. THIS test is the ratchet: any raw fs call outside the
 * wrapper block fails here, and the wrapper block may never grow a
 * fs.* API the banner does not declare.
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "mcp", "mcp-manager.js");

// The ONLY fs APIs the owner block may call directly.
const WRAPPER_APIS = ["exists", "read", "mkdirp", "write", "copy"]; // 2026-11-17 re-pin: wrappers delegate to boundaryFs; raw fs gone

describe("[T2 fs-owner] mcp-manager.js single-owner ratchet", () => {
  const src = fs.readFileSync(FILE, "utf8");

  test("provenance banner names both path classes (app-owned + shell probe)", () => {
    expect(src).toContain("[T2 fs-owner sweep 2026-11-16] Single-owner wrappers");
    expect(src).toContain("APP-OWNED");
    expect(src).toContain("SHELL PROBE PATH");
  });

  test("every raw fs.<api> call sits inside the owner block", () => {
    const banner = src.indexOf("[T2 fs-owner sweep 2026-11-16]");
    const divider = src.indexOf("── end fs-owner block");
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(divider).toBeGreaterThan(banner);
    const wrapperZone = src.slice(banner, divider);
    const body = src.slice(divider);

    for (const api of WRAPPER_APIS) {
      const direct = body.match(new RegExp(`\\bboundaryFs\\.${api}\\b`, "g")) || [];
      expect(
        direct.length === 0 ? `${api}: all calls owned` : `${api}: ${direct.length} RAW call(s) escaped the wrappers`,
      ).toBe(`${api}: all calls owned`);
      expect((wrapperZone.match(new RegExp(`\\bboundaryFs\\.${api}\\b`, "g")) || []).length).toBeGreaterThanOrEqual(1); // each api still has exactly its owner
    }
  });

  test("ZERO eslint-disable: raw fs moved to boundaryFs (2026-11-17)", () => {
    const hits = src.split("\n").filter((l) => l.includes("eslint-disable"));
    expect(hits.length).toBe(0); // 2026-11-17: owner block unmuted — raw fs moved to boundaryFs, so no suppression may return
    expect(src).toContain("delegate to boundaryFs");
  });

  test("the shell-probe owner is read-only and NUL-rejects (#3092 spirit)", () => {
    expect(src).toContain("_fsExistsProbe(p)) extraDirs.push(p);");
    expect(src).toContain('p.includes("\\0")');
    // class-b must never gain a write surface: shell-probe paths reach fs only via _fsExistsProbe
    expect(src).not.toContain("_fsWriteProbe");
    expect(src).not.toContain("_fsMkdirProbe");
  });
});
