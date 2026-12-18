import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const intakeMod = require("../../account/referral-intake.js");

const {
  ReferralIntake,
  getSharedIntake,
  _resetSharedIntake,
  extractCode,
  extractFromArgv,
  isReferralLink,
  messageFor,
  TERMINAL_REASONS,
  FILE_NAME,
} = intakeMod;

const { normaliseCode } = require("../../account/referral-manager.js");

/**
 * W94 — WORKSTREAM 7: SIGNUP FUNNEL / "code auto-carried, zero typing".
 *
 * Launch Bible §6 step 2 is the link in the chain that was missing:
 *
 *   "A taps Refer → gets yoy.ai/r/A7X9 → B taps link (code auto-carried,
 *    zero typing) → B signs up with Google 1-click → referred_by = A7X9"
 *
 * W86/W92/W93 built everything AFTER that click. `attributeIncoming` existed
 * but had no caller, so a friend who opened a real share link got attributed
 * to nobody and the whole loop paid out $0 forever.
 *
 * This suite pins the properties that make intake safe to run at boot:
 *
 *   1. PARSING — a code is found in links, argv, pastes and bare codes, and
 *      never in unrelated flags (a false positive would bind a stranger).
 *   2. STAGING — survives a restart, because "clicked then came back" is the
 *      normal case and lazy registration (§9.2) means no account at click time.
 *   3. FIRST TOUCH WINS — binding is permanent and single-level, so a later
 *      link never steals an earlier attribution.
 *   4. NEVER SILENT / NEVER THROWS — this runs inside app boot and the argv
 *      handler; every path returns copy and no path may break launch.
 */

const NOW = Date.UTC(2026, 9, 20, 6, 0, 0);
const CODE = "ABC234";
const CODE2 = "K7QW3M";
const CODE3 = "ZY2X9P";

let tmpDir;
let storePath;

function newIntake(opts = {}) {
  return new ReferralIntake({ storePath, clock: () => NOW, ...opts });
}

function fakeGate(result = { ok: true }) {
  return { attributeReferral: vi.fn(() => result) };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w94-"));
  storePath = path.join(tmpDir, FILE_NAME);
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    // Bounded: a leaked tmp tree must be visible in CI, never swallowed.
    console.warn(`[w94] tmp teardown failed path=${tmpDir} err=${String(e && e.message).slice(0, 200)}`);
  }
  _resetSharedIntake();
});

// ─────────────────────────────────────────────── 1. PARSING

describe("W94 · parsing — pulling a code out of whatever the OS handed us", () => {
  it("accepts a bare code", () => {
    expect(extractCode(CODE)).toBe(CODE);
  });

  it("accepts lowercase and dashes (survives being read aloud)", () => {
    expect(extractCode("abc234")).toBe(CODE);
    expect(extractCode("  ABC-234  ")).toBe(CODE);
  });

  it("extracts from a share link", () => {
    expect(extractCode(`https://yoy.ai/r/${CODE}`)).toBe(CODE);
    expect(extractCode(`https://yoyai.io/r/${CODE}`)).toBe(CODE);
    expect(extractCode(`https://www.yoy.ai/r/${CODE}`)).toBe(CODE);
  });

  it("ignores query strings and fragments on the link", () => {
    expect(extractCode(`https://yoy.ai/r/${CODE}?utm=email`)).toBe(CODE);
    expect(extractCode(`https://yoy.ai/r/${CODE}#top`)).toBe(CODE);
  });

  it("rejects a link without a code segment", () => {
    expect(extractCode("https://yoy.ai/pricing")).toBeNull();
    expect(extractCode("https://yoy.ai/r/")).toBeNull();
  });

  it("rejects wrong-length and ambiguous-glyph codes", () => {
    expect(extractCode("ABC")).toBeNull();
    expect(extractCode("ABC2345")).toBeNull();
    // I / L / O / 0 / 1 are not in the alphabet on purpose.
    expect(extractCode("ABCI23")).toBeNull();
    expect(extractCode("ABC023")).toBeNull();
  });

  it("walks arrays and objects (argv / deep-link payloads)", () => {
    expect(extractCode(["/Applications/yoyai", `https://yoy.ai/r/${CODE}`])).toBe(CODE);
    expect(extractCode({ url: `https://yoy.ai/r/${CODE}` })).toBe(CODE);
    expect(extractCode({ code: CODE })).toBe(CODE);
  });

  it("never throws on hostile or empty input", () => {
    for (const junk of [null, undefined, 42, "", "   ", {}, [], true, Symbol.iterator]) {
      expect(() => extractCode(junk)).not.toThrow();
    }
    expect(extractCode(null)).toBeNull();
    expect(extractCode("")).toBeNull();
  });

  it("caps absurd input length instead of buffering it", () => {
    const huge = `https://yoy.ai/r/${"X".repeat(5000)}`;
    expect(() => extractCode(huge)).not.toThrow();
    expect(extractCode(huge)).toBeNull();
  });

  it("shares ONE code alphabet with referral-manager (no drift)", () => {
    expect(normaliseCode(CODE)).toBe(CODE);
    expect(extractCode(CODE)).toBe(normaliseCode(CODE));
  });

  it("only treats our own hosts as referral links", () => {
    expect(isReferralLink(`https://yoy.ai/r/${CODE}`)).toBe(true);
    expect(isReferralLink(`https://yoyai.io/r/${CODE}`)).toBe(true);
    expect(isReferralLink(`https://evil.example/r/${CODE}`)).toBe(false);
    expect(isReferralLink("--qa-mode")).toBe(false);
    expect(isReferralLink("hello")).toBe(false);
  });
});

describe("W94 · argv — cold start and second-instance both reduce to a scan", () => {
  it("finds a link in a cold-start argv", () => {
    expect(extractFromArgv(["/Applications/yoyai.app/Contents/MacOS/yoyai", `https://yoy.ai/r/${CODE}`])).toBe(CODE);
  });

  it("finds a link in a second-instance command line", () => {
    expect(extractFromArgv(["yoyai", "--url", `https://yoyai.io/r/${CODE2}`])).toBe(CODE2);
  });

  it("finds --url= style arguments", () => {
    expect(extractFromArgv([`--url=https://yoy.ai/r/${CODE3}`])).toBe(CODE3);
  });

  it("returns null when this launch carried no referral", () => {
    expect(extractFromArgv(["/Applications/yoyai", "--qa-mode"])).toBeNull();
    expect(extractFromArgv([])).toBeNull();
    expect(extractFromArgv("not-an-array")).toBeNull();
  });

  it("does not mistake a random URL flag for a referral", () => {
    expect(extractFromArgv([`--url=https://evil.example/r/${CODE}`])).toBeNull();
  });
});

// ─────────────────────────────────────────────── 2. STAGING (lazy registration)

describe("W94 · staging — the code survives until an identity exists", () => {
  it("stages a valid code with source and timestamp", () => {
    const intake = newIntake();
    const res = intake.stage(CODE, { source: "argv" });
    expect(res.staged).toBe(true);
    expect(res.code).toBe(CODE);

    const peeked = intake.peek();
    expect(peeked.code).toBe(CODE);
    expect(peeked.source).toBe("argv");
    expect(fs.existsSync(storePath)).toBe(true);
  });

  it("survives a restart — this is the whole point of staging", () => {
    newIntake().stage(CODE, { source: "url" });
    const afterRestart = newIntake();
    expect(afterRestart.peek().code).toBe(CODE);
  });

  it("refuses to stage an invalid code", () => {
    const intake = newIntake();
    expect(intake.stage("nope").staged).toBe(false);
    expect(intake.stage("nope").reason).toBe("invalid_code");
    expect(intake.peek()).toBeNull();
  });

  it("first touch wins — a later link never replaces a staged code", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const second = intake.stage(CODE2);
    expect(second.staged).toBe(false);
    expect(second.reason).toBe("already_staged");
    expect(intake.peek().code).toBe(CODE);
  });

  it("re-staging the same code is idempotent, not an error", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const again = intake.stage(CODE);
    expect(again.staged).toBe(true);
    expect(intake.peek().code).toBe(CODE);
  });

  it("peek never consumes — boot can look without losing the code", () => {
    const intake = newIntake();
    intake.stage(CODE);
    intake.peek();
    intake.peek();
    expect(intake.peek().code).toBe(CODE);
  });

  it("reports age and expiry on the staged code", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const later = intake.peek({ now: NOW + 5000 });
    expect(later.ageMs).toBe(5000);
    expect(later.expired).toBe(false);
  });

  it("marks a very old staged code expired instead of binding it silently", () => {
    const intake = newIntake({ maxAgeMs: 1000 });
    intake.stage(CODE);
    expect(intake.peek({ now: NOW + 5000 }).expired).toBe(true);
  });

  it("a corrupt state file starts clean instead of crashing boot", () => {
    fs.writeFileSync(storePath, "{ not json", "utf8");
    const intake = newIntake();
    expect(intake.peek()).toBeNull();
    expect(intake.stage(CODE).staged).toBe(true);
  });

  it("an unwritable directory fails soft", () => {
    const intake = newIntake({ storePath: path.join(tmpDir, "nope", "deeper", FILE_NAME) });
    expect(() => intake.stage(CODE)).not.toThrow();
  });
});

// ─────────────────────────────────────────────── 3. APPLY (gate is the authority)

describe("W94 · apply — the gate decides, intake only delivers", () => {
  it("does nothing when nothing is staged", () => {
    const res = newIntake().applyTo(fakeGate());
    expect(res.reason).toBe("nothing_staged");
    expect(res.applied).toBe(false);
  });

  it("hands the code to the gate and clears on success", () => {
    const intake = newIntake();
    const gate = fakeGate();
    intake.stage(CODE);

    const res = intake.applyTo(gate);
    expect(res.applied).toBe(true);
    expect(gate.attributeReferral).toHaveBeenCalledTimes(1);
    expect(gate.attributeReferral.mock.calls[0][0]).toBe(CODE);
    expect(intake.peek()).toBeNull();
  });

  it("accepts a lazy gate provider (boot order safety)", () => {
    const intake = newIntake();
    const gate = fakeGate();
    intake.stage(CODE);
    expect(intake.applyTo(() => gate).applied).toBe(true);
  });

  it("keeps the code when the gate is not up yet — retry next launch", () => {
    const intake = newIntake();
    intake.stage(CODE);

    for (const missing of [null, undefined, {}, { attributeReferral: "nope" }]) {
      const res = intake.applyTo(missing);
      expect(res.reason).toBe("unavailable");
      expect(res.settled).toBe(false);
      expect(intake.peek().code).toBe(CODE);
    }
  });

  it("drops a self-referral and says so", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const res = intake.applyTo(fakeGate({ ok: false, reason: "self_referral" }));
    expect(res.reason).toBe("self_referral");
    expect(res.message.length).toBeGreaterThan(0);
    expect(intake.peek()).toBeNull();
  });

  it("never overwrites an existing binding (permanent, single-level)", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const res = intake.applyTo(fakeGate({ ok: false, reason: "already_referred" }));
    expect(res.reason).toBe("already_referred");
    expect(res.message.length).toBeGreaterThan(0);
    expect(intake.peek()).toBeNull();
  });

  it("treats a repeat of the same code as settled, not as an error", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const res = intake.applyTo(fakeGate({ ok: false, reason: "already_attributed" }));
    expect(res.reason).toBe("already_attributed");
    expect(intake.peek()).toBeNull();
  });

  it("keeps the code on a non-terminal reason (held for review, network)", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const res = intake.applyTo(fakeGate({ ok: false, reason: "same_ip_review" }));
    expect(res.reason).toBe("same_ip_review");
    expect(res.settled).toBe(false);
    expect(intake.peek().code).toBe(CODE);
  });

  it("drops an expired code rather than binding it late", () => {
    const intake = newIntake({ maxAgeMs: 1000 });
    const gate = fakeGate();
    intake.stage(CODE);
    const res = intake.applyTo(gate, { now: NOW + 5000 });
    expect(res.reason).toBe("expired");
    expect(gate.attributeReferral).not.toHaveBeenCalled();
    expect(intake.peek()).toBeNull();
  });

  it("survives a gate that throws (startup must not break)", () => {
    const intake = newIntake();
    intake.stage(CODE);
    const gate = {
      attributeReferral: () => {
        throw new Error("boom");
      },
    };
    const res = intake.applyTo(gate);
    expect(res.reason).toBe("error");
    expect(intake.peek().code).toBe(CODE);
  });
});

// ─────────────────────────────────────────────── 4. NEVER SILENT / NEVER THROWS

describe("W94 · capture — one entry point for every inbound surface", () => {
  it("parses, stages and binds in one call", () => {
    const intake = newIntake();
    const gate = fakeGate();
    const res = intake.capture(`https://yoy.ai/r/${CODE}`, { gate });

    expect(res.ok).toBe(true);
    expect(res.applied).toBe(true);
    expect(res.code).toBe(CODE);
    expect(res.message).toContain(CODE);
  });

  it("stages without binding when there is no gate yet", () => {
    const intake = newIntake();
    const res = intake.capture(CODE, {});
    expect(res.ok).toBe(true);
    expect(res.applied).toBe(false);
    expect(res.reason).toBe("unavailable");
    expect(res.message).toContain(CODE);
    expect(intake.peek().code).toBe(CODE);
  });

  it("speaks on an unreadable code instead of going mute (§9.1)", () => {
    const res = newIntake().capture("this is not a code", { gate: fakeGate() });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("invalid_code");
    expect(res.message.length).toBeGreaterThan(0);
  });

  it("captureFromArgv is quiet when this launch carried no link", () => {
    const res = newIntake().captureFromArgv(["/Applications/yoyai", "--qa-mode"], { gate: fakeGate() });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_code");
    expect(res.message).toBe("");
  });

  it("captureFromArgv binds a real second-instance link", () => {
    const intake = newIntake();
    const gate = fakeGate();
    const res = intake.captureFromArgv(["yoyai", `https://yoy.ai/r/${CODE3}`], { gate });
    expect(res.applied).toBe(true);
    expect(res.code).toBe(CODE3);
  });

  it("captureFromArgv never throws on junk", () => {
    const intake = newIntake();
    expect(() => intake.captureFromArgv(null)).not.toThrow();
    expect(() => intake.captureFromArgv("nope")).not.toThrow();
  });

  it("every terminal reason has human copy — no silent rejection", () => {
    for (const reason of TERMINAL_REASONS) {
      const msg = messageFor(reason, CODE);
      expect(typeof msg).toBe("string");
      expect(msg.length).toBeGreaterThan(0);
    }
  });

  it("an unknown reason still yields copy, never undefined", () => {
    expect(messageFor("who-knows", CODE).length).toBeGreaterThan(0);
  });

  it("shares one instance across IPC, boot and second-instance", () => {
    const a = getSharedIntake(tmpDir);
    const b = getSharedIntake(tmpDir);
    expect(a).toBe(b);
    _resetSharedIntake();
    expect(getSharedIntake(tmpDir)).not.toBe(a);
  });
});
