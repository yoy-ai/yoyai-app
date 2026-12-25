// w1224c — the Capabilities tab must not open on the static "⏳ Detecting…"
// placeholder. Before this fix only weather/news chains were built at boot
// (capabilities-weather-news.js _wnBoot); the six legacy caps (search,
// imagegen, videogen, musicgen, vision, imageedit) were only ever built by
// showTab("skills") -> loadSkillsAutoChains(). So a freshly restarted app sat
// on "⏳ Detecting…" with an empty provider chain until the tab was opened.
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(SRC, p), "utf8");

describe("w1224c — capability auto chains are built at boot", () => {
  const src = read(path.join("renderer", "js", "capabilities-weather-news.js"));

  test("_wnBoot calls window.loadSkillsAutoChains() so all eight caps get a chain", () => {
    const bootIdx = src.indexOf("function _wnBoot()");
    expect(bootIdx).toBeGreaterThan(-1);
    const bootBody = src.slice(bootIdx, src.indexOf("\n  }\n", bootIdx));
    expect(bootBody).toMatch(/window\.loadSkillsAutoChains\(\)/);
    // graceful fallback stays: weather/news still built if the host fn is gone
    expect(bootBody).toMatch(/skBuildAutoChain\(cap\)/);
  });

  test("the legacy badge guard is installed BEFORE the boot call (order matters)", () => {
    const wrapIdx = src.indexOf("window.loadSkillsAutoChains = _wnChains");
    const bootIdx = src.indexOf("function _wnBoot()");
    expect(wrapIdx).toBeGreaterThan(-1);
    expect(bootIdx).toBeGreaterThan(-1);
    expect(wrapIdx).toBeLessThan(bootIdx);
  });

  test("the boot error path is loud (never an empty catch)", () => {
    const bootIdx = src.indexOf("function _wnBoot()");
    const bootBody = src.slice(bootIdx, src.indexOf("\n  }\n", bootIdx));
    expect(bootBody).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    expect(bootBody).toMatch(/console\.debug\(/);
  });
});
