// @vitest-environment jsdom
/**
 * [ROW OPS/app:personality-voice-reset-on-boot]
 * user-visible defect: personality.voice flaps "" <-> "native::Sinji" across
 * settings loads with no user action. The picker is CLEARED then repopulated
 * asynchronously, and savePersonality() reads the live <select> value — so a
 * save that lands inside that window persists "" (and the next populate falls
 * back to the first native voice, "native::Sinji").
 *
 * The assertions read the VALUE handed to window.YOY.savePersonality (the app's
 * own settings writer) — no chat answers, no model prose.
 */
import { describe, test, expect, beforeEach } from "vitest";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const R = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const PERSISTED = "native::Sinji"; // what is already on disk for this user

function buildDom() {
  document.body.innerHTML = `
    <div id="content-personality">
      <input id="p-call-me" value="Boss" />
      <input id="p-ai-name" value="Hugo" />
      <input id="p-user-city" value="Sydney" />
      <select id="p-user-country"><option value="AU">AU</option></select>
      <select id="p-lang-primary"><option value="zh-HK">zh-HK</option></select>
      <select id="p-lang-secondary"><option value="none">none</option></select>
      <select id="p-response-lang-mode"><option value="auto">auto</option></select>
      <select id="p-response-lang"><option value="zh-HK">zh-HK</option></select>
      <select id="p-mode"><option value="normal">normal</option></select>
      <input id="p-formality" value="3" />
      <input id="p-length" value="3" />
      <input id="p-emoji" value="2" />
      <select id="p-response-format"><option value="prose">prose</option></select>
      <select id="p-topic-focus"><option value="general">general</option></select>
      <input id="p-message-opener" value="" />
      <input id="p-always-do" value="" />
      <input id="p-never-do" value="" />
      <textarea id="p-custom-system-prompt"></textarea>
      <select id="p-comm-style"><option value="efficient">efficient</option></select>
      <select id="voice-select"></select>
    </div>`;
}

// Load a renderer script the way the app does (defer order, shared window scope).
function loadScript(rel) {
  const src = R(rel);
  const fn = new Function(
    "window",
    "document",
    "navigator",
    "console",
    "showToast",
    "_invalidateTTSCache",
    "flashSaveButton",
    "restoreChatInputFocus",
    "refreshPersonalityPreview",
    "selectMode",
    "_swallowedNote",
    src + "\n//# sourceURL=" + rel,
  );
  const noop = () => {};
  fn(window, document, window.navigator, console, noop, noop, noop, noop, noop, noop, noop);
}

describe("personality.voice must survive a settings save (ROW app:personality-voice-reset-on-boot)", () => {
  let saved;
  let resolveNative;

  beforeEach(() => {
    buildDom();
    saved = [];
    delete window.populateVoicePicker;
    delete window.savePersonality;

    window.YOY = {
      // The native-voice IPC that _appendNativeGroup awaits — held open so the
      // test can save EXACTLY inside the "picker is cleared" window.
      invoke: (ch) =>
        ch === "tts:native-voices"
          ? new Promise((res) => {
              resolveNative = () =>
                res({ success: true, platform: "darwin", voices: [{ name: "Sinji", lang: "zh_HK" }] });
            })
          : Promise.resolve({}),
      loadConfig: async () => ({ personality: { voice: PERSISTED } }),
      savePersonality: async (p) => {
        saved.push(p);
        return { success: true };
      },
    };

    loadScript("src/renderer/js/tts-data-constants.js");
    loadScript("src/renderer/js/voice-populate-family.js");
    loadScript("src/renderer/js/personality-settings.js");
  });

  test("a save inside the async picker-repopulate window keeps the persisted voice", async () => {
    // Boot sequence as settings-loaders.js performs it: updateResponseLangVisibility()
    // calls populateVoicePicker() with no argument, then p.voice is restored.
    window.populateVoicePicker("");
    // Pickers are mid-populate here: the <select> was cleared and the native IPC
    // has not answered, so its live value is "".
    const sel = document.getElementById("voice-select");
    expect(sel.options.length).toBe(0);
    expect(sel.value).toBe("");

    // The app's own writer, called from the auto-save that any tweak triggers.
    await window.savePersonality(undefined, { silent: true });

    expect(saved.length).toBe(1);
    // The user never chose "" — the transient empty picker must not become the choice.
    expect(saved[0].voice).toBe(PERSISTED);
  });

  test("control: an explicit user pick is still persisted verbatim", async () => {
    window.populateVoicePicker("");
    if (resolveNative) resolveNative();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const sel = document.getElementById("voice-select");
    // A real voice option exists and the user picks it.
    const opt = document.createElement("option");
    opt.value = "kokoro::af_bella";
    sel.appendChild(opt);
    sel.value = "kokoro::af_bella";

    await window.savePersonality(undefined, { silent: true });
    expect(saved.length).toBe(1);
    expect(saved[0].voice).toBe("kokoro::af_bella");
  });
});
