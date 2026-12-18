// r182 - AME u264 seam-1 guard: prompt-tail injections lifted into prompt-injection-tail.js
// Zone L308-330 (23L: playbook hint try/catch + prefs + health + reentry) lifted BYTE-VERBATIM;
// host 1763 -> 1743. Node-style guard (no vitest dependency): run with `node <this file>`.
describe("r182-u264-prompt-injection-tail-split", () => {
  it("pins its invariants", async () => {
    const fs = require("fs");
    const path = require("path");
    const crypto = require("crypto");
    const assert = require("assert");

    const ROOT = path.join(__dirname, "..", "..", "runtime", "sdk") + path.sep;
    const HOST = ROOT + "agent-run-inner.js";
    const PART = ROOT + "prompt-injection-tail.js";

    const ZONE_SHA1 = "7783653b55823d3a00b8445b6e88c2966d519957"; // r182 debt beat: bounded trail log in hint catch
    const ZONE_LINES = 38; // r182 debt beat: hint catch got a bounded trail log (was 33)
    const HOST_CEIL = 1647; // re-based at u264 seam-4 (f0118)
    const FN_OPEN = "function applyPromptInjections({ text, systemPrompt }) {";
    const FN_END = "  return systemPrompt;";
    const WIRE = "systemPrompt = applyPromptInjections.call(this, { text, systemPrompt });";
    const A_START = "  // \u2500\u2500 [Procedural Memory R&D 2026-09-16] Advisory playbook hints";
    const A_END = "  systemPrompt += getReentryInjectionBrief(this.dataDir);";

    const occ = (s, sub) => s.split(sub).length - 1;
    const host = fs.readFileSync(HOST, "utf8");
    const part = fs.readFileSync(PART, "utf8");
    const mod = require(PART);

    const tests = [];
    const t = (name, fn) => tests.push([name, fn]);

    function zoneLines() {
      const lines = part.split("\n");
      const s = lines.indexOf(FN_OPEN) + 1;
      const e = lines.indexOf(FN_END, s);
      assert(s > 0, "function opener not found in part");
      assert(e > s, "function terminator not found in part");
      return lines.slice(s, e);
    }

    // ---------------------------------------------------------------- G1
    t("G1 part exists, LF-only, no BOM, trailing newline", function () {
      assert(fs.existsSync(PART), "part missing: " + PART);
      assert(part.indexOf(String.fromCharCode(13)) < 0, "part has CR");
      assert(part.charCodeAt(0) !== 0xfeff, "part has BOM");
      assert(part.endsWith("\n"), "part must end with newline");
    });

    // ---------------------------------------------------------------- G2
    t("G2 provenance header pinned", function () {
      assert(part.indexOf("AME u264 seam-1") >= 0, "missing seam id");
      assert(part.indexOf("L308-L330") >= 0, "missing zone range");
      assert(part.indexOf("zone sha1 ") >= 0, "missing sha pin");
      assert(part.indexOf("BYTE-VERBATIM") >= 0, "missing byte-verbatim note");
      assert(part.indexOf("zero behaviour change") >= 0, "missing behaviour note");
      assert(part.indexOf("this") >= 0, "missing `this` contract note");
    });

    // ---------------------------------------------------------------- G3
    t("G3 zone sha1 recomputed from part matches pin", function () {
      const zone = zoneLines();
      assert(zone.length === ZONE_LINES, "zone lines = " + zone.length + ", expected " + ZONE_LINES);
      const sha = crypto.createHash("sha1").update(zone.join("\n"), "utf8").digest("hex");
      assert(sha === ZONE_SHA1, "zone sha1 = " + sha + " != " + ZONE_SHA1);
    });

    // ---------------------------------------------------------------- G4
    t("G4 zone anchors removed from host, 0 residual injections", function () {
      assert(occ(host, A_START) === 0, "playbook-hint anchor still in host");
      assert(occ(host, A_END) === 0, "reentry briefing line still in host");
      assert(
        occ(host, "getUserPrefsInjection(this)") === 0,
        "prefs call still in host (got " + occ(host, "getUserPrefsInjection(this)") + ")",
      );
      assert(occ(part, "getUserPrefsInjection(this)") === 1, "prefs call missing from part");
      assert(occ(host, "getHealthInjection()") === 0, "health injection call still in host");
    });

    // ---------------------------------------------------------------- G5
    t("G5 host wiring: 1 require + 1 .call(this) site, require after reentry", function () {
      assert(
        occ(host, 'require("./prompt-injection-tail")') === 1,
        "require count = " + occ(host, 'require("./prompt-injection-tail")'),
      );
      assert(occ(host, WIRE) === 1, "wiring call count = " + occ(host, WIRE));
      assert(
        occ(host, "applyPromptInjections") === 2,
        "applyPromptInjections refs = " + occ(host, "applyPromptInjections") + " (require + call)",
      );
      const iReq = host.indexOf('require("./preplay-transition")'); // [seam-14] reentry-injection import dropped (dead since seam-13/14 hygiene); anchor = latest surviving header dep
      const iWire = host.indexOf('require("./prompt-injection-tail")');
      const iFn = host.indexOf("async function runInner");
      assert(iReq >= 0 && iWire > iReq, "part require must follow preplay-transition require [seam-14 rebase]");
      assert(iWire < iFn, "part require must precede runInner");
    });

    // ---------------------------------------------------------------- G6
    t("G6 injection order preserved inside part", function () {
      const iPb = part.indexOf("this.getPlaybookHint(text)");
      const iPrefs = part.indexOf("getUserPrefsInjection(this)");
      const iHealth = part.indexOf("getHealthInjection()");
      const iReentry = part.indexOf("getReentryInjectionBrief(this.dataDir)");
      assert(
        iPb > 0 && iPrefs > iPb && iHealth > iPrefs && iReentry > iHealth,
        "order broken: pb=" + iPb + " prefs=" + iPrefs + " health=" + iHealth + " reentry=" + iReentry,
      );
    });

    // ---------------------------------------------------------------- G7
    t("G7 this.* contract preserved byte-for-byte in zone", function () {
      const zone = zoneLines().join("\n"); // scope to zone only — header comment mentions this.dataDir too
      assert(
        occ(zone, "this.getPlaybookHint(text)") === 1,
        "getPlaybookHint ref count = " + occ(zone, "this.getPlaybookHint(text)"),
      );
      assert(occ(zone, "this.dataDir") === 1, "this.dataDir count = " + occ(zone, "this.dataDir"));
      assert(occ(zone, "this.") === 2, "unexpected this.* count in zone = " + occ(zone, "this."));
      assert(
        occ(part, "this.getPlaybookHint") === 2,
        "header+zone must describe the same contract (got " + occ(part, "this.getPlaybookHint") + ")",
      );
    });

    // ---------------------------------------------------------------- G8
    t("G8 playbook hints non-fatal via bounded trail (IRON RULE) + zero require/async in zone", function () {
      const zone = zoneLines().join("\n");
      assert(zone.indexOf("try {") >= 0, "try block lost");
      assert(zone.indexOf("} catch (e) {") >= 0, "catch block lost");
      assert(occ(zone, "logger.warn(") === 1, "trail must stay bounded (exactly 1 logger.warn)");
      assert(zone.indexOf("IRON RULE: hints are silent") >= 0, "IRON RULE comment lost");
      assert(occ(zone, "require(") === 0, "zone must be self-contained (0 require)");
      assert(zone.indexOf("async") < 0 && zone.indexOf("await") < 0, "zone must not be async");
    });

    // ---------------------------------------------------------------- G9
    t("G9 host consumers still receive the injected prompt", function () {
      const iWire = host.indexOf(WIRE);
      const iFinal = host.indexOf("const finalSystemPrompt = systemPromptOverride || systemPrompt;");
      const iQg = host.indexOf(
        "runQualityGuardianPreCall(this, { systemPrompt, messages, tier, estimateRequestTokens });",
      );
      assert(iWire > 0, "wiring call missing");
      assert(iFinal > iWire, "finalSystemPrompt must be derived AFTER injections");
      assert(iQg > iFinal, "quality guardian must run after final prompt");
      assert(
        occ(host, "const finalSystemPrompt") === 1,
        "finalSystemPrompt decl count = " + occ(host, "const finalSystemPrompt"),
      );
    });

    // ---------------------------------------------------------------- G10
    t("G10 behaviour: hint appended AFTER base prompt, cache-friendly", function () {
      const ctx = {
        getPlaybookHint: function () {
          return "PB-HINT";
        },
        dataDir: ROOT,
      };
      const out = mod.applyPromptInjections.call(ctx, { text: "hello", systemPrompt: "BASE" });
      assert(typeof out === "string", "must return a string");
      assert(out.indexOf("BASE") === 0, "base prompt must stay at the front (prompt-cache invariant)");
      assert(out.indexOf("PB-HINT") > 0, "playbook hint must be appended");
    });

    t("G10b behaviour: throwing hint provider is swallowed (never fatal)", function () {
      const ctx = {
        getPlaybookHint: function () {
          throw new Error("boom");
        },
        dataDir: ROOT,
      };
      const out = mod.applyPromptInjections.call(ctx, { text: "hello", systemPrompt: "BASE" });
      assert(typeof out === "string", "must still return a string");
      assert(out.indexOf("BASE") === 0, "base prompt preserved on failure path");
    });

    // ---------------------------------------------------------------- G11
    t("G11 ratchet: host <= " + HOST_CEIL + ", part <= 120, single runInner, LF-only", function () {
      const hl = host.split("\n").length - 1;
      const pl = part.split("\n").length - 1;
      assert(hl <= HOST_CEIL, "host lines = " + hl + " > ceiling " + HOST_CEIL);
      assert(pl <= 120, "part lines = " + pl);
      assert(host.indexOf(String.fromCharCode(13)) < 0, "host has CR");
      assert(
        occ(host, "async function runInner({") === 1,
        "runInner decl count = " + occ(host, "async function runInner({"),
      );
      assert(/^module\.exports = \{ runInner \};$/m.test(host), "host module.exports broken");
    });

    // ---------------------------------------------------------------- G12
    t("G12 module shape: exactly one export, callable", function () {
      assert(typeof mod === "object" && mod !== null, "module must export an object");
      assert(Object.keys(mod).length === 1, "expected 1 export, got " + Object.keys(mod).join(","));
      assert(typeof mod.applyPromptInjections === "function", "applyPromptInjections missing");
      assert(mod.applyPromptInjections.length === 1, "arity = " + mod.applyPromptInjections.length);
    });

    // ---------------------------------------------------------------- runner
    let pass = 0,
      fail = 0;
    tests.forEach(function (pair) {
      try {
        pair[1]();
        console.log("  PASS " + pair[0]);
        pass++;
      } catch (e) {
        console.log("  FAIL " + pair[0] + " :: " + e.message);
        fail++;
      }
    });
    console.log("");
    console.log("r182: " + pass + "/" + tests.length + " passed, " + fail + " failed");
    if (fail === 0 ? 0 : 1) {
      throw new Error("guard reported failure");
    }
  });
});
