// r215 -- AME u301 entitlement-meter normalise/format split lineage guard
// Zone: CANONICAL_OPTIONS + toCount + copyOption + normaliseCapNotice + normaliseMeter
//       + meterState + formatMeterText + meterTooltip + ensureOptions
//       + fallbackWallMessage + normaliseWallNotice + referralShareText  (223L)
// Lifted byte-verbatim from entitlement-meter.js L111-333 @ 8fca35678 into
// entitlement-meter-normalise.js, wrapped in install(deps) (host locals injected).
"use strict";
describe("r215-u301-entitlement-meter-normalise-split", () => {
  it("pins its invariants", async () => {
    const fs = require("fs");
    const path = require("path");
    const vm = require("vm");
    // [hugo debt 2026-11-20] occ() folded to single owner helpers/lineage-common.js
    // (byte-identical hand-copy x6 across the split-lineage suite); body moved, contract unchanged.
    const { occ } = require("./helpers/lineage-common");

    const ROOT = path.resolve(__dirname, "../../..");
    const HOST_P = path.join(ROOT, "src/renderer/js/entitlement-meter.js");
    const PART_P = path.join(ROOT, "src/renderer/js/entitlement-meter-normalise.js");
    const HTML_P = path.join(ROOT, "src/renderer/index.html");

    let pass = 0,
      fail = 0;
    function t(name, cond, extra) {
      if (cond) {
        pass++;
        console.log("PASS " + name);
      } else {
        fail++;
        console.log("FAIL " + name + (extra === undefined ? "" : " :: " + String(extra)));
      }
    }

    const host = fs.readFileSync(HOST_P, "utf8");
    const part = fs.readFileSync(PART_P, "utf8");
    const html = fs.readFileSync(HTML_P, "utf8");
    const hL = host.split("\n");
    const pL = part.split("\n");

    const FNS = [
      "toCount",
      "copyOption",
      "normaliseCapNotice",
      "normaliseMeter",
      "meterState",
      "formatMeterText",
      "meterTooltip",
      "ensureOptions",
      "fallbackWallMessage",
      "normaliseWallNotice",
      "referralShareText",
    ];

    // ── G1 geometry (interim ratchet; host target is <=800 after later seams)
    t("G1.1 host trimmed to <=1000L", hL.length <= 1000, hL.length);
    t(
      "G1.2 host <=890L (band widened for W351b verify meter, Boss-sanctioned)",
      hL.length <= 890 && hL.length >= 650,
      hL.length,
    ); // 2026-11-09 800→890 declared
    t("G1.3 part 255-275L", pL.length >= 255 && pL.length <= 275, pL.length);
    t("G1.4 host > part x2", hL.length > pL.length * 2);
    t("G1.5 no BOM in either file", host.charCodeAt(0) !== 0xfeff && part.charCodeAt(0) !== 0xfeff);
    t("G1.6 LF only in part", part.indexOf("\r") === -1);

    // ── G2 zone placement: declarations moved out, call sites kept
    for (const fn of FNS) {
      const decl = "function " + fn + "(";
      t("G2." + fn + " decl in part x1", occ(part, decl) === 1, occ(part, decl));
      t("G2." + fn + " decl gone from host", occ(host, decl) === 0, occ(host, decl));
      t("G2." + fn + " still referenced by host", host.indexOf(fn) !== -1);
    }
    t(
      "G3.1 CANONICAL_OPTIONS declared only in part",
      occ(part, "const CANONICAL_OPTIONS = Object.freeze({") === 1 &&
        occ(host, "const CANONICAL_OPTIONS = Object.freeze({") === 0,
    );

    // ── G4 wiring: single install call + single destructuring, byte-identical call sites
    t("G4.1 host calls install exactly once", occ(host, "global.YOY_ENTITLEMENT_METER_NORMALISE.install({") === 1);
    t(
      "G4.2 host destructures all 12 bindings",
      occ(host, "  } = EMNormalise;") === 1 &&
        FNS.concat(["CANONICAL_OPTIONS"]).every((n) => occ(host, "\n    " + n + ",\n") >= 1),
    );
    t(
      "G4.3 host injects the four deps",
      occ(host, "    T: T,") === 1 &&
        occ(host, "    BASE_SHARE_URL: BASE_SHARE_URL,") === 1 &&
        occ(host, "    WALL_ACTIONS: WALL_ACTIONS,") === 1 &&
        occ(host, "    getTeachPlan: () => normaliseTeachPlan,") === 1,
    );
    t(
      "G4.4 part exposes exactly one global",
      occ(part, "global.YOY_ENTITLEMENT_METER_NORMALISE = { install: install };") === 1,
    );
    t(
      "G4.5 part never touches DOM/bridge",
      part.indexOf("document") === -1 && part.indexOf("bridgeRef") === -1 && part.indexOf("setTimeout") === -1,
    );

    // ── G5 index.html load order
    const idxPart = html.indexOf("js/entitlement-meter-normalise.js");
    const idxHost = html.indexOf('js/entitlement-meter.js"');
    t("G5.1 part tag present exactly once", occ(html, "js/entitlement-meter-normalise.js") === 1);
    t("G5.2 host tag present exactly once", occ(html, 'js/entitlement-meter.js"') === 1);
    t("G5.3 part loads before host", idxPart !== -1 && idxHost !== -1 && idxPart < idxHost, idxPart + " vs " + idxHost);
    t(
      "G5.4 defer preserved on both",
      html.indexOf('<script defer src="js/entitlement-meter-normalise.js"></script>') !== -1,
    );

    // ── G6 runtime: install(deps) behaviour (the actual contract)
    const sandbox = { console: console };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    let teachCalls = 0;
    const T_STUB = (key, fallback, vars) => {
      if (key === "meter.pill" && vars) return "PILL " + vars.used + "/" + vars.limit;
      return fallback;
    };
    let api = null;
    let loadErr = null;
    try {
      vm.runInNewContext(part, sandbox, { filename: "entitlement-meter-normalise.js" });
      api = sandbox.YOY_ENTITLEMENT_METER_NORMALISE.install({
        T: T_STUB,
        BASE_SHARE_URL: "https://yoy.ai/r/",
        WALL_ACTIONS: Object.freeze(["teach", "trial", "refer"]),
        getTeachPlan: () => (raw) => {
          teachCalls++;
          return { steps: [], src: raw };
        },
      });
    } catch (e) {
      loadErr = e;
    }
    t("G6.1 part evaluates + install() returns api", api !== null, loadErr && loadErr.message);
    t("G6.2 api exposes all 12 members", api !== null && FNS.every((n) => typeof api[n] === "function"));
    t(
      "G6.3 api exposes CANONICAL_OPTIONS with 3 frozen choices",
      api !== null && Object.keys(api.CANONICAL_OPTIONS).join(",") === "teach,trial,refer",
    );

    if (api) {
      // meter normalisation ladder
      const okMeter = api.normaliseMeter({ used: 3, limit: 5 });
      t(
        "G6.4 meter 3/5 -> ok, remaining 2",
        okMeter.state === "ok" && okMeter.remaining === 2 && okMeter.visible === true,
      );
      const warnMeter = api.normaliseMeter({ used: 4, limit: 5 });
      t(
        "G6.5 meter 4/5 -> warn + lastOne text",
        warnMeter.state === "warn" && api.formatMeterText({ used: 4, limit: 5 }).indexOf("4/5") !== -1,
      );
      const gone = api.normaliseMeter({ used: 5, limit: 5 });
      t("G6.6 meter 5/5 -> exhausted", gone.state === "exhausted" && gone.remaining === 0);
      t(
        "G6.7 junk meter stays hidden (no guessed quota)",
        api.normaliseMeter(null).state === "hidden" && api.normaliseMeter({ used: "x", limit: 5 }).visible === false,
      );
      t(
        "G6.8 host T() injection reaches the pill",
        api.formatMeterText({ used: 3, limit: 5 }) === "PILL 3/5",
        api.formatMeterText({ used: 3, limit: 5 }),
      );
      t("G6.9 toCount coercion", api.toCount("7") === 7 && api.toCount(-1) === null && api.toCount("nope") === null);

      // cap notice (Launch Bible 4/5: never silent)
      const cap = api.normaliseCapNotice({ taskKey: "t1", at: "5", refunded: true, message: "m" });
      t(
        "G6.10 cap notice normalised",
        cap && cap.taskKey === "t1" && cap.at === 5 && cap.refunded === true && cap.refundable === false,
      );
      t(
        "G6.11 garbage cap notice -> null",
        api.normaliseCapNotice(null) === null && api.normaliseCapNotice("x") === null,
      );

      // the wall: always three choices, canonical order
      const opts = api.ensureOptions([]);
      t(
        "G6.12 empty payload still yields 3 canonical options",
        opts.length === 3 && opts.map((o) => o.id).join(",") === "teach,trial,refer",
      );
      const mixed = api.ensureOptions([{ id: "TRIAL", label: "  try  " }, { id: "bogus" }]);
      t(
        "G6.13 supplied wins, bogus dropped, order canonical",
        mixed.length === 3 &&
          mixed[1].id === "trial" &&
          mixed[1].label === "try" &&
          mixed[1].requiresCard === true &&
          mixed.map((o) => o.id).join(",") === "teach,trial,refer",
      );
      const wall = api.normaliseWallNotice({ used: 5, limit: 5 });
      t(
        "G6.14 wall notice never silent (message + 3 actions)",
        typeof wall.message === "string" &&
          wall.message.length > 0 &&
          wall.actions.join(",") === "teach,trial,refer" &&
          wall.type === "deep_task_wall",
      );
      t(
        "G6.15 lazy teach-plan dep injected and used (call count " + teachCalls + ")",
        teachCalls === 1 && wall.teachPlan && Array.isArray(wall.teachPlan.steps),
      );
      t(
        "G6.16 copyOption localises through injected T",
        api.copyOption(api.CANONICAL_OPTIONS.teach).requiresCard === false &&
          api.copyOption(api.CANONICAL_OPTIONS.teach).label === "免費教我手動做",
      );

      // referral share text
      const share = api.referralShareText("abc");
      t("G6.17 referral share uses injected BASE_SHARE_URL", share.indexOf("https://yoy.ai/r/ABC") !== -1, share);
      t("G6.18 referral share blank for blank code", api.referralShareText("") === "");
      t(
        "G6.19 meterState ladder",
        api.meterState({ visible: false }) === "hidden" &&
          api.meterState({ visible: true }) === "ok" &&
          api.meterState({ visible: true, warn: true }) === "warn" &&
          api.meterState({ visible: true, exhausted: true }) === "exhausted",
      );
    }

    console.log("\nr215: " + pass + " PASS / " + fail + " FAIL");
    if (fail > 0)
      if (1) {
        throw new Error("guard reported failure");
      }
  });
});
