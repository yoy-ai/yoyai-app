import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * W147 — the LAZY REGISTRATION funnel must have a DOOR.
 *
 * Bible v1.0 §3: registration is an OFFER, never a wall. `signup-funnel.js` has
 * implemented that policy since W101 — evaluateOffer() decides whether an offer
 * may be shown at a natural moment, recordDecline() stops us nagging,
 * bindEmail()/markVerified() open Layer 2 without ever touching the machine id.
 *
 * The policy was unreachable. A process-wide audit found exactly ONE non-test
 * consumer of the module: admin-launch-readiness.js, which only PROBES
 * shouldBlock(). Nothing ever called evaluateOffer(). No IPC channel, no
 * preload bridge, no renderer surface. Four triggers, four natural moments,
 * zero doors.
 *
 * These tests pin the wiring, so the door cannot be quietly removed again:
 *   - all five channels registered, and registered exactly once
 *   - every response carries blocking:false (the §3 invariant, on the wire)
 *   - a rogue funnel claiming shouldBlock()===true is FORCED false
 *   - every failure path carries non-empty copy (§9.1: never silent)
 *   - all four natural-moment triggers produce real copy
 *   - preload exposes the bridge; the renderer is mounted; the CSS is linked
 *   - the surface is structurally NOT a wall (no overlay/modal/focus trap)
 *   - the surface is DISPLAY ONLY (computes no day-counts or prices)
 *   - regression lock: the module still has a non-test consumer
 */

const HANDLERS = new Map();
const HANDLE_CALLS = [];

/**
 * Fake ipcMain. The bridge takes an injectable ipcMain (production resolves it
 * from electron); injecting here keeps the suite hermetic without relying on
 * module-mock interception of CJS require.
 */
const fakeIpcMain = {
  handle: (channel, fn) => {
    HANDLE_CALLS.push(channel);
    HANDLERS.set(channel, fn);
  },
};

const {
  registerSignupFunnelHandlers,
  CHANNELS,
  UNAVAILABLE_COPY,
} = require("../../account/signup-funnel-ipc-handlers.js");
const { SignupFunnel, TRIGGERS, TRIGGER_VALUES } = require("../../account/signup-funnel.js");

const ROOT = path.join(__dirname, "../../..");
const PRELOAD_SRC = path.join(ROOT, "src/preload.js");
const HTML_SRC = path.join(ROOT, "src/renderer/index.html");
const SURFACE_SRC = path.join(ROOT, "src/renderer/js/signup-offer.js");
const CSS_SRC = path.join(ROOT, "src/renderer/css/signup-offer.css");
const BRIDGE_SRC = path.join(ROOT, "src/account/signup-funnel-ipc-handlers.js");
const ENTRY_SRC = path.join(ROOT, "src/account/entitlement-ipc-handlers.js");

const read = (p) => fs.readFileSync(p, "utf8");

/**
 * Strip comments before structural assertions. The surface DOCUMENTS what it
 * refuses to do ("no backdrop", "not one price is computed here") — the words
 * must be allowed to exist in prose while being forbidden in code.
 */
function codeOnly(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
}

/** Fresh temp-dir funnel — no shared state leaking between tests. */
function makeFunnel() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w147-"));
  return new SignupFunnel({ dir, machineId: "a".repeat(32) });
}

function mount(opts = {}) {
  HANDLERS.clear();
  HANDLE_CALLS.length = 0;
  const funnel = opts.funnel || makeFunnel();
  registerSignupFunnelHandlers({ ipcMain: fakeIpcMain, getFunnel: () => funnel, ...opts });
  return funnel;
}

const invoke = (channel, payload) => HANDLERS.get(channel)({}, payload);

describe("W147 the signup funnel finally has a door", () => {
  beforeEach(() => {
    mount();
  });

  describe("IPC bridge", () => {
    it("registers every declared channel exactly once", () => {
      mount();
      expect(new Set(HANDLE_CALLS).size).toBe(HANDLE_CALLS.length);
      for (const ch of CHANNELS) {
        expect(HANDLERS.has(ch), `missing channel ${ch}`).toBe(true);
      }
    });

    it("declares the five channels the renderer actually calls", () => {
      expect([...CHANNELS].sort()).toEqual(
        [
          "signup-funnel-bind-email",
          "signup-funnel-decline",
          "signup-funnel-evaluate",
          "signup-funnel-mark-verified",
          "signup-funnel-state",
        ].sort(),
      );
    });

    it("every response carries blocking:false — registration is never a wall (§3)", () => {
      const replies = [
        invoke("signup-funnel-evaluate", { trigger: TRIGGERS.MEMORY_SAVE }),
        invoke("signup-funnel-decline", {}),
        invoke("signup-funnel-state"),
        invoke("signup-funnel-bind-email", { email: "boss@example.com" }),
        invoke("signup-funnel-mark-verified", {}),
      ];
      for (const r of replies) {
        expect(r.blocking).toBe(false);
      }
    });

    it("forces blocking:false even when a rogue funnel says shouldBlock()===true", () => {
      const rogue = {
        evaluateOffer: () => ({ offer: true, reason: "x", copy: "hi", cta: "sign-up" }),
        shouldBlock: () => true, // the Bible §3 violation we must never relay
      };
      mount({ funnel: rogue });
      expect(invoke("signup-funnel-evaluate", { trigger: TRIGGERS.MEMORY_SAVE }).blocking).toBe(false);
    });
  });

  describe("never silent (§9.1)", () => {
    it("a broken resolver still returns real copy, not an empty string", () => {
      mount({
        getFunnel: () => {
          throw new Error("resolver exploded");
        },
      });
      const r = invoke("signup-funnel-evaluate", { trigger: TRIGGERS.MEMORY_SAVE });
      expect(r.success).toBe(false);
      expect(typeof r.copy).toBe("string");
      expect(r.copy.trim().length).toBeGreaterThan(0);
      expect(r.copy).toBe(UNAVAILABLE_COPY);
      expect(r.blocking).toBe(false);
    });

    it("a funnel with no evaluateOffer fails soft and speaks", () => {
      mount({ funnel: {} });
      const r = invoke("signup-funnel-evaluate", { trigger: TRIGGERS.PRO_TRIAL });
      expect(r.offer).toBe(false);
      expect(r.blocking).toBe(false);
      expect(r.copy.trim().length).toBeGreaterThan(0);
    });

    it("an evaluateOffer that throws does not propagate", () => {
      mount({
        funnel: {
          evaluateOffer: () => {
            throw new Error("boom");
          },
          shouldBlock: () => false,
        },
      });
      const r = invoke("signup-funnel-evaluate", { trigger: TRIGGERS.SECOND_DEVICE });
      expect(r.success).toBe(false);
      expect(r.copy.trim().length).toBeGreaterThan(0);
      expect(r.blocking).toBe(false);
    });
  });

  describe("the four natural moments actually produce copy", () => {
    it("covers every declared trigger with a non-empty human sentence", () => {
      for (const trigger of TRIGGER_VALUES) {
        mount();
        const r = invoke("signup-funnel-evaluate", { trigger });
        expect(r.success, `trigger ${trigger} failed`).toBe(true);
        expect(typeof r.copy).toBe("string");
        expect(r.copy.trim().length, `empty copy for ${trigger}`).toBeGreaterThan(0);
      }
      expect(TRIGGER_VALUES.length).toBe(4);
    });

    it("offers all three 1-click routes and never a password form", () => {
      mount();
      const r = invoke("signup-funnel-evaluate", { trigger: TRIGGERS.MEMORY_SAVE });
      expect(r.offer).toBe(true);
      expect(r.methods).toEqual(["google", "apple", "magic-link"]);
    });

    it("an unknown trigger is refused, not crashed, and still speaks", () => {
      mount();
      const r = invoke("signup-funnel-evaluate", { trigger: "made-up-moment" });
      expect(r.offer).toBe(false);
      expect(r.copy.trim().length).toBeGreaterThan(0);
    });

    it("declining goes quiet after the offer budget — then stops asking", () => {
      const funnel = mount();
      for (let i = 0; i < 3; i++) invoke("signup-funnel-decline", {});
      const r = invoke("signup-funnel-evaluate", { trigger: TRIGGERS.MEMORY_SAVE });
      expect(funnel.isQuiet()).toBe(true);
      expect(r.offer).toBe(false);
      expect(r.copy.trim().length).toBeGreaterThan(0); // quiet is not silent
    });
  });

  describe("binding an email never mints a new identity", () => {
    it("machineId is byte-identical before and after bind", () => {
      const funnel = mount();
      const before = funnel.getState().machineId;
      const r = invoke("signup-funnel-bind-email", {
        email: "boss@example.com",
        provider: "google",
        verified: true,
      });
      expect(r.ok).toBe(true);
      expect(r.machineId).toBe(before);
      expect(funnel.getState().machineId).toBe(before);
    });

    it("an unverified email still reaches Layer 2 (it is unbound, not invalid)", () => {
      mount();
      const r = invoke("signup-funnel-bind-email", { email: "boss@example.com" });
      expect(r.ok).toBe(true);
      expect(r.layer).toBe(2);
      expect(r.emailVerified).toBe(false);
    });

    it("a bad address is refused with copy, not an exception", () => {
      mount();
      const r = invoke("signup-funnel-bind-email", { email: "not-an-email" });
      expect(r.ok).toBe(false);
      expect(r.copy.trim().length).toBeGreaterThan(0);
      expect(r.blocking).toBe(false);
    });
  });

  describe("the bridge is reachable from the running app", () => {
    it("is mounted from the entitlement IPC entry (main.js stays byte-neutral)", () => {
      const entry = read(ENTRY_SRC);
      expect(entry).toContain("signup-funnel-ipc-handlers.js");
      expect(entry).toContain("registerSignupFunnelHandlers");
      // zero main.js contact — r75 G6 sits on a zero-slack ceiling
      expect(read(path.join(ROOT, "src/main.js"))).not.toContain("signup-funnel-ipc-handlers");
    });

    it("preload exposes every channel to the renderer", () => {
      const pre = read(PRELOAD_SRC);
      for (const ch of CHANNELS) {
        expect(pre, `preload does not invoke ${ch}`).toContain(`"${ch}"`);
      }
      for (const fn of [
        "evaluateSignupOffer",
        "declineSignupOffer",
        "getSignupFunnelState",
        "bindSignupEmail",
        "markSignupVerified",
      ]) {
        expect(pre, `preload missing ${fn}`).toContain(fn);
      }
    });

    it("the renderer surface is mounted and styled in the shell", () => {
      const html = read(HTML_SRC);
      expect(html).toContain('src="js/signup-offer.js"');
      expect(html).toContain('href="css/signup-offer.css"');
    });
  });

  describe("the surface is an OFFER, not a wall (§3) — enforced in structure", () => {
    it("never uses a modal/overlay/focus-trap construct", () => {
      const js = codeOnly(read(SURFACE_SRC));
      const css = codeOnly(read(CSS_SRC));
      // No modal dialog role, no scrim, no full-viewport blocker.
      expect(js).not.toMatch(/showModal\s*\(/);
      expect(js).not.toContain('setAttribute("role", "dialog"');
      expect(js.toLowerCase()).not.toContain("backdrop");
      expect(css.toLowerCase()).not.toContain("backdrop");
      expect(css).not.toMatch(/inset:\s*0\s*;/);
      expect(css).not.toMatch(/position:\s*fixed;\s*top:\s*0;\s*left:\s*0;\s*right:\s*0;\s*bottom:\s*0/);
      // The card declares itself complementary, i.e. non-blocking.
      expect(js).toContain('"complementary"');
    });

    it("is dismissible from the surface itself and does not lock scrolling", () => {
      const js = codeOnly(read(SURFACE_SRC));
      const css = codeOnly(read(CSS_SRC));
      expect(js).toContain("declineSignupOffer");
      expect(js).toMatch(/後先|遲啲先/);
      expect(css).not.toMatch(/overflow:\s*hidden/);
      expect(css).not.toMatch(/pointer-events:\s*none;\s*}/);
    });

    it("is DISPLAY ONLY — computes no day-counts, prices or rewards", () => {
      const js = codeOnly(read(SURFACE_SRC));
      // No arithmetic on durations and no money anywhere in the surface.
      expect(js).not.toMatch(/[0-9]+\s*\*\s*24\s*\*\s*60/);
      expect(js).not.toMatch(/PROMO_TRIAL_DAYS|FULL_TRIAL_DAYS/);
      expect(js).not.toMatch(/\$\s*[0-9]|USD|HKD|\$29|\$290/);
      expect(js.toLowerCase()).not.toContain("price");
    });

    it("every CTA resolves to a real handler with a spoken fallback", () => {
      const js = read(SURFACE_SRC);
      expect(js).toContain("accGoogleSignIn");
      expect(js).toContain("accAppleSignIn");
      expect(js).toContain("accShowSignIn"); // magic-link / last resort
      expect(js).toContain("say("); // a dead click must still speak
    });
  });

  describe("regression lock: the door cannot disappear again", () => {
    it("signup-funnel.js still has a non-test consumer outside the probe", () => {
      const bridge = read(BRIDGE_SRC);
      expect(bridge).toContain("signup-funnel.js");
      expect(bridge).toContain("evaluateOffer");
      expect(bridge).toContain("recordDecline");
      expect(bridge).toContain("bindEmail");
      expect(bridge).toContain("markVerified");
    });

    it("the bridge never invents offer wording of its own", () => {
      const bridge = read(BRIDGE_SRC);
      // exactly one literal sentence: the §9.1 unavailable fallback.
      expect(bridge).toContain(UNAVAILABLE_COPY);
      // and no offer copy hardcoded per trigger
      for (const trigger of TRIGGER_VALUES) {
        expect(bridge).not.toMatch(new RegExp(`offer\\[\\s*"${trigger}"`));
      }
    });
  });
});
