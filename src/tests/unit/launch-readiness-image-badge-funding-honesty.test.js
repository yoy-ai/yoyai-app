/**
 * LAUNCH-READINESS — image generation / image editing badges must not lie.
 *
 * Live finding (2026-11-27): the Capabilities tab showed "● OpenAI (auto)" (green)
 * for imagegen + imageedit while both real paths returned
 * "You have no credits remaining. Add credits to continue using the API at ...".
 *
 * Root cause is TWO defects in one family, both proven here:
 *   LEG A (no write-back) — a failed generation never reached the API health state,
 *     so _quotaBadgeForEntry (which READS that state) always saw "healthy".
 *   LEG B (wrong field) — capabilities-skills.js passed `detected.key` (a bare
 *     string) to _quotaBadgeForEntry, so the keyId was derived with provider
 *     "unknown" and could never match the real "openai:<fp>" health entry.
 *     Even a perfectly written health state stayed invisible → green badge.
 *
 * These tests are behavioural where the owner is loadable (real APIHealthMonitor,
 * real classifier) and source-pinned only for the two call sites, which live on
 * the ToolExecutor prototype and need the full executor to execute.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const { APIHealthMonitor } = require(path.join(ROOT, "src/runtime/sdk/api-health-monitor"));

const NO_CREDITS =
  "You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.";

const OPENAI_KEY = "sk-proj-live-no-credits-test-key-0001";

/** The renderer's own id derivation (api-keys-health.js _keyIdForEntry), reproduced
 *  here so the test asserts IDENTITY AGREEMENT rather than a made-up string. */
function rendererKeyId(entry) {
  const crypto = require("crypto");
  const provider = entry.provider || "unknown";
  const hex = crypto
    .createHash("sha256")
    .update(provider + ":" + String(entry.key).slice(-12))
    .digest("hex");
  return provider + ":" + hex.slice(0, 8);
}

function makeMonitor() {
  return new APIHealthMonitor({
    dataDir: "",
    apiKeys: [{ provider: "openai", key: OPENAI_KEY, model: "gpt-image-2" }],
  });
}

describe("imagegen/imageedit badge honesty — one health write-back owner covers both cards", () => {
  let monitor;
  beforeEach(() => {
    monitor = makeMonitor();
    global.chatroomRelay = { healthMonitor: monitor };
  });
  afterEach(() => {
    delete global.chatroomRelay;
  });

  it("A1: a failed generation with 'no credits remaining' lands DEAD (quota) in the state the badge reads", () => {
    const { recordGenerationFailure } = require(path.join(ROOT, "src/tool-handlers/creative-image-health-writeback"));
    const wrote = recordGenerationFailure({ provider: "openai", key: OPENAI_KEY }, NO_CREDITS);
    expect(wrote).toBe(true);

    const statuses = monitor.getAllStatuses();
    const entry = statuses.get(rendererKeyId({ provider: "openai", key: OPENAI_KEY }));
    expect(entry, "health entry must exist under the id the RENDERER computes").toBeTruthy();
    expect(entry.status).toBe("dead");
    expect(entry.errorType).toBe("quota_exceeded");
    // The badge decision table turns this into a non-green kind, never "active".
    expect(["down", "degraded", "spent"]).toContain(entry.status === "dead" ? "down" : entry.status);
  });

  it("A2 (teeth, not vacuous): a non-funding error must NOT mark the key dead — the write-back is classified, not blanket", () => {
    const { recordGenerationFailure } = require(path.join(ROOT, "src/tool-handlers/creative-image-health-writeback"));
    recordGenerationFailure({ provider: "openai", key: OPENAI_KEY }, "Invalid value for 'prompt': too long");
    const entry = monitor.getAllStatuses().get(rendererKeyId({ provider: "openai", key: OPENAI_KEY }));
    expect(entry).toBeTruthy();
    expect(entry.status).not.toBe("dead");
    expect(entry.errorType).not.toBe("quota_exceeded");
  });

  it("A3 (seam liveness): write-back is a no-op when no monitor is wired, and never throws", () => {
    delete global.chatroomRelay;
    const { recordGenerationFailure } = require(path.join(ROOT, "src/tool-handlers/creative-image-health-writeback"));
    expect(() => recordGenerationFailure({ provider: "openai", key: OPENAI_KEY }, NO_CREDITS)).not.toThrow();
    expect(recordGenerationFailure(null, NO_CREDITS)).toBe(false);
  });

  it("B1: BOTH generation surfaces call the same single write-back owner", () => {
    const gen = read("src/tool-handlers/creative-media-image-providers.js");
    const edit = read("src/tool-handlers/creative-image-operations.js");

    expect(gen).toMatch(/require\("\.\/creative-image-health-writeback"\)/);
    expect(edit).toMatch(/require\("\.\/creative-image-health-writeback"\)/);
    // generation: the OpenAI lane's own failure return must write back
    expect(gen).toMatch(/_openAiImageFetch[\s\S]{0,4000}recordGenerationFailure/);
    // editing: the OpenAI edit lane's failure must write back
    expect(edit).toMatch(/_editImageOpenAI[\s\S]{0,4000}recordGenerationFailure/);
  });

  it("B2 (leg B, wrong field): the Capabilities badge must pass provider+key, not a bare key string", () => {
    const skills = read("src/renderer/js/capabilities-skills.js");
    expect(skills).not.toMatch(/_quotaBadgeForEntry\(detected\.key\)/);
    expect(skills).toMatch(
      /_quotaBadgeForEntry\(\s*\{\s*provider:\s*detected\.provider,\s*key:\s*detected\.key\s*\}\s*\)/,
    );
  });

  it("B3: provider-less entry derives a DIFFERENT keyId — this is why B2 was a real blindness, not cosmetics", () => {
    const withProvider = rendererKeyId({ provider: "openai", key: OPENAI_KEY });
    const withoutProvider = rendererKeyId({ key: OPENAI_KEY });
    expect(withoutProvider).not.toBe(withProvider);
    expect(withoutProvider.startsWith("unknown:")).toBe(true);
  });

  it("A4 (real decision table): the REAL captured no-credits string drives the badge to a non-green kind", () => {
    const vm = require("vm");
    const src = read("src/renderer/js/api-keys-health.js");
    // Lift the ONE owner decision table verbatim — no reimplementation in the test.
    const pick = (name) => {
      const i = src.indexOf("function " + name + "(");
      expect(i, name + " must exist").toBeGreaterThan(-1);
      let depth = 0,
        started = false,
        out = "";
      for (let j = i; j < src.length; j++) {
        const c = src[j];
        out += c;
        if (c === "{") {
          depth++;
          started = true;
        } else if (c === "}") {
          depth--;
          if (started && depth === 0) break;
        }
      }
      return out;
    };
    const colorsLine = src.split("\n").find((l) => l.startsWith("const _HEALTH_COLORS"));
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(colorsLine + "\n" + pick("_quotaLeftText") + "\n" + pick("_badgeForHealth"), sandbox);
    const badgeForHealth = sandbox._badgeForHealth;

    const { recordGenerationFailure } = require(path.join(ROOT, "src/tool-handlers/creative-image-health-writeback"));
    recordGenerationFailure({ provider: "openai", key: OPENAI_KEY }, NO_CREDITS);
    const entry = monitor.getAllStatuses().get(rendererKeyId({ provider: "openai", key: OPENAI_KEY }));

    const v = badgeForHealth(entry);
    expect(v, "a spent key must never render as no-badge (that is the green lie)").toBeTruthy();
    expect(["down", "spent", "degraded"]).toContain(v.kind);
    expect(v.bg).not.toBe("#F0FDF4"); // never the healthy-green surface
    expect(v.text).toMatch(/Quota|Error|Invalid|Billing|Down/i);
  });
});
