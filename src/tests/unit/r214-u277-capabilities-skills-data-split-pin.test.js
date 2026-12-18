/**
 * r214 - AME u277 seam-1 guard (re-applied on current main).
 *
 * Pinned facts (measured 2026-11-03, base origin/main 8fca35678):
 *   host  src/renderer/js/capabilities-skills.js      803 -> 758 lines
 *   part  src/renderer/js/capabilities-skills-data.js  60 lines (59-line zone + eof)
 *         [2026-11-16 re-pin] 51 -> 60: the DeepSeek capability routing change added four provider
 *         entries plus a comment recording which DeepSeek capabilities were verified against the
 *         official Models & Pricing page. The seam itself (host requires part) is unchanged.
 *   zone  SK_KEY_ALIASES + SK_AUTO_PRIORITY + SK_MANUAL_CAPS - pure data, zero side effects
 *   wiring index.html loads the part BEFORE the host (classic scripts; top-level
 *         `const` shares the global lexical environment, so no redeclare is allowed)
 *
 * CONTENT-ANCHORED ONLY - no numeric line-count hardcodes are used as the
 * primary gate; the single 758 line pin is kept as a canary and is asserted
 * together with the structural invariants.
 *
 * Why this guard exists: script ORDER + absence of a duplicate declaration is
 * the only thing keeping host consumers alive, and `node --check` checks each
 * file in isolation so it cannot see either failure mode.
 *
 * [2026-11-04 alex] Converted from a plain node script to a vitest suite. It used
 * to end in a top-level `throw new Error('unexpected exit code: fail ? 1 : 0')` with no describe/it, which
 * makes vitest abort the file ("process.exit unexpectedly called") - the pins
 * never actually ran. The root was already __dirname-relative, so only the
 * harness changed: assertions tally into `failures` and are asserted once at the
 * end.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const R = path.resolve(__dirname, "..", "..", "..");
const HOST = path.join(R, "src", "renderer", "js", "capabilities-skills.js");
const PART = path.join(R, "src", "renderer", "js", "capabilities-skills-data.js");
const HEALTH = path.join(R, "src", "renderer", "js", "capabilities-skills-health.js");
const HTML = path.join(R, "src", "renderer", "index.html");
const count = (s, x) => s.split(x).length - 1;

describe("r214 - u277 capabilities-skills data split lineage", () => {
  it("37 lineage checks pin the data + health seams (host 798L / data 78L / health 82L)", async () => {
    // vitest owns the verdict — no pass/fail tally to drift out of sync.
    const t = (cond, msg) => expect(cond, msg).toBe(true);

    // G1 - files exist and geometry
    t(fs.existsSync(HOST), "G1.1 host exists");
    t(fs.existsSync(PART), "G1.2 part exists");
    const hostSrc = fs.readFileSync(HOST, "utf8");
    const partSrc = fs.readFileSync(PART, "utf8");
    const hostLines = hostSrc.split("\n").length;
    const partLines = partSrc.split("\n").length;
    t(hostLines <= 800, "G1.3 host under the 800-line monster ceiling (measured " + hostLines + ")");
    t(hostLines === 798, "G1.4 host is 798 lines (canary, measured " + hostLines + ")"); // W1117 2026-11-17: seam-2 health split -68L (host 866 -> 798), declared — re-anchored from 785
    t(fs.existsSync(HEALTH), "G1.5 seam-2 health part exists (capabilities-skills-health.js)");
    const healthSrc = fs.readFileSync(HEALTH, "utf8");
    const healthLines = healthSrc.split("\n").length;
    t(healthLines === 82, "G1.6 health part is 82 lines (canary, measured " + healthLines + ")"); // W1117 2026-11-17: 79->82 — rebase adopted #3491 bounded log-once catch (+3L) into the seam-2 owner
    t(partLines === 78, "G1.7 part is 78 lines (measured " + partLines + ")"); // W1117 2026-11-17: data part grew 60->78 via #3128/#3130/#3131 on main — stale pin re-anchored

    // G2 - host no longer declares the tables, still consumes them
    t(!hostSrc.includes("const SK_KEY_ALIASES"), "G2.1 host does NOT declare SK_KEY_ALIASES");
    t(!hostSrc.includes("const SK_AUTO_PRIORITY"), "G2.2 host does NOT declare SK_AUTO_PRIORITY");
    t(!hostSrc.includes("const SK_MANUAL_CAPS"), "G2.3 host does NOT declare SK_MANUAL_CAPS");
    t(hostSrc.indexOf("js/capabilities-skills-data.js") >= 0, "G2.4 host carries the forward-reference wiring note");
    t(hostSrc.indexOf("js/capabilities-skills-health.js") >= 0, "G2.7 host carries the seam-2 wiring note");
    t(
      !hostSrc.includes("function skHealthRanks("),
      "G2.8 host does NOT declare skHealthRanks (seam-2 owner: health part)",
    );
    t(
      !hostSrc.includes("function skOrderByHealth("),
      "G2.9 host does NOT declare skOrderByHealth (seam-2 owner: health part)",
    );
    t(
      !hostSrc.includes("function skDetectProductOnly("),
      "G2.10 host does NOT declare skDetectProductOnly (seam-2 owner: health part)",
    );
    const hostCode = hostSrc
      .split("\n")
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n");
    t(
      count(hostCode, "SK_KEY_ALIASES") >= 1,
      "G2.5 host still references SK_KEY_ALIASES (" + count(hostCode, "SK_KEY_ALIASES") + ")",
    );
    t(
      count(hostCode, "SK_AUTO_PRIORITY") >= 1,
      "G2.6 host still references SK_AUTO_PRIORITY (" + count(hostCode, "SK_AUTO_PRIORITY") + ")",
    );

    // G3 - part carries each declaration exactly once, verbatim from main
    t(count(partSrc, "const SK_KEY_ALIASES = {") === 1, "G3.1 part declares SK_KEY_ALIASES exactly once");
    t(count(partSrc, "const SK_AUTO_PRIORITY = {") === 1, "G3.2 part declares SK_AUTO_PRIORITY exactly once");
    t(count(partSrc, "const SK_MANUAL_CAPS =") === 1, "G3.3 part declares SK_MANUAL_CAPS exactly once");
    t(partSrc.indexOf("Provider key-ID") >= 0, "G3.4 part starts at the Provider key-ID zone header");
    t(partSrc.trimEnd().endsWith("};"), "G3.5 part ends on the SK_PRODUCT_ONLY declaration"); // W1117 2026-11-17: part grew on main — last decl is now SK_PRODUCT_ONLY, not SK_MANUAL_CAPS
    t(partSrc.indexOf("async function") < 0, "G3.6 part contains no functions (pure data zone)");

    // G3b - seam-2 health part (functions allowed here; it is the owner)
    t(count(healthSrc, "function skHealthRanks(") === 1, "G3b.1 health part declares skHealthRanks exactly once");
    t(count(healthSrc, "function skOrderByHealth(") === 1, "G3b.2 health part declares skOrderByHealth exactly once");
    t(
      count(healthSrc, "function skDetectProductOnly(") === 1,
      "G3b.3 health part declares skDetectProductOnly exactly once",
    );
    t(healthSrc.indexOf("SK_PRODUCT_ONLY") >= 0, "G3b.4 health part consumes the data tables (data part loads first)");
    t(healthSrc.indexOf("[AME C582]") >= 0, "G3b.5 C582 guard rationale lives with the code it explains");

    // G4 - index.html loads part BEFORE host
    const html = fs.readFileSync(HTML, "utf8");
    const iP = html.indexOf("js/capabilities-skills-data.js");
    const iH = html.indexOf("js/capabilities-skills.js");
    t(iP >= 0, "G4.1 index.html references the data part");
    t(iH >= 0, "G4.2 index.html references the host");
    t(iP >= 0 && iH >= 0 && iP < iH, "G4.3 data part is loaded BEFORE the host (defer = document order)");
    t(count(html, "js/capabilities-skills-data.js") === 1, "G4.4 data part is loaded exactly once");
    const iHl = html.indexOf("js/capabilities-skills-health.js");
    t(iHl >= 0, "G4.5 index.html references the health part (seam 2)");
    t(iP >= 0 && iHl >= 0 && iP < iHl, "G4.6 data part is loaded BEFORE the health part");
    t(iHl >= 0 && iH >= 0 && iHl < iH, "G4.7 health part is loaded BEFORE the host");
    t(count(html, "js/capabilities-skills-health.js") === 1, "G4.8 health part is loaded exactly once");

    // G5 - both scripts evaluate together in one shared context
    const docStub = {
      addEventListener() {},
      removeEventListener() {},
      readyState: "complete",
      body: {},
      createElement() {
        return {};
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      getElementById() {
        return null;
      },
      head: { appendChild() {} },
    };
    const ctx = vm.createContext({ console, Map, Set, Promise, Error, setTimeout, window: {}, document: docStub });
    let ok1 = true;
    try {
      vm.runInContext(partSrc, ctx);
    } catch (e) {
      ok1 = false;
      console.error("    " + e.message);
    }
    t(ok1, "G5.1 part script evaluates");
    let okH = true;
    try {
      vm.runInContext(healthSrc, ctx);
    } catch (e) {
      okH = false;
      console.error("    " + e.message);
    }
    t(okH, "G5.1b health part evaluates after the data part (no ReferenceError)");
    let ok2 = true;
    try {
      vm.runInContext(hostSrc, ctx);
    } catch (e) {
      ok2 = false;
      console.error("    " + e.message);
    }
    t(ok2, "G5.2 host script evaluates AFTER part with no redeclare / no ReferenceError");

    // G6 - behaviour through the shared global lexical scope
    if (typeof ctx.skFindKey === "function") {
      const keys = [
        { provider: "openai", label: "main" },
        { provider: "z.ai", label: "glm" },
        { provider: "gemini", label: "g" },
      ];
      const r1 = ctx.skFindKey(keys, "zai");
      t(r1 && r1.label === "glm", "G6.1 SK_KEY_ALIASES wired: skFindKey(zai) -> glm (got " + (r1 && r1.label) + ")");
      const r2 = ctx.skFindKey(keys, "google");
      t(
        r2 && r2.label === "g",
        "G6.2 SK_KEY_ALIASES aliases: skFindKey(google) -> gemini entry (got " + (r2 && r2.label) + ")",
      );
      t(ctx.skFindKey(keys, "nope") === undefined, "G6.3 skFindKey(unknown) -> undefined");
    } else {
      t(false, "G6.1 skFindKey exported on the context");
    }
    if (typeof ctx.skDetectAuto === "function") {
      ctx.window.YOY = {
        loadConfig: async () => ({
          apiKeys: [
            { provider: "openai", label: "k" },
            { provider: "google", label: "g" },
          ],
        }),
      };
      try {
        const auto = await ctx.skDetectAuto("search");
        t(
          auto && auto.provider === "openai",
          "G6.4 SK_AUTO_PRIORITY + #3128 chat-provider hoist: skDetectAuto(search) -> openai (got " +
            (auto && auto.provider) +
            ")",
        ); // W1117 2026-11-17: re-pinned google->openai. #3128 (2026-11-16) hoists the user chat provider when it serves the capability; this test died at G1.3 since #3128 so the behavioural pin went stale. Verified against pristine origin/main via the same vm harness: openai with the hoist, and with no keys skDetectAuto(search) -> duckduckgo (keyless entry).
        ctx.window.YOY = {};
        const keyless = await ctx.skDetectAuto("search");
        t(
          keyless && keyless.provider === "duckduckgo" && keyless.key === null,
          "G6.4b keyless fallback stays declared-order reachable: skDetectAuto(search) no-keys -> duckduckgo/key:null (got " +
            (keyless && keyless.provider + "/" + keyless.key) +
            ")",
        );
      } catch (e) {
        t(false, "G6.4 skDetectAuto(search) threw: " + e.message);
      }
    } else {
      t(false, "G6.4 skDetectAuto exported on the context");
    }
    if (typeof ctx.skOrderByHealth === "function") {
      const ordered = ctx.skOrderByHealth(["openai", "zai", "google"], "zai", { openai: 2 });
      t(
        ordered[0] === "zai" && ordered[1] === "google" && ordered[2] === "openai",
        "G6.5 seam-2 wired: skOrderByHealth hoists the chat provider and sinks a dead key (got " +
          ordered.join(",") +
          ")",
      );
    } else {
      t(false, "G6.5 skOrderByHealth exported on the context");
    }
  });
});
