/**
 * SET-08 — Capabilities ("skills") tab audit guard.
 *
 * The Capabilities tab shipped three real defects that only show up when you
 * actually drive the markup (which is why they survived static review):
 *
 *  1. Test button demanded a key that was already saved. skTest() read only
 *     the #sk-<cap>-key input, so every returning user (key saved in the
 *     Capabilities card or in the API Keys tab) got "⚠️ Enter key first" and
 *     ZERO network calls — the button looked broken while the key was fine.
 *
 *  2. Unchecking "Use my AI key automatically" wiped the visible selection.
 *     skToggleAuto() → skBuildProviderDropdown() rebuilt the <select>, which
 *     snapped it back to the first provider. The next Save then overwrote the
 *     user's saved provider/model (e.g. fal/flux-pro → openai/gpt-image-2).
 *
 *  3. Video Studio claimed a live provider it could never use. videogen is
 *     manual-only and its card copy promises "does not fall back to your main
 *     chat key", yet skBuildAutoChain() auto-detected any chat key and showed a
 *     green "● Google (manual)" badge with no video provider configured.
 *
 * Everything below drives the REAL markup from index.html plus the REAL
 * capabilities-skills.js in jsdom, so a regression in any of those three paths
 * fails here rather than in a user's face.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { JSDOM, VirtualConsole } from "jsdom";

const RENDERER = path.join(process.cwd(), "src", "renderer");
const HTML = fs.readFileSync(path.join(RENDERER, "index.html"), "utf8");
const SKILLS_JS = fs.readFileSync(path.join(RENDERER, "js", "capabilities-skills.js"), "utf8");
// [2026-11-04 alex] u277 seam-1 (PR #444) lifted the pure-data tables
// (SK_KEY_ALIASES / SK_AUTO_PRIORITY / SK_MANUAL_CAPS) out of the host into
// capabilities-skills-data.js, loaded BEFORE the host by index.html. Evaluating
// the host alone now throws ReferenceError, and the static pins that look for
// the SK_MANUAL_CAPS declaration went red on a CORRECT tree. Read the whole
// split family, in shipped order, the same way the browser does it.
const SKILLS_DATA_JS = fs.readFileSync(path.join(RENDERER, "js", "capabilities-skills-data.js"), "utf8");
const SKILLS_HEALTH_JS = fs.readFileSync(path.join(RENDERER, "js", "capabilities-skills-health.js"), "utf8"); // seam-2
const SKILLS_VISION_JS = fs.readFileSync(path.join(RENDERER, "js", "capabilities-skills-vision.js"), "utf8"); // seam-3
const SKILLS_FAMILY = SKILLS_DATA_JS + "\n" + SKILLS_HEALTH_JS + "\n" + SKILLS_VISION_JS + "\n" + SKILLS_JS;
const EF_JS = fs.readFileSync(path.join(RENDERER, "js", "enhanced-functions.js"), "utf8");

/** The <div id="content-skills"> … next tab-content </div> slice, as shipped. */
function skillsMarkup() {
  const lines = HTML.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes('id="content-skills"'));
  expect(start, "content-skills tab container not found").toBeGreaterThan(-1);
  let end = lines.findIndex((l, i) => i > start && l.includes('class="tab-content"'));
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join("\n");
}

/** Build a DOM that mirrors the shipped tab + wire the real skills script. */
function mount(config) {
  const vc = new VirtualConsole(); // swallow jsdom noise; failures assert below
  const dom = new JSDOM(`<!doctype html><html><body>${skillsMarkup()}</body></html>`, {
    runScripts: "outside-only",
    virtualConsole: vc,
  });
  const w = dom.window;
  const calls = [];
  const state = { config: JSON.parse(JSON.stringify(config || {})) };

  w.YOY = {
    loadConfig: async () => JSON.parse(JSON.stringify(state.config)),
    saveConfig: async (c) => {
      state.config = c;
      calls.push(["saveConfig"]);
      return true;
    },
    invoke: async (ch) => {
      calls.push(["invoke", ch]);
      return null;
    },
  };
  w.showToast = (m) => calls.push(["toast", m]);
  w.fetch = async (url) => {
    calls.push(["fetch", url]);
    return { ok: true, status: 200, json: async () => ({}) };
  };
  if (!w.AbortSignal || !w.AbortSignal.timeout) {
    w.AbortSignal = { timeout: () => undefined };
  }

  // SKILL_PROVIDERS is a top-level `const` in enhancement-stt-data.js; a plain
  // eval would scope it away, so bind it to window the way enhancement-stt.js
  // does at runtime.
  const data = fs
    .readFileSync(path.join(RENDERER, "js", "enhancement-stt-data.js"), "utf8")
    .replace(/const SKILL_PROVIDERS\s*=/, "window.SKILL_PROVIDERS =");
  w.eval(data);
  expect(w.SKILL_PROVIDERS, "SKILL_PROVIDERS failed to bind").toBeTruthy();
  // One eval so the data part and the host share a lexical scope, exactly like
  // the two classic <script> tags index.html ships (data first, host second).
  w.eval(SKILLS_FAMILY);

  const $ = (id) => w.document.getElementById(String(id).replace(/^#/, ""));
  return { dom, w, $, calls, state };
}

describe("SET-08 — Capabilities tab: Test button uses saved keys", () => {
  it("tests with the OpenAI key already saved in the API Keys tab", async () => {
    const { w, $, calls } = mount({
      apiKeys: [{ provider: "openai", key: "sk-saved-123" }],
      skills: {},
    });
    await w.loadSkillsAutoChains();

    // imagegen defaults to auto; the user turns it off and picks OpenAI
    $("#sk-imagegen-auto").checked = false;
    w.skToggleAuto("imagegen");
    $("#sk-imagegen-provider").value = "openai";
    w.skOnProviderChange("imagegen");
    $("#sk-imagegen-key").value = ""; // key lived in the API Keys tab, not here

    await w.skTest("imagegen");
    const label = $("#sk-imagegen-test-result").textContent;
    expect(label).toBe("✅ Connected");
    const fetches = calls.filter((c) => c[0] === "fetch").map((c) => c[1]);
    expect(fetches).toEqual(["https://api.openai.com/v1/models"]);
  });

  it("still asks for a key when none is saved anywhere (no fake pass)", async () => {
    const { w, $, calls } = mount({ apiKeys: [], skills: {} });
    await w.loadSkillsAutoChains();

    $("#sk-imagegen-auto").checked = false;
    w.skToggleAuto("imagegen");
    $("#sk-imagegen-provider").value = "openai";
    w.skOnProviderChange("imagegen");
    $("#sk-imagegen-key").value = "";

    await w.skTest("imagegen");
    expect($("#sk-imagegen-test-result").textContent).toBe("⚠️ Enter key first");
    expect(calls.filter((c) => c[0] === "fetch")).toEqual([]);
  });

  it("prefers a freshly typed key over the saved one", async () => {
    const { w, $, calls } = mount({
      apiKeys: [{ provider: "openai", key: "sk-saved-123" }],
      skills: {},
    });
    await w.loadSkillsAutoChains();

    $("#sk-imagegen-auto").checked = false;
    w.skToggleAuto("imagegen");
    $("#sk-imagegen-provider").value = "openai";
    w.skOnProviderChange("imagegen");
    $("#sk-imagegen-key").value = "sk-typed-456";

    await w.skTest("imagegen");
    expect($("#sk-imagegen-test-result").textContent).toBe("✅ Connected");
    expect(calls.filter((c) => c[0] === "fetch").length).toBe(1);
  });
});

describe("SET-08 — Capabilities tab: unchecking auto keeps the saved pick", () => {
  const SAVED = {
    apiKeys: [{ provider: "fal", key: "fal-key-1" }],
    skills: {
      imagegen: {
        auto: false,
        provider: "fal",
        model: "fal-ai/flux-pro",
        key: "fal-key-1",
      },
    },
  };

  it("load restores provider + model from config", async () => {
    const { w, $ } = mount(SAVED);
    await w.loadSkillsAutoChains();
    expect($("#sk-imagegen-provider").value).toBe("fal");
    expect($("#sk-imagegen-model").value).toBe("fal-ai/flux-pro");
  });

  it("re-toggling auto does not snap the pickers back to the first provider", async () => {
    const { w, $ } = mount(SAVED);
    await w.loadSkillsAutoChains();

    $("#sk-imagegen-auto").checked = false;
    w.skToggleAuto("imagegen"); // uncheck
    expect($("#sk-imagegen-provider").value).toBe("fal");
    expect($("#sk-imagegen-model").value).toBe("fal-ai/flux-pro");

    $("#sk-imagegen-auto").checked = true;
    w.skToggleAuto("imagegen"); // re-check
    $("#sk-imagegen-auto").checked = false;
    w.skToggleAuto("imagegen"); // uncheck again
    expect($("#sk-imagegen-provider").value).toBe("fal");
    expect($("#sk-imagegen-model").value).toBe("fal-ai/flux-pro");
  });

  it("Save after that toggle does not overwrite the saved fal config", async () => {
    const { w, $, state } = mount(SAVED);
    await w.loadSkillsAutoChains();

    $("#sk-imagegen-auto").checked = false;
    w.skToggleAuto("imagegen");
    await w.skSave("imagegen");
    expect(state.config.skills.imagegen.provider).toBe("fal");
    expect(state.config.skills.imagegen.model).toBe("fal-ai/flux-pro");
    expect(state.config.skills.imagegen.key).toBe("fal-key-1");
  });

  it("switching provider on purpose still rebuilds the model list", async () => {
    const { w, $ } = mount(SAVED);
    await w.loadSkillsAutoChains();

    $("#sk-imagegen-auto").checked = false;
    w.skToggleAuto("imagegen");
    $("#sk-imagegen-provider").value = "google";
    w.skOnProviderChange("imagegen");

    const models = Array.from($("#sk-imagegen-model").options).map((o) => o.value);
    expect(models.length).toBeGreaterThan(0);
    expect(models).not.toContain("fal-ai/flux-pro"); // no stale cross-provider model
    expect($("#sk-imagegen-model").value).toBe(models[0]);
  });
});

describe("SET-08 — Capabilities tab: Video Studio never fakes a provider", () => {
  it("a plain chat key leaves Video Gen at 'Not configured' (inactive badge)", async () => {
    const { w, $ } = mount({
      apiKeys: [{ provider: "google", key: "AIza-chat-key" }],
      skills: {},
    });
    await w.loadSkillsAutoChains();

    const badge = $("#sk-videogen-badge");
    expect(badge.textContent).toBe("● Not configured");
    expect(badge.className).toBe("sk-inactive-badge");
    // the copy on the card is the contract: video gen must not use a chat key
    expect(skillsMarkup()).toContain("does not fall back to your main chat key");
  });

  it("a saved video provider is still honoured, labelled manual", async () => {
    const { w, $ } = mount({
      apiKeys: [{ provider: "fal", key: "fal-1" }],
      skills: {
        videogen: { auto: true, provider: "fal", model: "fal-ai/flux-pro", key: "fal-1" },
      },
    });
    await w.loadSkillsAutoChains();

    const badge = $("#sk-videogen-badge");
    expect(badge.textContent).toBe("● fal.ai · fal-ai/flux-pro (manual)");
    expect(badge.className).toBe("sk-active-badge");
  });

  it("auto-detectable caps are untouched by the manual-only rule", async () => {
    const { w, $ } = mount({
      apiKeys: [{ provider: "google", key: "AIza-chat-key" }],
      skills: {},
    });
    await w.loadSkillsAutoChains();
    expect($("#sk-imagegen-badge").textContent).toBe("● Google (auto)");
  });
});

describe("SET-08 — pins (static, survive a refactor that fakes the behaviour)", () => {
  it("skTest never reads the raw key input as its only source", () => {
    const start = SKILLS_JS.indexOf("async function skTest(cap)");
    expect(start).toBeGreaterThan(-1);
    const body = SKILLS_JS.slice(start, SKILLS_JS.indexOf("async function skLoadSaved"));
    expect(body).not.toContain('keyInput?.value?.trim() || ""');
    expect(body).toContain("await skResolveTestKey(cap, prov.value)");
    // and the resolver itself must fall back to saved keys, not just the input
    const rStart = SKILLS_JS.indexOf("async function skResolveTestKey(");
    const rBody = SKILLS_JS.slice(rStart, start);
    expect(rBody).toContain("cfg.skills?.[cap]");
    expect(rBody).toContain("security?.enhancements?.[cap]");
    expect(rBody).toContain("skFindKey(await skGetSavedKeys(), providerValue)");
  });

  it("manual-only caps are declared once and shared", () => {
    const decls = SKILLS_FAMILY.match(/new Set\(\[\s*"videogen"/g) || [];
    expect(decls.length).toBe(1);
    expect(SKILLS_FAMILY).toContain('const SK_MANUAL_CAPS = new Set(["videogen", "videoedit", "i2v"]);');
    // the single auto-detect choke point honours the manual-only rule
    // [2026-11-16] The literal guard changed: manual-only caps now detect within SK_PRODUCT_ONLY
    // (purpose-built providers only) instead of being refused outright, so a saved fal key is
    // finally recognised. The rule is unchanged — a chat key can never satisfy a manual-only
    // capability — so both halves are asserted.
    expect(SKILLS_JS).toContain("return skDetectProductOnly(cap);");
    expect(SKILLS_DATA_JS).toContain("const SK_PRODUCT_ONLY = {");
    const _m = /const SK_PRODUCT_ONLY = \{([\s\S]*?)\n\};/.exec(SKILLS_DATA_JS);
    expect(_m).toBeTruthy();
    for (const _chat of ["google", "openai", "anthropic", "zai", "deepseek"]) {
      expect(_m[1]).not.toMatch(new RegExp("videogen:\\s*\\[[^\\]]*" + _chat));
    }
    expect(SKILLS_JS).toContain("if (!detected) detected = await skAutoDetectFor(cap);");
  });

  it("enhanced-functions.js mirrors the manual-only rule", () => {
    expect(EF_JS).toContain("if (EF_MANUAL_CAPS.has(cap)) return { active: false };");
  });

  it("provider + model rebuilds remember the current pick", () => {
    expect(SKILLS_JS).toContain("const keep = sel.value;");
    expect(SKILLS_JS).toContain("const keepModel = modSel.value;");
  });
});
