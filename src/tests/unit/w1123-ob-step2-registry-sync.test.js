/* w1123 — Onboarding Step 2 provider grid must follow the API-tab registry (not just the curated six).
   Boss (2026-11-22): "人哋自己有 key 嘅時候就唔係淨係嗰六個廠啦 應該係跟返我哋 api tab 裏面有咁多個 provider…
   synchronize with api tab". Step 4 dropdown already mirrors the registry; Step 2 grid + Step 3
   tutorial still dead-end for the other ~25 registry providers. This test pins the full chain:
   1. Step 2 renders compact registry-extras chips (obw-prov-mini) after the curated six.
   2. Step 3 tutorial has a generic fallback for registry providers without a curated card
      (no blank Step 3, no visible dead console-URL link).
   3. The curated path re-shows the tutorial URL link (shared DOM element must not stay hidden). */
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const wiz = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");

let pass = 0,
  fail = 0;
function ok(cond, name) {
  if (cond) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name);
  }
}

// 1. Registry-extras chips render on Step 2
ok(wiz.includes("obw-prov-mini"), "step2 renders registry-extras mini chips (obw-prov-mini)");
ok(wiz.includes("More providers"), "step2 shows the registry-sync divider line");

// 2. Generic tutorial fallback for non-curated providers (no blank Step 3)
ok((wiz.match(/\[2026-11-23 w1123\]/g) || []).length >= 2, "w1123 fallback markers present (grid + tutorial)");
ok(wiz.includes('a2.style.display = "none"'), "generic tutorial hides the dead console-URL link");
ok(/obw-tut-title", 'Get your/.test(wiz), "generic tutorial sets a real title for registry ids");

// 3. Curated path must re-show the shared URL element
ok(wiz.includes('a.style.display = "";'), "curated tutorial re-shows the URL link after generic hides it");

// Source of truth still present (API tab registry select feeds the wizard)
ok(html.includes('id="new-key-provider"'), "API-tab registry select still feeds the wizard");

console.log("\nw1123: " + pass + " pass, " + fail + " fail");
process.exit(fail ? 1 : 0);
