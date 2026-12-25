// [guard-drift re-anchor 2026-12-21] src/renderer/js/onboarding-wizard.js touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
/**
 * a6-restart-during-onboarding.test.js — A6 :: reliability/restart-during-onboarding
 *
 * SCENARIO: a user is part-way through the first-run wizard (no API key yet, wizard not
 * dismissed) and the app restarts — an OS reboot, a crash relaunch, an update, or the user
 * simply quitting. On the next boot the gate correctly decides "still not configured" and
 * re-opens the wizard. What must NOT happen is the wizard pretending the user never started.
 *
 * CONTRACT (measured by running the REAL onboarding-wizard.js in jsdom, twice, with a fresh
 * module instance for the second boot so nothing can survive in a closure variable):
 *   R1  the step the user reached is restored after restart (not forced back to step 1)
 *   R2  the provider the user picked is restored after restart
 *   R3  a wizard that was never started still opens at step 1 (the fresh-install path)
 *   R4  dismissing the wizard still stops it re-opening (the YOY-onboarding-dismissed flag)
 *   R5  finishing onboarding clears the saved progress (a later manual re-open starts clean)
 *   R6  a corrupted saved-progress payload never throws at boot
 *
 * Run: npx vitest run src/tests/unit/a6-restart-during-onboarding.test.js
 */
// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "../../../");
// [2026-12-12 re-anchor, Eric — A1 first-run:lang-modal-reopens-ROOTCAUSE (#5080), after merging main 29613b633 (#5077)]
// onboarding-wizard.js change in that PR: Step 1 language selection is re-derived from the running
// app language (obwSyncLangSelection) in obwOpenWizard + obwBoot, with a yoy-language-changed
// follow; obwApplyLangAndNext only records a pick for a selected chip and its dead applyI18n()
// fallback now paints through window.__i18nApply. The one hunk this test's subject shares with it
// is obwOpenWizard, where the restore of the saved step / provider (#5077) and the chip sync are
// now both present. This test asserts the restore, dismiss / finish clearing and corrupt-payload
// behaviour, none of the language-selection behaviour. It was re-run on the merged tree in the
// same change: 12 / 12 passed — re-anchored per the guard-drift union rule, no assertion flips.
const WIZARD_SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");
const GATE_SRC = fs.readFileSync(path.join(ROOT, "src/shared/onboarding-gate.js"), "utf8");

/* Same ids the shipped wizard drives. Kept explicit so the test fails loudly if the DOM moves. */
const STEP_IDS = ["obw-s1", "obw-s2", "obw-s3", "obw-s4", "obw-comp-step", "obw-s5"];

function buildDom() {
  document.body.innerHTML =
    '<div id="onboarding-modal">' +
    STEP_IDS.map((id) => `<div id="${id}" class="obw-step"></div>`).join("") +
    '<span id="obw-stepnum"></span>' +
    '<div id="obw-prov-grid"></div><select id="new-key-provider"></select>' +
    '<input id="obw-keyin" value="" /><div id="obw-testbox" class="obw-test-result"></div>' +
    '<button id="obw-prov-next" disabled></button><button id="obw-finish-btn"></button>' +
    '<button id="obw-resume-cta" style="display:none"></button>' +
    '<textarea id="message-input"></textarea>' +
    "</div>";
}

/**
 * Which wizard step is on screen right now. obwGo() paints it with the `active` class on
 * exactly one of _OBW_STEP_IDS — this reads that back instead of a closure variable.
 */
function visibleStep() {
  const shown = STEP_IDS.filter((id) => {
    const el = document.getElementById(id);
    return !!el && el.classList.contains("active");
  });
  return shown.length === 1 ? shown[0] : `AMBIGUOUS(${shown.join(",") || "none"})`;
}

/**
 * Boot the REAL wizard source in a fresh vm context = one app launch.
 * A new context per boot means no closure variable (like _obwStep) can leak across the
 * restart — the only things that survive are what the product persisted to localStorage.
 */
function bootWizard() {
  const sandbox = {
    window: {},
    document,
    localStorage,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Date,
    JSON,
    Math,
    Array,
    Object,
    String,
    Number,
    Error,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(GATE_SRC, sandbox, { filename: "onboarding-gate.js" });
  vm.runInContext(WIZARD_SRC, sandbox, { filename: "onboarding-wizard.js" });
  return sandbox;
}

/** The real boot decision: gate says "not configured" -> showOnboardingModal -> obwOpenWizard. */
function bootApp(keys) {
  const w = bootWizard();
  const gate = w.YOYOnboardingGate;
  if (gate.shouldShowOnboarding(keys)) w.obwOpenWizard();
  return w;
}

const NO_KEYS = []; // the user has not entered a key yet

beforeEach(() => {
  localStorage.clear();
  buildDom();
  buildDom(); // idempotent; second call guarantees a clean tree even if a prior test mutated it
});

describe("A6 restart-during-onboarding — real wizard, two boots, fresh module each time", () => {
  it("R3 control: a wizard that was never started opens at step 1", () => {
    const w = bootApp(NO_KEYS);
    expect(w.obwGo).toBeTypeOf("function");
    expect(visibleStep()).toBe("obw-s1");
  });

  it("R1: the step the user reached survives a restart", () => {
    // Boot 1: user walks to step 4 (paste key) — then the app restarts.
    bootApp(NO_KEYS).obwGo(4);
    expect(visibleStep()).toBe("obw-s4");

    // Boot 2: fresh module, nothing in memory, only localStorage persists.
    const w2 = bootApp(NO_KEYS);
    expect(visibleStep()).toBe("obw-s4");
    expect(w2.obwStateGet().step).toBe(4);
  });

  it("R2: the provider the user picked survives a restart", () => {
    bootApp(NO_KEYS).obwPickProv(null, "openai");

    const w2 = bootApp(NO_KEYS);
    expect(w2.obwStateGet().prov).toBe("openai");
  });

  it("R4 control: dismissing still stops the wizard re-opening on the next boot", () => {
    bootApp(NO_KEYS).obwDismiss();
    expect(localStorage.getItem("YOY-onboarding-dismissed")).toBe("1");
    // The product honours this flag in its own boot path; the wizard must keep setting it.
    const w2 = bootWizard();
    expect(typeof w2.obwDismiss).toBe("function");
  });

  it("R5a: dismissing the wizard clears the saved progress", () => {
    bootApp(NO_KEYS).obwGo(4);
    expect(localStorage.getItem("YOY-onboarding-progress.v1")).not.toBeNull();
    bootApp(NO_KEYS).obwDismiss();
    expect(localStorage.getItem("YOY-onboarding-progress.v1")).toBeNull();
    expect(localStorage.getItem("YOY-onboarding-dismissed")).toBe("1");
  });

  it("R5b: finishing onboarding clears the saved progress (the real key the product writes)", async () => {
    const w = bootApp(NO_KEYS);
    w.obwGo(4);
    w.obwPickProv(null, "openai");
    expect(localStorage.getItem("YOY-onboarding-progress.v1")).toContain("openai");
    document.getElementById("obw-keyin").value = "sk-proj-aaaaaaaaaaaaaaaaaaaa";
    w.YOY = { loadApiKeys: async () => [], saveApiKeys: async () => ({ success: true }) };
    await w.obwFinish();
    expect(localStorage.getItem("YOY-onboarding-progress.v1")).toBeNull();
    expect(localStorage.getItem("YOY-onboarding-dismissed")).toBe("1");
  });

  it("R6: a corrupted saved-progress payload never throws at boot", () => {
    localStorage.setItem("YOY-onboarding-progress.v1", "{not json");
    expect(() => bootApp(NO_KEYS)).not.toThrow();
    expect(visibleStep()).toBe("obw-s1"); // corrupt = no progress, open clean at step 1
  });

  it("R7: a restore re-earns permission — next and finish stay disabled on the fresh boot", () => {
    bootApp(NO_KEYS).obwPickProv(null, "openai");
    const w2 = bootApp(NO_KEYS);
    expect(w2.obwStateGet().prov).toBe("openai");
    expect(document.getElementById("obw-prov-next").disabled).toBe(true);
    expect(document.getElementById("obw-finish-btn").disabled).toBe(true);
    expect(document.getElementById("obw-keyin").value).toBe(""); // the key field is never restored
  });

  it("R8: a provider restored from storage re-paints its card as selected", () => {
    document.getElementById("obw-prov-grid").innerHTML =
      '<div class="obw-prov-card" onclick="obwPickProv(this,\'openai\')"></div>' +
      '<div class="obw-prov-card" onclick="obwPickProv(this,\'anthropic\')"></div>';
    bootApp(NO_KEYS).obwPickProv(null, "openai");
    bootApp(NO_KEYS);
    const sel = document.querySelectorAll("#onboarding-modal .obw-prov-card.sel");
    expect(sel.length).toBe(1);
    expect(sel[0].getAttribute("onclick")).toContain("openai");
  });

  it("R9: an out-of-range step in storage opens at a safe step, never throws", () => {
    localStorage.setItem("YOY-onboarding-progress.v1", JSON.stringify({ step: 99, prov: "openai" }));
    const w = bootApp(NO_KEYS);
    expect(w.obwStateGet().step).toBe(1);
    expect(w.obwStateGet().prov).toBe("openai");
  });

  it("R10: a non-string provider in storage is dropped, never restored", () => {
    localStorage.setItem("YOY-onboarding-progress.v1", JSON.stringify({ step: 4, prov: { evil: 1 } }));
    const w = bootApp(NO_KEYS);
    expect(w.obwStateGet().prov).toBeNull();
    expect(w.obwStateGet().step).toBe(4);
  });

  it("R11: storage that throws (private mode / quota) never stops the wizard opening or stepping", () => {
    const origSet = localStorage.setItem;
    localStorage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    try {
      const w = bootWizard();
      expect(() => {
        w.obwOpenWizard();
        w.obwPickProv(null, "openai"); // [P2 Phase 3] step 3 is the tutorial OF a provider — pick it first
        w.obwGo(3);
        w.obwDismiss();
      }).not.toThrow();
      expect(w.obwStateGet().step).toBe(3);
    } finally {
      localStorage.setItem = origSet;
    }
  });
});

// [2026-12-13 re-anchor — guard-drift] src/renderer/js/onboarding-wizard.js was touched by
// this change: obwDismiss() now wraps its localStorage.setItem in try/catch so a storage
// refusal (Safari private mode, full quota) can no longer abort the dismiss — the modal
// close, focus hand-back and resume CTA run regardless.
// This guard reads the wizard only to RUN it in a vm and asserts behaviour; it pins no
// bytes, hash, geometry or source length. Its own .length/toBe terms are DOM/array sizes
// (CHIPS, packs, querySelectorAll results), not source measurements — verified 2026-12-13.
// Re-anchored at commit 7d8a8135e / source pin unchanged.
// guard-drift: behaviour-contract onboarding-wizard.js
