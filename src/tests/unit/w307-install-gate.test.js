/**
 * [W307] INSTALL-FIRST GATE — unit tests
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2 / W307
 * Rule under test: install-first onboarding.
 *   Mobile/tablet (incl. desktop-mode iPad): BLOCKING gate, no browser escape.
 *   Desktop: ONE-TIME three-way chooser (install / browser / phone), persisted.
 *
 * A. Source assertions: W307 decision block in chat.js (blocking arm, chooser arm)
 * B. Chooser logic: extract _showW307DesktopChooser, run in stub DOM, verify
 *    three options, persistence key, one-time guard, install path calls triggerInstall
 * C. Regression: skipInstallGate still NO-OP (no escape), iOS wizard intact
 *    (••• → Share → Add to Home Screen, iPad maxTouchPoints), W304/W306 markers intact
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const chatJs = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "chat.js"), "utf8");
const indexHtml = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "index.html"), "utf8");

const W307_MARK = "// ── [W307 2026-11-02] INSTALL-FIRST GATE (mobile arm)";
const DESKTOP_MARK = "// ── [W307 2026-11-02] INSTALL-FIRST GATE (desktop arm)";
const CHOOSER_MARK = "// ── [W307 2026-11-02] DESKTOP THREE-WAY CHOOSER";

function sliceModule(src, mark, endMark) {
  const s = src.indexOf(mark);
  if (s < 0) return "";
  const e = endMark ? src.indexOf(endMark, s) : -1;
  return e > s ? src.slice(s, e) : src.slice(s);
}

// ── Stub DOM ────────────────────────────────────────────────────────────────
// innerHTML setter parses tags carrying id="…" so children become addressable
// (mirrors what a real browser does when the chooser sets card.innerHTML).
// `id` is settable: assigning re-keys the registry (createElement→id pattern).
function makeStubDom() {
  const els = {};
  const store = {};
  function el(id) {
    let _id = id;
    const e = {
      style: {},
      children: [],
      textContent: "",
      get id() {
        return _id;
      },
      set id(v) {
        delete els[_id];
        _id = v;
        els[v] = e;
      },
      get innerHTML() {
        return e._html || "";
      },
      set innerHTML(v) {
        e._html = v;
        const re = /<(button|div|span)\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g;
        let m;
        while ((m = re.exec(v))) {
          if (!els[m[2]]) {
            const c = el(m[2]);
            c._html = m[3];
          }
        }
      },
      appendChild(c) {
        this.children.push(c);
        els[c.id] = c;
      },
      remove() {
        delete els[_id];
      },
    };
    els[_id] = e;
    return e;
  }
  const document = {
    getElementById: (id) => els[id] || null,
    createElement: () => el("el-" + Math.random().toString(36).slice(2, 8)),
    body: {
      appendChild(c) {
        els[c.id] = c;
      },
    },
  };
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
  };
  return { els, store, document, localStorage };
}

describe("[W307] A. source assertions — decision block", () => {
  const src = chatJs();
  const blk = sliceModule(src, W307_MARK, "// Non-blocking install banner");

  test("A1 W307 decision block exists after _proceedToChat, before banner block", () => {
    const iProc = src.indexOf("await _proceedToChat();");
    const iW307 = src.indexOf(W307_MARK);
    const iBanner = src.indexOf("// Non-blocking install banner");
    expect(iProc).toBeGreaterThan(-1);
    expect(iW307).toBeGreaterThan(iProc);
    expect(iBanner).toBeGreaterThan(iW307);
  });

  test("A2 mobile arm is BLOCKING: calls _showInstallGate() (not banner-first)", () => {
    expect(blk).toContain("_showInstallGate()");
  });

  test("A3 mobile arm clears pending banner flag so banner cannot stack under gate", () => {
    expect(blk).toContain("localStorage.removeItem('yoy-pending-install-banner')");
  });

  test("A4 mobile arm re-arms the banner coach 3.5s after gate (install follow-up)", () => {
    expect(blk).toContain("_showInstallBanner");
    expect(blk).toContain("3500");
  });

  test("A5 desktop-mode iPad caught via maxTouchPoints even with desktop width", () => {
    const dblk = sliceModule(src, DESKTOP_MARK);
    expect(dblk).toContain("maxTouchPoints > 1");
    // The desktop arm must sit AFTER the !isMobileDevice branch returns —
    // i.e. after the closing of the if/else chain — or it is dead code.
    const iDesktop = src.indexOf(DESKTOP_MARK);
    const iClose = src.indexOf("} else if (!_isMobileDevice) {");
    expect(iDesktop).toBeGreaterThan(-1);
    expect(iDesktop).toBeGreaterThan(iClose);
    // Guarded by !_isMobileDevice so it can never stack on the mobile arm.
    expect(dblk).toContain("!_isMobileDevice");
  });

  test("A6 desktop chooser is one-time: guarded by saved choice key yoy-w307-choice", () => {
    const dblk = sliceModule(src, DESKTOP_MARK);
    expect(dblk).toContain("localStorage.getItem('yoy-w307-choice')");
  });

  test("A7 desktop arm requires fine pointer + min-width 800 (phones/tablets excluded)", () => {
    const dblk = sliceModule(src, DESKTOP_MARK);
    expect(dblk).toContain("(min-width: 800px) and (pointer: fine)");
  });

  test("A8 gate fires only when NOT standalone, NOT gate-shown, NOT already paired (no re-gate trap)", () => {
    expect(blk).toContain("!_isStandalone");
    expect(blk).toContain("!_gateAlreadyShown");
    expect(blk).toContain("!_alreadyPaired");
  });
});

describe("[W307] B. desktop chooser logic (stub DOM)", () => {
  const chooserSrc = sliceModule(chatJs(), CHOOSER_MARK, "window.skipInstallGate");

  function runChooser() {
    const dom = makeStubDom();
    const counter = { n: 0 }; // object keeps a LIVE reference past the closure
    // eslint-disable-next-line no-new-func
    const fn = new Function(
      "document",
      "localStorage",
      "triggerInstall",
      chooserSrc + "\nreturn _showW307DesktopChooser();",
    );
    fn(dom.document, dom.localStorage, () => {
      counter.n++;
    });
    return { dom, counter };
  }

  test("B1 renders overlay with exactly three option buttons", () => {
    const { dom } = runChooser();
    const ids = ["w307-opt-install", "w307-opt-browser", "w307-opt-phone"];
    ids.forEach((id) => expect(dom.els[id], id + " missing").toBeTruthy());
  });

  test("B2 option texts: install / browser / phone", () => {
    const { dom } = runChooser();
    expect(dom.els["w307-opt-install"].innerHTML).toContain("Install the app");
    expect(dom.els["w307-opt-browser"].innerHTML).toContain("browser");
    expect(dom.els["w307-opt-phone"].innerHTML).toContain("phone");
  });

  test("B3 browser choice persists yoy-w307-choice=browser and closes overlay", () => {
    const { dom } = runChooser();
    dom.els["w307-opt-browser"].onclick();
    expect(dom.localStorage.getItem("yoy-w307-choice")).toBe("browser");
    expect(dom.els["w307-chooser"]).toBeUndefined(); // removed
  });

  test("B4 phone choice persists yoy-w307-choice=phone", () => {
    const { dom } = runChooser();
    dom.els["w307-opt-phone"].onclick();
    expect(dom.localStorage.getItem("yoy-w307-choice")).toBe("phone");
  });

  test("B5 install choice persists + calls triggerInstall once", () => {
    const { dom, counter } = runChooser();
    dom.els["w307-opt-install"].onclick();
    expect(dom.localStorage.getItem("yoy-w307-choice")).toBe("install");
    expect(counter.n).toBe(1);
  });

  test("B6 idempotent guard: existing #w307-chooser → no second overlay", () => {
    const dom = makeStubDom();
    let created = 0;
    const origCreate = dom.document.createElement;
    dom.document.createElement = () => {
      created++;
      return origCreate();
    };
    const fn = new Function(
      "document",
      "localStorage",
      "triggerInstall",
      chooserSrc + "\n_showW307DesktopChooser(); _showW307DesktopChooser();",
    );
    fn(dom.document, dom.localStorage, () => {});
    expect(dom.els["w307-chooser"]).toBeTruthy();
    expect(created).toBe(2); // ov + card only — second call returned early
  });
});

describe("[W307] C. regression — escape locks & prior waves intact", () => {
  const src = chatJs();
  const html = indexHtml();

  test("C1 skipInstallGate remains a NO-OP (no browser escape on mobile)", () => {
    const i = src.indexOf("window.skipInstallGate = function()");
    const body = src.slice(i, src.indexOf("};", i));
    expect(body).toContain("Skipping is disabled");
    expect(body).not.toContain("_closeGateAndProceed(true)");
    expect(body).not.toContain("_proceedToChat()");
  });

  test("C2 iOS A2HS wizard intact: ••• → Share → Add to Home Screen (5 steps)", () => {
    ["•••", "Share", "Add to Home Screen"].forEach((t) => expect(html).toContain(t));
    const stepRows = html.match(/ig-step-row/g) || [];
    expect(stepRows.length).toBeGreaterThanOrEqual(5);
  });

  test("C3 iPad detection present in gate renderer (maxTouchPoints)", () => {
    expect(src).toContain("navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1");
  });

  test("C4 Android one-tap install path intact (triggerInstall + beforeinstallprompt)", () => {
    expect(src).toContain("installPrompt.prompt()");
    expect(src).toContain("addEventListener('beforeinstallprompt'");
  });

  test("C5 W306 delivery registry handler intact (delivery_failed)", () => {
    expect(src).toContain("msg.type === 'delivery_failed'");
  });

  test("C6 W305 Files Cabinet entry intact (☰ menu 📁 Files)", () => {
    expect(src.indexOf("// ── [W305 2026-11-02] 📁 FILES CABINET")).toBeGreaterThan(-1);
  });

  test("C7 chat.js parses (node --check)", () => {
    const { execFileSync } = require("child_process");
    const file = path.join(ROOT, "deploy", "chat-web", "chat.js");
    execFileSync("node", ["--check", file], { timeout: 120000, stdio: "pipe" });
  });
});
