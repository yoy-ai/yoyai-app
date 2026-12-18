const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const MODULE_PATH = path.join(REPO, "src/runtime/language-names.js");
const PP = path.join(REPO, "src/chatroom/personality-prompt.js");
const IE = path.join(REPO, "src/runtime/instruction-engine.js");

// Canonical list from Settings → Personality language dropdown
// (src/renderer/index.html, #p-lang-primary options).
const SUPPORTED = [
  "en",
  "en-GB",
  "zh-CN",
  "zh-HK",
  "zh-TW",
  "ja",
  "ko",
  "hi",
  "vi",
  "th",
  "id",
  "ms",
  "fil",
  "ar",
  "he",
  "tr",
  "az",
  "uz",
  "es",
  "es-MX",
  "fr",
  "de",
  "it",
  "pt",
  "pt-BR",
  "nl",
  "sv",
  "da",
  "no",
  "fi",
  "is",
  "ca",
  "cy",
  "pl",
  "ru",
  "uk",
  "cs",
  "sk",
  "ro",
  "hu",
  "el",
  "bg",
  "hr",
  "sl",
  "lt",
  "lv",
  "et",
  "af",
  "sw",
];

describe("D21 — language name map is complete and shared (single source of truth)", () => {
  test("shared module exists and covers every supported language", () => {
    expect(fs.existsSync(MODULE_PATH)).toBe(true);
    const { LANGUAGE_NAMES } = require(MODULE_PATH);
    const missing = SUPPORTED.filter((c) => !LANGUAGE_NAMES[c]);
    expect(missing).toEqual([]);
  });

  test("previously-uncovered codes resolve to proper English names", () => {
    const { languageName } = require(MODULE_PATH);
    expect(languageName("uk")).toBe("Ukrainian");
    expect(languageName("sv")).toBe("Swedish");
    expect(languageName("he")).toBe("Hebrew");
    expect(languageName("az")).toBe("Azerbaijani");
    expect(languageName("cs")).toBe("Czech");
  });

  test("unknown code falls back to the raw code (no crash)", () => {
    const { languageName } = require(MODULE_PATH);
    expect(languageName("xx-YY")).toBe("xx-YY");
    expect(languageName(null)).toBe("");
  });

  test("personality-prompt uses the shared map (no inline partial map)", () => {
    const src = fs.readFileSync(PP, "utf8");
    expect(src).toMatch(/require\(["'].*language-names["']\)/);
    expect(src).toContain("const langNames = LANGUAGE_NAMES");
  });

  test("instruction-engine uses the shared map (no inline partial map)", () => {
    const src = fs.readFileSync(IE, "utf8");
    expect(src).toMatch(/require\(["'].*language-names["']\)/);
    expect(src).toContain("const langNames = LANGUAGE_NAMES");
  });

  test("Cantonese keys preserved (zh-HK + yue)", () => {
    const { LANGUAGE_NAMES } = require(MODULE_PATH);
    expect(LANGUAGE_NAMES["zh-HK"]).toMatch(/Cantonese|Traditional Chinese/);
    expect(LANGUAGE_NAMES["yue"]).toBe("Cantonese");
  });
});
