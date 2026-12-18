// r216 -- AME u301 entitlement-meter VIEW split lineage guard (seam-2)
// Zones lifted byte-verbatim out of entitlement-meter.js into entitlement-meter-view.js:
//   resolveNoticeHost (24L) | applyDirection (21L) | copyText+removeNode (30L)
//   | lastCapKey + bridgeCall + capKey + refundCappedTask + ackCapNotice
//     + removeCapPanel + capHeadline + capSubline + showCapPanel + syncCapPanel (178L)
// Host locals are injected through install(deps); every host call site is unchanged.
"use strict";
describe("r216-u301-entitlement-meter-view-split", () => {
  it("pins its invariants", async () => {
    const fs = require("fs");
    const path = require("path");
    const vm = require("vm");

    const ROOT = path.resolve(__dirname, "../../..");
    const HOST_P = path.join(ROOT, "src/renderer/js/entitlement-meter.js");
    const VIEW_P = path.join(ROOT, "src/renderer/js/entitlement-meter-view.js");
    const NORM_P = path.join(ROOT, "src/renderer/js/entitlement-meter-normalise.js");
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
    // [hugo debt 2026-11-20] occ() folded to single owner helpers/lineage-common.js
    // (byte-identical hand-copy x6 across the split-lineage suite); contract unchanged.
    const { occ } = require("./helpers/lineage-common");

    const host = fs.readFileSync(HOST_P, "utf8");
    const part = fs.readFileSync(VIEW_P, "utf8");
    const norm = fs.readFileSync(NORM_P, "utf8");
    const html = fs.readFileSync(HTML_P, "utf8");
    const hL = host.split("\n");
    const pL = part.split("\n");

    const FNS = [
      "resolveNoticeHost",
      "applyDirection",
      "copyText",
      "removeNode",
      "bridgeCall",
      "capKey",
      "refundCappedTask",
      "ackCapNotice",
      "removeCapPanel",
      "capHeadline",
      "capSubline",
      "showCapPanel",
      "syncCapPanel",
    ];
    const DEPS = ["T", "toCount", "normaliseCapNotice", "ensureDoc", "bridgeRef", "CAP_ID", "global"];

    // ── G1 geometry : lane target reached
    // [re-anchor 2026-11-11] budget 800→900: #1698 W1110 sweep annotated 19 catches comment-only (781→888L, zero functional change). 800 remains the ideal; 900 is the sanctioned ceiling.
    t("G1.1 host <= 900L (u301 lane target, sanctioned 2026-11-11)", hL.length <= 900, hL.length);
    t("G1.2 host >= 700L (sanity, no empty file)", hL.length >= 700, hL.length);
    t("G1.3 view part 290-320L", pL.length >= 290 && pL.length <= 320, pL.length);
    t("G1.4 host > part x2", hL.length > pL.length * 2);
    t(
      "G1.5 no BOM in host/part/normalise",
      host.charCodeAt(0) !== 0xfeff && part.charCodeAt(0) !== 0xfeff && norm.charCodeAt(0) !== 0xfeff,
    );
    t("G1.6 LF only in part", part.indexOf("\r") === -1);
    t("G1.7 LF only in host", host.indexOf("\r") === -1);

    // ── G2 zone placement
    for (const fn of FNS) {
      const decl = "function " + fn + "(";
      t("G2." + fn + " decl in part x1", occ(part, decl) === 1, occ(part, decl));
      t("G2." + fn + " decl gone from host", occ(host, decl) === 0, occ(host, decl));
      t("G2." + fn + " still wired in host", host.indexOf(fn) !== -1);
    }

    // ── G3 injection plumbing
    t(
      "G3.1 host registers the part before use",
      occ(host, "YOY_ENTITLEMENT_METER_VIEW.install(") === 1,
      occ(host, "YOY_ENTITLEMENT_METER_VIEW.install("),
    );
    t("G3.2 part exports install()", occ(part, "const api = { install };") === 1);
    for (const d of DEPS) {
      t("G3.dep " + d + " injected once", occ(part, "      " + d + ",") === 1, occ(part, "      " + d + ","));
    }
    t(
      "G3.3 no numeric line-count hardcodes in product code",
      !/L\d{3}-L\d{3}/.test(part) && !/line\s*\d{3}/i.test(part),
    );

    // ── G4 html load order : part BEFORE host (defer keeps execution order)
    const iView = html.indexOf("js/entitlement-meter-view.js");
    const iHost = html.indexOf("js/entitlement-meter.js");
    t("G4.1 view tag present x1", occ(html, 'src="js/entitlement-meter-view.js"') === 1);
    t("G4.2 host tag present x1", occ(html, 'src="js/entitlement-meter.js"') === 1);
    t("G4.3 view tag precedes host tag", iView >= 0 && iHost > iView, iView + "/" + iHost);
    t("G4.4 normalise tag still before host tag", html.indexOf("js/entitlement-meter-normalise.js") < iHost);

    // ── G5 behaviour through install(deps) in a sandbox
    function fakeEl() {
      const el = {
        id: "",
        className: "",
        textContent: "",
        title: "",
        type: "",
        dataset: {},
        children: [],
        parentNode: null,
        attrs: {},
        listeners: {},
        removed: 0,
        setAttribute: function (k, v) {
          el.attrs[k] = v;
        },
        appendChild: function (c) {
          el.children.push(c);
          c.parentNode = el;
          return c;
        },
        removeChild: function (c) {
          const i = el.children.indexOf(c);
          if (i >= 0) {
            el.children.splice(i, 1);
            c.parentNode = null;
            el.removed++;
          }
          return c;
        },
        addEventListener: function (k, f) {
          el.listeners[k] = f;
        },
      };
      return el;
    }
    function fakeDoc() {
      const body = fakeEl();
      const byId = {};
      return {
        body: body,
        byId: byId,
        createElement: function () {
          const e = fakeEl();
          e.ownerDoc = this;
          return e;
        },
        getElementById: function (id) {
          return byId[id] || null;
        },
      };
    }

    function loadPart(deps) {
      const sandbox = { module: { exports: {} }, console: console };
      sandbox.window = sandbox;
      sandbox.globalThis = sandbox;
      vm.createContext(sandbox);
      vm.runInContext(part, sandbox, { filename: "entitlement-meter-view.js" });
      const reg = sandbox.YOY_ENTITLEMENT_METER_VIEW;
      t("G5.0 part registers YOY_ENTITLEMENT_METER_VIEW", !!reg && typeof reg.install === "function");
      return reg.install(deps);
    }

    const calls = [];
    const deps = {
      T: function (k, f) {
        return f;
      },
      toCount: function (v) {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : null;
        return n !== null && isFinite(n) ? n : null;
      },
      normaliseCapNotice: function (n) {
        if (!n || typeof n !== "object") return null;
        if (!n.taskKey && n.at === undefined && !n.message) return null;
        return {
          taskKey: n.taskKey || "",
          at: n.at === undefined ? null : n.at,
          message: n.message || "",
          refundable: !!n.refundable,
          refunded: !!n.refunded,
          raw: n,
        };
      },
      ensureDoc: function (d) {
        return d || null;
      },
      bridgeRef: function () {
        return deps.__bridge;
      },
      CAP_ID: "yoy-dt-cap",
      global: {},
      __bridge: null,
    };

    const view = loadPart(deps);

    // pure decisions
    t("G5.1 capKey uses taskKey", view.capKey({ taskKey: "t9" }) === "t9", view.capKey({ taskKey: "t9" }));
    t("G5.2 capKey falls back to at", view.capKey({ at: 7 }) === "at:7", view.capKey({ at: 7 }));
    t("G5.3 capKey null-safe", view.capKey(null) === "" && view.capKey({ at: null }) === "");
    t("G5.4 capHeadline never blank", typeof view.capHeadline(null) === "string" && view.capHeadline(null).length > 4);
    t("G5.5 capHeadline prefers payload message", view.capHeadline({ message: "XYZ" }) === "XYZ");
    t("G5.6 capSubline refunded variant", view.capSubline({ refunded: true }).indexOf("1") !== -1);
    t(
      "G5.7 capSubline refundable != refunded",
      view.capSubline({ refundable: true }) !== view.capSubline({ refunded: true }),
    );
    t("G5.8 capSubline never blank", view.capSubline({}).length > 4);

    // direction
    const el1 = fakeEl();
    view.applyDirection(el1);
    t("G5.9 direction defaults to ltr", el1.attrs.dir === "ltr" && el1.attrs["data-dir"] === "ltr", el1.attrs.dir);
    const el2 = fakeEl();
    view.applyDirection(el2, null);
    const dirDeps = Object.assign({}, deps, {
      global: {
        YOY_PRICING_I18N: {
          isRTL: function () {
            return true;
          },
        },
      },
    });
    const viewRtl = loadPart(dirDeps);
    const el3 = fakeEl();
    viewRtl.applyDirection(el3);
    t("G5.10 direction honours isRTL", el3.attrs.dir === "rtl" && el3.attrs["data-dir"] === "rtl", el3.attrs.dir);
    t(
      "G5.11 direction never throws on junk",
      (function () {
        try {
          view.applyDirection(null);
          view.applyDirection({});
          return true;
        } catch (e) {
          return false;
        }
      })(),
    );

    // notice host resolution
    const ncEl = fakeEl();
    const ncDeps = Object.assign({}, deps, {
      global: {
        YOYNoticeCentre: {
          host: function () {
            return ncEl;
          },
        },
      },
    });
    const viewNc = loadPart(ncDeps);
    t("G5.12 notice host uses YOYNoticeCentre.host", viewNc.resolveNoticeHost(fakeDoc()) === ncEl);
    const dById = fakeDoc();
    const hostEl = fakeEl();
    dById.byId["acc-notice-centre-host"] = hostEl;
    t("G5.13 notice host falls back to byId", view.resolveNoticeHost(dById) === hostEl);
    t("G5.14 notice host returns null when absent", view.resolveNoticeHost(fakeDoc()) === null);

    // clipboard (W89 regression: setClipboard must win over copyToClipboard)
    let used = null;
    deps.__bridge = {
      setClipboard: function (v) {
        used = "set:" + v;
        return Promise.resolve(true);
      },
      copyToClipboard: function (v) {
        used = "copy:" + v;
        return Promise.resolve(true);
      },
    };
    t(
      "G5.15 copyText prefers setClipboard",
      (function () {
        const r = view.copyText("hi");
        return used === "set:hi" && typeof r.then === "function";
      })(),
      used,
    );
    deps.__bridge = {
      copyToClipboard: function (v) {
        used = "copy:" + v;
        return Promise.resolve(true);
      },
    };
    t(
      "G5.16 copyText falls back to copyToClipboard",
      (function () {
        view.copyText("x");
        return used === "copy:x";
      })(),
      used,
    );
    deps.__bridge = null;
    t("G5.17 copyText is fail-soft without a bridge", typeof view.copyText("z").then === "function");
    t("G5.18 copyText rejects non-strings", typeof view.copyText(null).then === "function");

    // node removal
    const dRm = fakeDoc();
    const nodeEl = fakeEl();
    const bodyEl = dRm.body;
    bodyEl.appendChild(nodeEl);
    dRm.byId["yoy-dt-cap"] = nodeEl;
    view.removeNode(dRm, "yoy-dt-cap");
    t("G5.19 removeNode detaches the node", nodeEl.parentNode === null && bodyEl.children.length === 0);
    t(
      "G5.20 removeNode is idempotent / null-safe",
      (function () {
        try {
          view.removeNode(dRm, "yoy-dt-cap");
          view.removeNode(null, "x");
          return true;
        } catch (e) {
          return false;
        }
      })(),
    );

    // cap panel paint + dedupe
    const dCap = fakeDoc();
    const noticeHostEl = fakeEl();
    const capDeps = Object.assign({}, deps, {
      ensureDoc: function (d) {
        return d || null;
      },
      global: {
        YOYNoticeCentre: {
          host: function () {
            return noticeHostEl;
          },
        },
      },
    });
    const viewCap = loadPart(capDeps);
    const first = viewCap.syncCapPanel({ taskKey: "k1", message: "capped", refundable: true }, dCap);
    t("G5.21 first cap paint shows a panel", first.shown === true, JSON.stringify(first));
    t(
      "G5.22 panel carries the cap id",
      noticeHostEl.children.some(function (c) {
        return c.id === "yoy-dt-cap";
      }),
    );
    const again = viewCap.syncCapPanel({ taskKey: "k1", message: "capped", refundable: true }, dCap);
    t("G5.23 same cap key is not repainted", again.reused === true, JSON.stringify(again));
    const cleared = viewCap.syncCapPanel(null, dCap);
    t("G5.24 null notice clears the state", cleared.shown === false, JSON.stringify(cleared));
    const afterClear = viewCap.syncCapPanel({ taskKey: "k1", message: "capped" }, dCap);
    t("G5.25 state reset repaints the same key", afterClear.shown === true, JSON.stringify(afterClear));
    t(
      "G5.26 state lives in the part, not the host",
      occ(part, "let lastCapKey = null;") === 1 && occ(host, "lastCapKey") === 0,
    );

    // async bridge contracts
    const asyncDone = [];
    deps.__bridge = {
      refundCappedEntitlementTask: function (k) {
        return Promise.resolve({ success: true, refunded: "2", used: "5", reason: "cap" });
      },
      ackEntitlementCapNotice: function () {
        return Promise.resolve({ success: true, acknowledged: 1 });
      },
    };
    const viewA = loadPart(deps);
    viewA
      .refundCappedTask("k1")
      .then(function (r) {
        t(
          "G5.27 refundCappedTask normalises refunded count",
          r.refunded === 2 && r.ok === true && r.used === 5,
          JSON.stringify(r),
        );
        return viewA.ackCapNotice();
      })
      .then(function (r2) {
        t("G5.28 ackCapNotice reports acknowledged", r2.ok === true && r2.acknowledged === 1, JSON.stringify(r2));
      })
      .then(function () {
        deps.__bridge = null;
        const viewB = loadPart(deps);
        return viewB.bridgeCall("nope").then(function (v) {
          t("G5.29 bridgeCall resolves null without a bridge", v === null);
          return viewB.refundCappedTask("k").then(function (r) {
            t("G5.30 refundCappedTask fail-soft shape", r.ok === false && r.refunded === 0, JSON.stringify(r));
          });
        });
      })
      .then(function () {
        console.log("\nr216 result: " + pass + " PASS / " + fail + " FAIL");
        if (fail === 0 ? 0 : 1) {
          throw new Error("guard reported failure");
        }
      })
      .catch(function (e) {
        console.log("FAIL async section threw :: " + (e && e.message));
        console.log("\nr216 result: " + pass + " PASS / " + (fail + 1) + " FAIL");
        if (1) {
          throw new Error("guard reported failure");
        }
      });
  });
});
