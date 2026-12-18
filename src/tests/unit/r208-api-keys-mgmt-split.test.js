// r208 — u272 api-keys.js seam-1 lineage guard (key CRUD + smart-route family → api-keys-mgmt.js)
// Pins measured post-surgery 2026-11-03 (f0807 fire). Content-anchored lineage via git show base.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import vm from "node:vm";
import { execSync } from "node:child_process";

// [2026-11-04] was a hardcoded author worktree (C:/Users/mr173/YOY/wt-ame-u272):
// the guard could only ever pass on the machine that wrote it. Resolve from the repo.
const WT = require("path").resolve(__dirname, "../../..");
const HOST = path.join(WT, "src/renderer/js/api-keys.js");
const PART = path.join(WT, "src/renderer/js/api-keys-mgmt.js");
const HTML = path.join(WT, "src/renderer/index.html");
const PKG = path.join(WT, "package.json");
const BASE = "8fca35678a3bdce159988f513aa1fb3854bb401b"; // origin/main @ u272 rebase (f1854)

const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const host = fs.readFileSync(HOST, "utf8");
const part = fs.readFileSync(PART, "utf8");
const html = fs.readFileSync(HTML, "utf8");
const FN = [
  "toggleManualModelInput",
  "toggleSmartRoute",
  "updateSmartRouteSelection",
  "resetSmartRouteForm",
  "probeCustomEndpoint",
  "addApiKey",
  "editApiKey",
  "rebuildPriorityList",
  "_saveKeys",
  "deleteApiKey",
  "moveApiKey",
];

// ── declared part amendments (the split zone must stay base-verbatim) ────────
// [2026-11-15 debt beat] #2996 (7ee998c8d) closed the TRULY_EMPTY sink @L269 with
// a bounded log — the ONE post-split change inside the zone. Declared here so G2
// and G6 still assert the zone against BASE bytes: the revert must land byte-exact
// on the pin, and the swap must apply exactly once. Any OTHER part drift still
// turns G2 red, which is the whole point of a lineage guard.
const A4_OLD = `    }).catch(() => {});`;
const A4_NEW = [
  `    }).catch((err) => {`,
  `      console.error("rebuildPriorityList saveRouting error:", err);`,
  `    });`,
].join("\n");
const revertA4 = (s) => s.replace(A4_NEW, A4_OLD);
// ── A5 (2026-11-19 debt beat, row 4.0 src/renderer/js/api-keys-mgmt.js::52) ───
// probeCustomEndpoint CC44 -> 20: five duplicated mechanisms pulled into single
// owners (_fmtTokens, _probeShow, _probeSetBusy, _capLabels, _probeDetectedHtml /
// _tryOracleMatch). Behaviour unchanged. The zone is STILL asserted against BASE
// bytes: A5 is located by anchors only (never line numbers), both sides are pinned
// by content sha, and it is reverted byte-exactly before the BASE compare.
const A5_OPEN_HINT = "Auto-detect model capabilities from custom endpoint";
const A5_TERM = "async function addApiKey(";
const A5_NOW_SHA = "b51c4015b2b4448d"; // 2026-11-19 w67 A8: guarded the oracle invoke (+ declared A8 below)
const A5_BASE_SHA = "a35758ab00a2b5db";
const baseHostSrc = execSync(`git show ${BASE}:src/renderer/js/api-keys.js`, {
  cwd: WT,
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
});
const regionOf = (s) => {
  const hint = s.indexOf(A5_OPEN_HINT);
  const a = s.lastIndexOf("\n", hint) + 1;
  const b = s.indexOf(A5_TERM, a + 1);
  if (hint < 0 || b < 0) throw new Error("A5 anchors not found");
  return s.slice(a, b);
};
const revertA5 = (s) => s.replace(regionOf(s), regionOf(baseHostSrc));
// Single owner for "the part with EVERY declared amendment reverted to BASE bytes".
// ── A8 (2026-11-19 w67 renderer await-safety) ──────────────────────────────
// Three unguarded renderer bridge awaits were guarded on main's behalf; the one inside this zone is the oracle
// IPC in _tryOracleMatch. Without the wrapper a rejected invoke propagated out of the endpoint probe and took the
// whole "detect limits" action with it. Declared here so the BASE comparison stays byte-exact.
const A8_OLD = [
  "async function _tryOracleMatch(modelId, resultEl) {",
  "  if (!modelId) return false;",
  '  const oracle = await window.YOY.invoke("lookup-model-oracle", { modelId });',
].join("\n");
const A8_NEW = [
  "async function _tryOracleMatch(modelId, resultEl) {",
  "  if (!modelId) return false;",
  "  // w67: an IPC rejection here used to propagate out of the endpoint probe, so a dead oracle took the whole",
  '  // "detect limits" action with it. Oracle is the last resort of the detection ladder, not a hard dependency.',
  "  let oracle;",
  "  try {",
  '    oracle = await window.YOY.invoke("lookup-model-oracle", { modelId });',
  "  } catch (e) {",
  '    console.warn("[api-keys] oracle lookup failed:", e && e.message ? e.message : e);',
  "    return false;",
  "  }",
].join("\n");
const revertA8 = (s) => s.replace(A8_NEW, A8_OLD);

// ── A9 (2026-11-19 w67, HOST side) ─────────────────────────────────────────
// Same w67 repair, host copy: _readRoutingCfg awaited the loadConfig bridge outside any try, so a rejection
// (preload not ready) aborted the caller instead of reaching the localStorage fallback the function already owns.
const A9_OLD = [
  "const _readRoutingCfg = async () => {",
  "  const fullCfg = (await window.YOY.loadConfig?.()) || {};",
  "  if (fullCfg.routing) return fullCfg.routing;",
].join("\n");
const A9_NEW = [
  "const _readRoutingCfg = async () => {",
  "  // w67: the bridge call can reject (preload not ready / handler gone). The localStorage fallback below is the",
  "  // documented path for exactly that case, so a rejection must reach it instead of aborting the caller.",
  "  let fullCfg = {};",
  "  try {",
  "    fullCfg = (await window.YOY.loadConfig?.()) || {};",
  "  } catch (e) {",
  '    console.warn("[api-keys] loadConfig failed, using cached routing:", e && e.message ? e.message : e);',
  "  }",
  "  if (fullCfg.routing) return fullCfg.routing;",
].join("\n");

// ── A14 (2026-11-28 #4740, HOST side) ───────────────────────────────────────
// PR #4740 (copy): the empty-state guidance named a Settings tab called "API Keys" that does
// not exist (the shipped tab label is "🔑 API", en.js tab_api). Copy-only; the host empty-state
// string now says "API". Declared so the BASE lineage comparison stays byte-exact.
const A14_OLD =
  "      '<div style=\"padding: 16px; text-align: center; color: #9ca3af; font-size: 13px;\">No API keys saved. Add keys in the API Keys tab to get started.</div>';";
const A14_NEW =
  "      '<div style=\"padding: 16px; text-align: center; color: #9ca3af; font-size: 13px;\">No API keys saved. Add keys in the API tab to get started.</div>';";

// ── A15 (2026-11-29 dispatch, HOST side) ─────────────────────────────────────
// Onboarding best-value recommendation (Boss dispatch): _loadRegistryModels bucket
// entries now carry the shared rule's inputs (costTier/costOut/contextWindow/chatRole)
// so pickBestValueModel ranks on real registry data. Additive metadata passthrough —
// no existing behaviour changed. Declared so the BASE lineage comparison stays byte-exact.
const A15_OLD = `        id: m.id || m.providerModelId,
        label: (m.label || m.id) + ctx + (cost ? " · " + cost : "") + riskBadge,
        riskFlags: rf,
      });`;
const A15_NEW = `        id: m.id || m.providerModelId,
        label: (m.label || m.id) + ctx + (cost ? " · " + cost : "") + riskBadge,
        riskFlags: rf,
        // Dispatch 2026-11-29: carry the best-value rule's inputs (shared with
        // onboarding via pickBestValueModel) — tier, output price, context, role.
        costTier: m.costTier,
        costOut: m.costOut,
        contextWindow: m.contextWindow,
        chatRole: m.chatRole,
      });`;

// ── A10 (2026-11-20 #4058 C2, PART side) ────────────────────────────────────
// PR #4058 part C2: the ollama bridge entry is owned by Advanced-tab Local AI settings, so deleteApiKey
// must refuse to remove it (it gets re-created on every advSaveLocalSettings anyway). Guard block inserted
// at the top of deleteApiKey. Declared here so the BASE comparison stays byte-exact.
const A10_NEW =
  [
    `  // [FIX 2026-11-19 Alex, PR #1b/C2] The ollama bridge entry is OWNED by the`,
    `  // Advanced tab's Local AI settings (advSaveLocalSettings re-creates it on`,
    `  // every save). Deleting it here while that toggle stays ON silently removed`,
    `  // local AI with no reconciliation — two owners of one entry, zero sync.`,
    `  // Block with an explanation pointing at the owning surface.`,
    `  const _victim = apiKeys[index];`,
    `  if (_victim && _victim.provider === "ollama") {`,
    `    if (typeof showToast === "function") {`,
    `      showToast("This entry is managed by Local AI (Settings \\u2192 Advanced). Disable Local AI there to remove it.", "error");`,
    `    }`,
    `    return renderApiKeys();`,
    `  }`,
  ].join("\n") + "\n";
const revertA10 = (s) => s.replace(A10_NEW, "");
// ── A11 (2026-11-22 A2 settings:api#140, PART side) ────────────────────────
// The Settings save path never consulted the existing validator: addApiKey persisted
// any string ("corr=sk-invalid" included) because api-key-validator.js only paints
// blur-time feedback and never gates a save. Save-gate block inserted right after the
// empty-key check: definitive {valid:false} refuses to persist with a visible error;
// an unreachable probe (offline / bridge missing) warns and lets the save through.
// Declared here so the BASE comparison stays byte-exact.
const A11_NEW =
  [
    `    // A2 settings:api#140 — the Settings save path never consulted the`,
    `    // validator that already existed (api-key-validator.js paints blur-time`,
    `    // feedback but never gates a save), so any string ("corr=sk-invalid")`,
    `    // persisted as a key. Gate the save on the SAME validate-api-key bridge`,
    `    // the onboarding wizard uses. Only a definitive {valid:false} refuses to`,
    `    // persist; an unreachable probe (offline / bridge missing) warns and lets`,
    `    // the save through — a broken probe must not lock a valid key out of the`,
    `    // app. That is deliberate degradation, not a silent pass.`,
    `    if (key && !_localProviders.has(provider)) {`,
    `      let _verdict = null;`,
    `      if (typeof window.YOY?.validateApiKey === "function") {`,
    `        try {`,
    `          _verdict = await window.YOY.validateApiKey({ key, provider });`,
    `        } catch (e) {`,
    `          console.warn("[api-keys] key validation probe unavailable:", e?.message || e);`,
    `        }`,
    `      }`,
    `      if (_verdict && _verdict.valid === false) {`,
    `        showToast("❌ " + (_verdict.error || "API key validation failed - please check your key"), "error");`,
    `        return; // refuse: nothing pushed to apiKeys, nothing saved`,
    `      }`,
    `      if (!_verdict) {`,
    `        showToast("⚠️ Could not verify this key right now — saved anyway", "warning");`,
    `      }`,
    `    }`,
  ].join("\n") + "\n\n"; // trailing blank line: the block was inserted between two existing blank lines
const revertA11 = (s) => s.replace(A11_NEW, "");
// ── A12 (2026-11-22 A2 settings:api#140, PART side — ON TOP of A11) ────────
// A11's gate refused EVERY {valid:false}, and the IPC handler produced exactly one
// shape for three different outcomes: provider-refused (401/403), probe-never-answered
// (timeout/DNS/5xx/429) and provider-unknown. So a network blip while saving a valid
// key made the app reject it with "check your API key" — misleading and unfixable from
// the user's side (Charles, 2026-11-22 22:02). model-handlers.js now returns `kind`;
// the gate refuses a REAL verdict and lets an unreachable probe through with a warning.
// Declared here so the BASE comparison stays byte-exact; revertA12 restores A11's bytes
// so revertA11 can still remove the whole block.
const A12_OLD = [
  `      if (_verdict && _verdict.valid === false) {`,
  `        showToast("\u274C " + (_verdict.error || "API key validation failed - please check your key"), "error");`,
  `        return; // refuse: nothing pushed to apiKeys, nothing saved`,
  `      }`,
  `      if (!_verdict) {`,
  `        showToast("\u26A0\uFE0F Could not verify this key right now \u2014 saved anyway", "warning");`,
  `      }`,
].join("\n");
const A12_NEW = [
  `      // A2 settings:api#140 \u2014 "rejected" and "unreachable" are different answers.`,
  `      // The IPC verdict carries \`kind\`; only a real verdict may refuse a save.`,
  `      // An unreachable probe (kind "unknown") warns and lets the key through:`,
  `      // a network blip must not lock a valid key out of the app (Charles, 22:02).`,
  `      if (_verdict && _verdict.valid === false && _verdict.kind !== "unknown") {`,
  `        showToast("\u274C " + (_verdict.error || "API key validation failed - please check your key"), "error");`,
  `        return; // refuse: nothing pushed to apiKeys, nothing saved`,
  `      }`,
  `      if (!_verdict || _verdict.kind === "unknown") {`,
  `        showToast("\u26A0\uFE0F Could not verify this key right now \u2014 saved anyway", "warning");`,
  `      }`,
].join("\n");
const revertA12 = (s) => s.replace(A12_NEW, A12_OLD);
// ── A13 (2026-11-22 A2 settings:api, PART side — on top of A12) ──────────
// A bare updateModelDropdown() call threw a ReferenceError AFTER saveApiKeys() had
// already persisted the key — the catch then showed "Error adding API key", a false
// failure that pushed the user to retry and create a duplicate. api-keys-models.js
// owns updateModelDropdown and loads after this script; guard it exactly the way the
// other call sites in the codebase do (api-keys.js:477, email-lang-lists.js:271).
// Declared here so the BASE comparison stays byte-exact.
const A13A_NEW = [
  `    // A2 settings:api — UI refresh must never turn a successful save into a`,
  `    // false "Error adding API key": api-keys-models.js owns updateModelDropdown`,
  `    // and loads after this script. Guard it the same way every other call`,
  `    // site in the codebase does (api-keys.js:477, email-lang-lists.js:271).`,
  `    if (typeof updateModelDropdown === "function") updateModelDropdown();`,
].join("\n");
const A13A_OLD = `    updateModelDropdown();`;
const A13B_NEW = `  if (typeof updateModelDropdown === "function") updateModelDropdown(item.model || "");`;
const A13B_OLD = `  updateModelDropdown(item.model || "");`;
const revertA13 = (s) => s.replace(A13A_NEW, A13A_OLD).replace(A13B_NEW, A13B_OLD);
// ── A16 (2026-12-07 Charles, PART side — on top of A13) ──────────────────────
// rebuildPriorityList wrote GLOBAL indices (`${provider}:${i}`) while the shared resolver
// (src/shared/priority-list-resolver.js, #4815 frozen semantics) reads "provider:N" as the Nth key
// OF THAT PROVIDER. The two coincide only while a provider's keys start at index 0. On Grace's live
// config (zai keys at globals 1..7) the list named one key TWICE and pushed her first zai key to the
// tail as "unlisted" — one fallback silently missing from the ranked order. The builder now calls the
// single owner (YoyPriorityList.buildPriorityList → canonical "provider:ordinal"); the inline form
// survives only as the fallback for a not-yet-loaded resolver. Declared so the BASE compare stays
// byte-exact, and pinned by p3-priority-list-format.test.js (behaviour) — not by this sha alone.
const A16_NEW = [
  `  // [2026-12-07 Grace] Canonical form from the single owner. The old inline wrote GLOBAL indices; read`,
  `  // as provider ordinals (whenever a provider's keys do not start at index 0) that named one key twice`,
  `  // and pushed another out of the ranked order — one fallback silently missing.`,
  `  const _PL = globalThis.YoyPriorityList;`,
  `  const newPriorityList =`,
  `    _PL && typeof _PL.buildPriorityList === "function"`,
  `      ? _PL.buildPriorityList(apiKeys)`,
  `      : apiKeys.map((k, i) => (k?.key ? (k.provider || "unknown") + ":" + i : null)).filter(Boolean); // resolver not loaded yet: legacy form, healed on read`,
].join("\n");
const A16_OLD = `  const newPriorityList = apiKeys.map((k, i) => (k?.key ? (k.provider || "unknown") + ":" + i : null)).filter(Boolean);`;
const revertA16 = (s) => s.replace(A16_NEW, A16_OLD);
// ── A17 (2026-12-12 Charles, PART side — on top of A16) ──────────────────────
// Boss 2026-12-12 22:40: "I edit the key, save, it saves again, and the same key is added once more at the bottom."
// addApiKey could produce a second copy of one key three ways: no duplicate check on the add path, "edit"
// (editingApiKeyIndex) re-read after the validation await, and two saves in flight at once. The save also puts
// the list back when the main process refuses it (the W63 contract deleteApiKey/moveApiKey already keep).
// Behaviour is pinned by api-keys-save-no-duplicate.test.js; this declares the three byte regions (anchors only,
// never line numbers) so the BASE comparison stays byte-exact.
const A17A_OPEN = "// ── 2026-12-12 (Boss:";
const A17A_END = '  try {\n    const key = document.getElementById("new-api-key").value.trim();';
const A17B_OPEN = "    let _updatedExisting = false;";
const A17B_END = '    document.getElementById("new-api-key").value = "";';
const A17B_BASE = [
  "    if (editingApiKeyIndex >= 0) apiKeys[editingApiKeyIndex] = payload;",
  "    else apiKeys.push(payload);",
  "",
  "    const wasEditing = editingApiKeyIndex >= 0;",
  "    // MS-STORE-CERT FIX (2026-10-13): surface a REAL save failure instead",
  '    // of always showing "API key added!" when nothing persisted.',
  "    const _saveRes = await window.YOY.saveApiKeys(apiKeys);",
  "    if (_saveRes && _saveRes.success === false) {",
  '      showToast("Could not save API key: " + (_saveRes.error || "unknown error"), "error");',
  "      return;",
  "    }",
  A17B_END,
].join("\n");
const A17C_OPEN = "    showToast(\n      wasEditing";
const A17C_END = "function editApiKey(index) {";
const A17C_BASE = [
  '    showToast(wasEditing ? "API key updated!" : "API key added!", "success");',
  "  } catch (e) {",
  '    console.error("addApiKey error:", e);',
  '    showToast("Error adding API key: " + e.message, "error");',
  "  }",
  "}",
  "",
  A17C_END,
].join("\n");
// swap ONE anchor-delimited region [open .. end] for the BASE bytes; every anchor must occur exactly once
const _swapA17 = (s, open, end, base, tag) => {
  const a = s.indexOf(open);
  const again = s.indexOf(open, a + 1);
  const b = a < 0 ? -1 : s.indexOf(end, a + 1);
  if (a < 0 || again >= 0 || b < 0) throw new Error("A17 anchors not unique: region " + tag);
  return s.slice(0, a) + base + s.slice(b + end.length);
};
const revertA17 = (s) =>
  _swapA17(
    _swapA17(_swapA17(s, A17C_OPEN, A17C_END, A17C_BASE, "C"), A17B_OPEN, A17B_END, A17B_BASE, "B"),
    A17A_OPEN,
    A17A_END,
    "async function addApiKey() {\n" + A17A_END,
    "A",
  );
const baseVerbatimZone = (rawZone) =>
  revertA4(revertA5(revertA8(revertA10(revertA11(revertA12(revertA13(revertA16(revertA17(rawZone)))))))));
// ── A6 (2026-11-19 beat: PRE-EXISTING red on main, re-anchored) ──────────────
// The #798 zhipu-ambiguity port landed in src/renderer/js/api-keys.js WITHOUT a
// declared amendment here, so r208 G1 (host sha) and G6 (lineage) went red on
// origin/main itself. Measured: both assertions fail IDENTICALLY on a clean
// origin/main (7bcff6e5f) checkout, and this branch does not touch api-keys.js
// (branch and main sha16 both da05eec4edf009e7). This declares the drift by
// content, exactly as A4/A5 are declared: anchors only, never line numbers.
const A6_OLD = [
  "    if (sel && sel.value !== hit.provider) {",
  "      sel.value = hit.provider;",
  '      if (typeof updateModelDropdown === "function") updateModelDropdown();',
  '      if (typeof updateProviderHint === "function") updateProviderHint();',
  "    }",
].join("\n");
const A6_NEW = [
  "    // [FIX 2026-11-19, port of window #798] id.secret key shape is AMBIGUOUS:",
  "    // z.ai, z.ai coding-plan and Zhipu BigModel all issue 32hex.16alnum keys",
  "    // (same company, three endpoints). Old code force-switched the dropdown on",
  '    // paste — hijacking explicit "Z.AI (Coding Plan)" choices to zhipu (dead',
  '    // endpoint, "token invalid" spam). Now: auto-detect only PRE-SELECTS an EMPTY',
  "    // dropdown; the ambiguous zhipu shape NEVER overrides — hint only.",
  '    const isAmbiguousZhipuShape = hit.provider === "zhipu";',
  "    const dropdownEmpty = !sel || !sel.value;",
  "    if (sel && sel.value !== hit.provider && dropdownEmpty && !isAmbiguousZhipuShape) {",
  "      sel.value = hit.provider;",
  '      if (typeof updateModelDropdown === "function") updateModelDropdown();',
  '      if (typeof updateProviderHint === "function") updateProviderHint();',
  "    } else if (isAmbiguousZhipuShape && dropdownEmpty) {",
  "      if (text)",
  "        text.textContent =",
  '          "Zhipu/z.ai key detected — confirm the provider: Z.AI (Coding Plan), Z.AI (Balance), or Zhipu BigModel (China)";',
  "    }",
].join("\n");

// ── A7 (2026-11-19 beat, queue row 4.0 src/renderer/js/api-keys.js::238) ───
// updateCurrentAIDisplay CC38 -> thin orchestrator: 5 mechanisms -> 5 single
// owners (_setAiDot/_paintNoKeyState/_readRoutingCfg+_pickFromPriorityList/
// _pickFromTask1/_resolveActiveKey/_paintActiveKey). Behaviour byte-equivalent:
// every DOM write and the A3 bounded-warn catch preserved verbatim; keys[0]
// fallbacks made explicit (|| keys[0]) instead of implicit fall-through.
const A7_OLD = [
  "async function updateCurrentAIDisplay() {",
  '  const label = document.getElementById("current-ai-label");',
  '  const dot = document.getElementById("current-ai-dot");',
  "  if (!label) return;",
  "  try {",
  "    const keys = apiKeys || [];",
  "    if (keys.length === 0) {",
  '      label.textContent = "No API Key \u2014 Add one in API Settings";',
  "      if (dot) {",
  '        dot.style.background = "#0284c7";',
  "      }",
  "    } else {",
  "      // Use routing priority to find active key \u2014 check priorityList then task1 (dropdown saves as task1)",
  "      let active = keys[0];",
  "      try {",
  "        const fullCfg = (await window.YOY.loadConfig?.()) || {};",
  '        const routing = fullCfg.routing || (function(){try{return JSON.parse(localStorage.getItem("YOY-routing")||"{}")||{}}catch(_){return {}}})();',
  "        const priorityList = routing.priorityList || [];",
  '        const task1 = routing.task1 || localStorage.getItem("YOY-preferred-model") || "";',
  "",
  "        if (priorityList.length > 0) {",
  "          for (const entry of priorityList) {",
  '            const [, idxStr] = entry.split(":");',
  "            const idx = parseInt(idxStr, 10);",
  "            if (!isNaN(idx) && keys[idx]?.key) {",
  "              active = keys[idx];",
  "              break;",
  "            }",
  "          }",
  '        } else if (task1 && task1 !== "auto" && task1 !== "local") {',
  '          // task1 format: "provider:keyIndex"',
  '          const parts = task1.split(":");',
  "          const idx = parseInt(parts[1], 10);",
  "          if (!isNaN(idx) && keys[idx]?.key) {",
  "            active = keys[idx];",
  "          } else {",
  "            // fallback: match by provider name",
  "            const byProvider = keys.find((k) => k.provider === parts[0]);",
  "            if (byProvider) active = byProvider;",
  "          }",
  "        }",
  "      } catch (e) {",
  "        // expected \u2014 routing cfg/localStorage unreadable in hardened webviews; keys[0] fallback below is the documented behaviour",
  '        console.warn("[renderer:api-keys] routing lookup failed:", e?.message ? e.message : String(e).slice(0, 80));',
  "      }",
  "",
  "      // Show actual model name \u2014 no nickname suffix",
  '      let modelLabel = _formatModelLabel(active.model || active.provider || "Cloud AI");',
  "      // Smart Route keys have model=null \u2014 show provider + route indicator",
  "      if (active.smartRoute) {",
  '        modelLabel = _formatModelLabel(active.provider || "AI") + " \u26a1";',
  "      }",
  "      label.textContent = modelLabel;",
  "      if (dot) {",
  '        dot.style.background = "#10b981";',
  "      }",
  "    }",
  "  } catch (e) {",
  '    label.textContent = "Not connected \u2014 add a key below";',
  "    if (dot) {",
  '      dot.style.background = "#d1d5db";',
  "    }",
  "  }",
  "}",
].join("\n");
const A7_NEW = [
  "// [2026-11-19 debt beat, queue row 4.0] updateCurrentAIDisplay CC38 -> thin",
  "// orchestrator: 5 mechanisms -> 5 single owners (no-key paint / routing cfg",
  "// read / priorityList pick / task1 pick / active-key paint). Behaviour byte-equivalent.",
  "// single owner: dot colour (null-safe)",
  "const _setAiDot = (dot, colour) => {",
  "  if (dot) dot.style.background = colour;",
  "};",
  "",
  "// single owner: no-keys empty state",
  "const _paintNoKeyState = (label, dot) => {",
  '  label.textContent = "No API Key \u2014 Add one in API Settings";',
  '  _setAiDot(dot, "#0284c7");',
  "};",
  "",
  "// single owner: routing cfg read (loadConfig first, localStorage fallback)",
  "const _readRoutingCfg = async () => {",
  "  const fullCfg = (await window.YOY.loadConfig?.()) || {};",
  "  if (fullCfg.routing) return fullCfg.routing;",
  "  try {",
  '    return JSON.parse(localStorage.getItem("YOY-routing") || "{}") || {};',
  "  } catch (_) {",
  "    return {};",
  "  }",
  "};",
  "",
  '// single owner: first valid "provider:idx" entry of routing.priorityList',
  "const _pickFromPriorityList = (priorityList, keys) => {",
  "  for (const entry of priorityList) {",
  '    const [, idxStr] = entry.split(":");',
  "    const idx = parseInt(idxStr, 10);",
  "    if (!isNaN(idx) && keys[idx]?.key) return keys[idx];",
  "  }",
  "  return null;",
  "};",
  "",
  '// single owner: task1 "provider:idx" (or plain provider) with name fallback',
  "const _pickFromTask1 = (task1, keys) => {",
  '  const parts = task1.split(":");',
  "  const idx = parseInt(parts[1], 10);",
  "  if (!isNaN(idx) && keys[idx]?.key) return keys[idx];",
  "  return keys.find((k) => k.provider === parts[0]) || null;",
  "};",
  "",
  "// single owner: resolve active key via routing (priorityList > task1 > keys[0])",
  "const _resolveActiveKey = async (keys) => {",
  "  try {",
  "    const routing = await _readRoutingCfg();",
  "    const priorityList = routing.priorityList || [];",
  '    const task1 = routing.task1 || localStorage.getItem("YOY-preferred-model") || "";',
  "    if (priorityList.length > 0) return _pickFromPriorityList(priorityList, keys) || keys[0];",
  '    if (task1 && task1 !== "auto" && task1 !== "local") return _pickFromTask1(task1, keys) || keys[0];',
  "  } catch (e) {",
  "    // expected \u2014 routing cfg/localStorage unreadable in hardened webviews; keys[0] fallback below is the documented behaviour",
  '    console.warn("[renderer:api-keys] routing lookup failed:", e?.message ? e.message : String(e).slice(0, 80));',
  "  }",
  "  return keys[0];",
  "};",
  "",
  "// single owner: active key label + dot (model name; \u26a1 for Smart Route)",
  "const _paintActiveKey = (label, dot, active) => {",
  "  // Show actual model name \u2014 no nickname suffix",
  '  let modelLabel = _formatModelLabel(active.model || active.provider || "Cloud AI");',
  "  // Smart Route keys have model=null \u2014 show provider + route indicator",
  "  if (active.smartRoute) {",
  '    modelLabel = _formatModelLabel(active.provider || "AI") + " \u26a1";',
  "  }",
  "  label.textContent = modelLabel;",
  '  _setAiDot(dot, "#10b981");',
  "};",
  "",
  "async function updateCurrentAIDisplay() {",
  '  const label = document.getElementById("current-ai-label");',
  '  const dot = document.getElementById("current-ai-dot");',
  "  if (!label) return;",
  "  try {",
  "    const keys = apiKeys || [];",
  "    if (keys.length === 0) {",
  "      _paintNoKeyState(label, dot);",
  "    } else {",
  "      // Use routing priority to find active key \u2014 check priorityList then task1 (dropdown saves as task1)",
  "      const active = await _resolveActiveKey(keys);",
  "      _paintActiveKey(label, dot, active);",
  "    }",
  "  } catch (e) {",
  '    label.textContent = "Not connected \u2014 add a key below";',
  '    _setAiDot(dot, "#d1d5db");',
  "  }",
  "}",
].join("\n");

describe("G1 pins + hygiene", () => {
  // Content-anchored pins only: sha256 of file bytes. No line-count literals —
  // a rebase shifts geometry and a numeric pin turns that into a fake red (f1849).
  it("host pinned by content sha, under the 800L lane target", () => {
    // a3c7f47c920cba76 = 2026-11-19 debt beat re-anchor: updateCurrentAIDisplay CC38 ->
    // thin orchestrator + 6 single owners (declared A7; queue row 4.0 api-keys.js::238).
    // prior: da05eec4edf009e7 = 2026-11-19 re-anchor: #798 zhipu-ambiguity port (declared A6)
    // prior: 566e12318e86eac6 = 2026-11-18 debt beat: loadTrialStatus CC54 -> 5 owners (A5)
    // prior: 579ff543321a4922 = 2026-11-14 debt beat: routing-lookup empty catch -> bounded warn
    // 46e3a1a96c40ea29 = 2026-11-29 dispatch: _loadRegistryModels bucket entries carry the
    // best-value rule inputs (costTier/costOut/contextWindow/chatRole; declared A15).
    // prior: 04793c4d89f9054b = 2026-11-28 #4740: empty-state guidance names the real "API" tab (declared A14)
    // prior: 4c634cc64dbf03a2 = 2026-11-19 w67 A8: guarded the oracle invoke
    expect(sha(host).slice(0, 16)).toBe("46e3a1a96c40ea29");
    expect(host.split("\n").length).toBeLessThanOrEqual(800);
  });
  it("part pinned by content sha, under the 800L lane target", () => {
    // 3081bda9c71dc04f = 2026-11-19 debt beat re-anchor: probeCustomEndpoint CC44 -> 20,
    // five single owners (declared part amendment A5 above).
    // prior: 1c1c66f0fd34baee = 2026-11-15 debt beat re-anchor: #2996 (7ee998c8d)
    // closed the TRULY_EMPTY sink @L269 with a bounded log (declared A4).
    // 809c3e7879c4af2f = 2026-11-20 #4058 C2: deleteApiKey refuses to delete the ollama bridge entry
    // (owned by Advanced-tab Local AI; declared part amendment A10 above).
    // prior: 854c9b8d434f3eae = 2026-11-19 w67 A8: guarded the oracle invoke
    // 84f259ac2bc36719 = 2026-12-07 Charles: rebuildPriorityList writes the canonical "provider:ordinal"
    // form through the shared owner instead of global indices (declared A16 on top of A13; Grace's
    // duplicate-key / missing-fallback defect). Behaviour pinned by p3-priority-list-format.test.js.
    // bc3b976bbc4ba562 = 2026-12-12 Charles: one save can never add a second copy of the same key — in-flight
    // guard, edit target captured before the first await, same provider+key updates in place, refused save
    // rolls the list back (declared A17 on top of A16; Boss's repeated-key report).
    // Behaviour pinned by api-keys-save-no-duplicate.test.js.
    expect(sha(part).slice(0, 16)).toBe("bc3b976bbc4ba562");
    // prior: 612b1e97252f6181 = 2026-11-23 A2 settings:api: guard updateModelDropdown add+edit paths (declared A13 on top of A12)
    // prior: 71e6d5e566e01e3f = 2026-11-22 A2 settings:api#140: save gate refuses a REAL verdict only — an unreachable probe (kind "unknown") warns and saves (declared A12 on top of A11)
    // prior: ffd394a04d730073 = 2026-11-22 A2 settings:api#140: save-gate on validateApiKey (declared A11)
    expect(part.split("\n").length).toBeLessThanOrEqual(800);
  });
  it("host parses as script (vm.Script)", () => {
    expect(() => new vm.Script(host)).not.toThrow();
  });
  it("part parses as script (vm.Script)", () => {
    expect(() => new vm.Script(part)).not.toThrow();
  });
});

describe("G2 zone transform-verbatim", () => {
  it("part = header comment + byte-verbatim zone (base sha 336d48c10c9c723f, + declared A4/A5)", () => {
    const lines = part.split("\n");
    expect(lines[0]).toContain("u272 seam-1");
    const rawZone = lines.slice(1).join("\n");
    // The pin is on BASE bytes: revert BOTH declared amendments, then compare.
    expect(rawZone.split(A4_NEW).length - 1).toBe(1); // A4 applied exactly once
    expect(rawZone.split(A5_OPEN_HINT).length - 1).toBe(1); // exactly one A5 region
    expect(rawZone.split(A8_NEW).length - 1).toBe(1); // A8 applied exactly once (w67 oracle guard)
    expect(rawZone.split(A10_NEW).length - 1).toBe(1); // A10 applied exactly once (#4058 C2 guard)
    expect(rawZone.split(A12_NEW).length - 1).toBe(1); // A12 applied exactly once (A2 settings:api#140 unreachable-vs-rejected)
    expect(rawZone.split("let _verdict = null;").length - 1).toBe(1); // A11 gate still present exactly once
    expect(rawZone.split(A13A_NEW).length - 1).toBe(1); // A13a applied exactly once (A2 settings:api updateModelDropdown guard, add path)
    expect(rawZone.split(A13B_NEW).length - 1).toBe(1); // A13b applied exactly once (edit path)
    expect(rawZone.split(A16_NEW).length - 1).toBe(1); // A16 applied exactly once (canonical priorityList builder)
    expect(rawZone.split(A17A_OPEN).length - 1).toBe(1); // A17a applied exactly once (in-flight guard + edit index captured first)
    expect(rawZone.split(A17B_OPEN).length - 1).toBe(1); // A17b applied exactly once (same key updates in place + rollback)
    expect(rawZone.split(A17C_OPEN).length - 1).toBe(1); // A17c applied exactly once (result toast + finally)
    expect(sha(regionOf(revertA17(rawZone))).slice(0, 16)).toBe(A5_NOW_SHA); // A5 region measured with A17 reverted
    expect(sha(regionOf(baseHostSrc)).slice(0, 16)).toBe(A5_BASE_SHA);
    expect(sha(baseVerbatimZone(rawZone)).slice(0, 16)).toBe("336d48c10c9c723f");
  });
  it("zone opens with toggleManualModelInput decl", () => {
    expect(part.split("\n")[1]).toBe(
      "function toggleManualModelInput() {} // removed — custom model entry is in Custom Endpoint form",
    );
  });
  it("all 11 family decls present in part", () => {
    for (const f of FN) expect(part.includes("function " + f + "(")).toBe(true);
  });
});

describe("G3 host zero residue + binding retention", () => {
  it("none of the 11 decls remain in host", () => {
    for (const f of FN) expect(host.includes("function " + f + "(")).toBe(false);
  });
  it("editingApiKeyIndex let-binding stays in host (cross-script global)", () => {
    expect(host.includes("let editingApiKeyIndex = -1;")).toBe(true);
  });
  it("window exports intact (addApiKey / moveApiKey / toggleSmartRoute)", () => {
    expect(host.includes("window.addApiKey = addApiKey;")).toBe(true);
    expect(host.includes("window.moveApiKey = moveApiKey;")).toBe(true);
    expect(host.includes("window.toggleSmartRoute = toggleSmartRoute;")).toBe(true);
  });
});

describe("G4 wiring", () => {
  it("index.html loads mgmt exactly once, immediately BEFORE api-keys.js", () => {
    const mgmt = html.split("js/api-keys-mgmt.js").length - 1;
    const hostTag = html.split('js/api-keys.js"></script>').length - 1;
    expect(mgmt).toBe(1);
    expect(hostTag).toBe(1);
    const lm = html.lastIndexOf("js/api-keys-mgmt.js");
    const lh = html.lastIndexOf('js/api-keys.js"></script>');
    expect(lm).toBeGreaterThan(0);
    expect(lh).toBeGreaterThan(lm);
  });
  it("package.json knip.entry includes part, still valid JSON", () => {
    expect(html).toBeTruthy();
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/api-keys-mgmt.js");
  });
});

describe("G5 runtime (vm harness: part→host, browser-like globals)", () => {
  const makeCtx = () => {
    const el = () => ({
      innerHTML: "",
      textContent: "",
      value: "",
      checked: false,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      appendChild() {},
      addEventListener() {},
      querySelectorAll: () => [],
      querySelector: () => null,
      closest: () => null,
    });
    const sandbox = {};
    sandbox.window = sandbox;
    const els = {};
    const byId = (id) => els[id] || (els[id] = el()); // memoized registry — DOM side effects observable
    sandbox.__els = els;
    sandbox.document = {
      readyState: "loading",
      getElementById: byId,
      querySelector: byId,
      querySelectorAll: () => [],
      createElement: el,
      addEventListener() {},
    };
    sandbox.console = console;
    sandbox.showToast = () => {};
    sandbox.window.YOY = { saveApiKeys: async () => true, savePriorityList: async () => true };
    const preludeNames = [
      "checkAllApiKeys",
      "fetchLocalModels",
      "prefillProvider",
      "_skillModelsForSurface",
      "findSavedApiKeyForProvider",
      "getDiscoveredBucket",
      "getFallbackBucketMap",
      "getSurfaceModels",
      "normalizeSurfaceBucketMap",
      "refreshModelDropdowns",
      "renderSurfaceModelOptions",
      "resolveRefreshApiKey",
      "updateApiHealthUI",
      "updateModelDropdown",
      "updateProviderHint",
      "updateApiStatus",
    ];
    const prelude = "var " + preludeNames.map((n) => `${n} = function(){}`).join(", ") + "; var apiKeys = [];";
    const ctx = vm.createContext(sandbox);
    new vm.Script(prelude).runInContext(ctx);
    new vm.Script(part).runInContext(ctx); // mgmt loads first (mirrors index.html order)
    new vm.Script(host).runInContext(ctx);
    return ctx;
  };
  it("part+host evaluate cleanly in shared context", () => {
    expect(() => makeCtx()).not.toThrow();
  });
  it("all 11 mgmt functions are global after load", () => {
    const ctx = makeCtx();
    for (const f of FN) expect(typeof ctx[f]).toBe("function");
  });
  it("host window exports bind to the mgmt definitions (identity)", () => {
    const ctx = makeCtx();
    expect(ctx.window.addApiKey).toBe(ctx.addApiKey);
    expect(ctx.window.moveApiKey).toBe(ctx.moveApiKey);
    expect(ctx.window.toggleSmartRoute).toBe(ctx.toggleSmartRoute);
  });
  it("editingApiKeyIndex binding lives in host context (= -1, via lexical probe)", () => {
    const ctx = makeCtx();
    const probe = new vm.Script('typeof editingApiKeyIndex + "|" + editingApiKeyIndex').runInContext(ctx);
    expect(probe).toBe("number|-1");
  });
  it('real host logic smoke: detectProviderFromKey("sk-proj-…") auto-selects openai', () => {
    const ctx = makeCtx();
    ctx.window.detectProviderFromKey("sk-proj-abcdefgh1234567890");
    expect(ctx.__els["new-key-provider"].value).toBe("openai");
    expect(ctx.__els["ap-detect-text"].textContent).toContain("OpenAI (GPT)");
    expect(ctx.__els["ap-detect-banner"].classList.added).toBeUndefined(); // classList no-op stub — just proving call path
  });
});

describe("G6 lineage vs origin/main base", () => {
  const baseHost = baseHostSrc;
  // Fully content-anchored: the zone is LOCATED by its own bytes in the base blob,
  // never by line numbers (those drift on every rebase).
  // [2026-11-15 debt beat] locate the seam with the BASE-verbatim zone (A4 reverted),
  // since the live part carries exactly that one declared post-split amendment.
  const zone = baseVerbatimZone(part.split("\n").slice(1).join("\n"));
  const seam = baseHost.indexOf(zone);
  it("base host is the pre-split monster (content pin, no line literal)", () => {
    expect(sha(baseHost).slice(0, 16)).toBe("5f7efad63a48ebe6");
    expect(baseHost.split("\n").length).toBeGreaterThan(host.split("\n").length);
  });
  it("part zone occurs exactly once in base host, byte-for-byte", () => {
    expect(seam).toBeGreaterThan(0);
    expect(baseHost.split(zone).length - 1).toBe(1);
    expect(sha(zone).slice(0, 16)).toBe("336d48c10c9c723f");
  });
  it("host = base minus (seam blank line + zone) + six pinned amendments (2026-11-09 ×2, 2026-11-14 ×1, 2026-11-18 ×1, 2026-11-19 ×2)", () => {
    // Re-based 2026-11-09 (B3, Boss report): after the u272 surgery the host
    // received TWO intentional amendments (DeepSeek/Zhipu key-shape detection +
    // ambiguous-banner copy). The guard now derives base-minus-zone and applies
    // EXACTLY those pinned amendments — any OTHER drift still turns red.
    // 2026-11-14 debt beat: A3 — routing-lookup empty catch -> bounded tagged
    // warn (#2911 convention, instrumentation only, keys[0] fallthrough unchanged).
    expect(baseHost.charAt(seam - 1)).toBe("\n"); // seam blank line consumed by surgery
    const derived = baseHost.slice(0, seam - 1) + baseHost.slice(seam + zone.length);

    const A1_ANCHOR = `  { re: /^sk-sp-/, provider: "qwen-coding", label: "Alibaba Coding Plan (Intl)" },\n];`;
    const A1_BLOCK = [
      `  { re: /^sk-sp-/, provider: "qwen-coding", label: "Alibaba Coding Plan (Intl)" },`,
      `  // [2026-11-09] Boss report: GLM/DeepSeek keys hit the "provider unclear" cross`,
      `  // even though they are valid. These are the documented key shapes:`,
      `  //   DeepSeek  = sk- + 32 hex        Zhipu/BigModel = id.secret (32hex.16alnum)`,
      `  { re: /^sk-[a-f0-9]{32}$/i, provider: "deepseek", label: "DeepSeek" },`,
      `  { re: /^[a-f0-9]{32}\\.[A-Za-z0-9]{16}$/, provider: "zhipu", label: "Zhipu GLM (BigModel)" },`,
      `];`,
    ].join("\n");

    const A2_OLD = [
      `    if (icon) icon.textContent = "\u2753";`,
      `    if (text) text.textContent = "Key format recognized but provider unclear \u2014 pick manually below";`,
    ].join("\n");
    const A2_NEW = [
      `    if (icon) icon.textContent = "\u2139\uFE0F";`,
      `    if (text) text.textContent = "Key looks valid \u2014 just confirm the provider in the list below, then save.";`,
    ].join("\n");

    let expected = derived;
    expect(expected.includes(A2_OLD)).toBe(true); // amendment target present in derivation
    expected = expected.replace(A2_OLD, A2_NEW);
    expect(expected.includes(A1_ANCHOR)).toBe(true); // amendment anchor present
    expected = expected.replace(A1_ANCHOR, A1_BLOCK);

    const A3_OLD = [`      } catch (_) {}`, ``, `      // Show actual model name — no nickname suffix`].join("\n");
    const A3_NEW = [
      `      } catch (e) {`,
      `        // expected — routing cfg/localStorage unreadable in hardened webviews; keys[0] fallback below is the documented behaviour`,
      `        console.warn("[renderer:api-keys] routing lookup failed:", e?.message ? e.message : String(e).slice(0, 80));`,
      `      }`,
      ``,
      `      // Show actual model name — no nickname suffix`,
    ].join("\n");
    expect(expected.includes(A3_OLD)).toBe(true); // amendment target present in derivation
    expected = expected.replace(A3_OLD, A3_NEW);

    // A5 (2026-11-18 debt beat): trial-status zone BEFORE — CC54 loadTrialStatus monolith + silent catch
    const A5_OLD = [
      "// ── Trial Status ───────────────────────────────────────────────────────",
      "async function loadTrialStatus() {",
      "  try {",
      "    const t = await window.YOY.trial?.status?.();",
      "    if (!t) return;",
      "",
      '    const banner = document.getElementById("trial-banner");',
      '    const divActive = document.getElementById("trial-active");',
      '    const divLimit = document.getElementById("trial-limit");',
      '    const divExpiring = document.getElementById("trial-expiring");',
      '    const divExpired = document.getElementById("trial-expired");',
      '    const daysOkEl = document.getElementById("trial-days-left-ok");',
      '    const daysExpEl = document.getElementById("trial-days-left-exp");',
      '    const dailyUsed = document.getElementById("trial-daily-used");',
      '    const dailyBar = document.getElementById("trial-daily-bar");',
      '    const badge = document.getElementById("trial-model-badge");',
      "",
      "    // No trial token at all (user has own keys) — hide everything",
      "    if (!t.hasToken && !t.active) {",
      '      if (banner) banner.style.display = "none";',
      '      if (badge) badge.style.display = "none";',
      "      return;",
      "    }",
      "",
      "    // ── Update daily meter (for active trial) ──────────────────────────",
      '    if (typeof t.dailyCount === "number") {',
      "      if (dailyUsed) dailyUsed.textContent = t.dailyCount;",
      '      if (dailyBar) dailyBar.style.width = Math.min(100, (t.dailyCount / (t.dailyLimit || 100)) * 100) + "%";',
      "      // Turn bar orange/red as it fills up",
      "      if (dailyBar) {",
      "        const pct = t.dailyCount / (t.dailyLimit || 100);",
      '        dailyBar.style.background = pct >= 1 ? "#ef4444" : pct >= 0.8 ? "#f97316" : "#16a34a";',
      "      }",
      "    }",
      "",
      "    // ── Show correct banner state ──────────────────────────────────────",
      "    if (banner) {",
      '      banner.style.display = "block";',
      "      [divActive, divLimit, divExpiring, divExpired].forEach((el) => {",
      '        if (el) el.style.display = "none";',
      "      });",
      "",
      "      if (!t.active) {",
      "        // Expired",
      '        if (divExpired) divExpired.style.display = "block";',
      "      } else if (t.dailyLimitHit) {",
      "        // Daily cap reached — most important nudge",
      '        if (divLimit) divLimit.style.display = "block";',
      "      } else if (t.daysLeft <= 7) {",
      "        // Trial almost up",
      "        if (divExpiring) {",
      '          divExpiring.style.display = "block";',
      "          if (daysExpEl) daysExpEl.textContent = t.daysLeft;",
      "        }",
      "      } else {",
      "        // Normal active trial",
      "        if (divActive) {",
      '          divActive.style.display = "block";',
      "          if (daysOkEl) daysOkEl.textContent = t.daysLeft;",
      "        }",
      "      }",
      "    }",
      "",
      "    // ── Chatroom header badge ──────────────────────────────────────────",
      "    if (badge) {",
      "      if (!t.active) {",
      '        badge.style.display = "inline-block";',
      '        badge.textContent = "⏰ Trial ended";',
      '        badge.style.background = "#fee2e2";',
      '        badge.style.color = "#b91c1c";',
      "      } else if (t.dailyLimitHit) {",
      '        badge.style.display = "inline-block";',
      '        badge.textContent = "⚡ Limit reached";',
      '        badge.style.background = "#ffedd5";',
      '        badge.style.color = "#c2410c";',
      "      } else if (t.daysLeft <= 7) {",
      '        badge.style.display = "inline-block";',
      "        badge.textContent = `⏳ ${t.daysLeft}d left`;",
      '        badge.style.background = "#fef9c3";',
      '        badge.style.color = "#a16207";',
      "      } else {",
      '        badge.style.display = "inline-block";',
      '        badge.textContent = `🎁 FREE · ${t.dailyLeft ?? "100"} msgs left`;',
      '        badge.style.background = "#dcfce7";',
      '        badge.style.color = "#15803d";',
      "      }",
      "    }",
      "  } catch (e) {",
      "    /* non-critical */",
      "  }",
      "}",
    ].join("\n");
    // A5 NEW: thin orchestrator + 5 single owners (_trialEls/_hideTrialUi/_renderTrialMeter/_renderTrialBanner/_renderTrialBadge) + bounded warn-once
    const A5_NEW = [
      "// ── Trial Status ───────────────────────────────────────────────────────",
      "// [2026-11-18 debt beat, queue row 5.0] loadTrialStatus CC54 -> thin orchestrator:",
      "// 5 mechanisms -> 5 single owners (handles / teardown / meter / banner / badge);",
      "// two hand-cloned precedence ladders -> declarative state tables. Behaviour byte-equivalent.",
      "const _TRIAL_EL_IDS = {",
      '  banner: "trial-banner",',
      '  active: "trial-active",',
      '  limit: "trial-limit",',
      '  expiring: "trial-expiring",',
      '  expired: "trial-expired",',
      '  daysOk: "trial-days-left-ok",',
      '  daysExp: "trial-days-left-exp",',
      '  dailyUsed: "trial-daily-used",',
      '  dailyBar: "trial-daily-bar",',
      '  badge: "trial-model-badge",',
      "};",
      "let _trialWarned = false;",
      "",
      "// single owner: trial DOM handles (all null-safe downstream)",
      "const _trialEls = () => {",
      "  const out = {};",
      "  for (const [k, id] of Object.entries(_TRIAL_EL_IDS)) out[k] = document.getElementById(id);",
      "  return out;",
      "};",
      "",
      "// single owner: no-token teardown (user has own keys) — hide banner + badge",
      "const _hideTrialUi = (els) => {",
      '  if (els.banner) els.banner.style.display = "none";',
      '  if (els.badge) els.badge.style.display = "none";',
      "};",
      "",
      "// single owner: daily meter fill + traffic-light colour",
      "const _renderTrialMeter = (t, els) => {",
      '  if (typeof t.dailyCount !== "number") return;',
      "  if (els.dailyUsed) els.dailyUsed.textContent = t.dailyCount;",
      "  if (els.dailyBar) {",
      "    const pct = t.dailyCount / (t.dailyLimit || 100);",
      '    els.dailyBar.style.width = Math.min(100, pct * 100) + "%";',
      '    els.dailyBar.style.background = pct >= 1 ? "#ef4444" : pct >= 0.8 ? "#f97316" : "#16a34a";',
      "  }",
      "};",
      "",
      "// single owner: banner state ladder (expired > limit-hit > expiring > active)",
      "const _TRIAL_BANNER_STATES = [",
      '  { when: (t) => !t.active, show: "expired", days: "daysExp" },',
      '  { when: (t) => t.dailyLimitHit, show: "limit" },',
      '  { when: (t) => t.daysLeft <= 7, show: "expiring", days: "daysExp" },',
      '  { show: "active", days: "daysOk" },',
      "];",
      "const _renderTrialBanner = (t, els) => {",
      "  if (!els.banner) return;",
      '  els.banner.style.display = "block";',
      "  for (const el of [els.active, els.limit, els.expiring, els.expired]) {",
      '    if (el) el.style.display = "none";',
      "  }",
      "  const st = _TRIAL_BANNER_STATES.find((s) => !s.when || s.when(t));",
      '  if (els[st.show]) els[st.show].style.display = "block";',
      "  if (st.days && els[st.days]) els[st.days].textContent = t.daysLeft;",
      "};",
      "",
      "// single owner: header badge ladder (same precedence as banner)",
      "const _TRIAL_BADGE_STATES = [",
      '  { when: (t) => !t.active, label: "⏰ Trial ended", bg: "#fee2e2", fg: "#b91c1c" },',
      '  { when: (t) => t.dailyLimitHit, label: "⚡ Limit reached", bg: "#ffedd5", fg: "#c2410c" },',
      '  { when: (t) => t.daysLeft <= 7, label: (t) => `⏳ ${t.daysLeft}d left`, bg: "#fef9c3", fg: "#a16207" },',
      '  { label: (t) => `🎁 FREE · ${t.dailyLeft ?? "100"} msgs left`, bg: "#dcfce7", fg: "#15803d" },',
      "];",
      "const _renderTrialBadge = (t, els) => {",
      "  if (!els.badge) return;",
      "  const st = _TRIAL_BADGE_STATES.find((s) => !s.when || s.when(t));",
      '  els.badge.style.display = "inline-block";',
      '  els.badge.textContent = typeof st.label === "function" ? st.label(t) : st.label;',
      "  els.badge.style.background = st.bg;",
      "  els.badge.style.color = st.fg;",
      "};",
      "",
      "async function loadTrialStatus() {",
      "  try {",
      "    const t = await window.YOY.trial?.status?.();",
      "    if (!t) return;",
      "    const els = _trialEls();",
      "    // No trial token at all (user has own keys) — hide everything",
      "    if (!t.hasToken && !t.active) return _hideTrialUi(els);",
      "    _renderTrialMeter(t, els);",
      "    _renderTrialBanner(t, els);",
      "    _renderTrialBadge(t, els);",
      "  } catch (e) {",
      "    // non-critical UI, but never fully silent — one bounded trail (#2911 convention)",
      "    if (!_trialWarned) {",
      "      _trialWarned = true;",
      '      console.warn("[renderer:api-keys] trial status unavailable:", e?.message ? e.message : String(e).slice(0, 80));',
      "    }",
      "  }",
      "}",
    ].join("\n");
    expect(expected.includes(A5_OLD)).toBe(true); // amendment target present in derivation
    expected = expected.replace(A5_OLD, A5_NEW);

    expect(expected.includes(A6_OLD)).toBe(true); // A6 target present in derivation
    expect(expected.split(A6_OLD).length - 1).toBe(1); // A6 applies exactly once
    expected = expected.replace(A6_OLD, A6_NEW);

    expect(expected.includes(A7_OLD)).toBe(true); // A7 target present in derivation
    expect(expected.split(A7_OLD).length - 1).toBe(1); // A7 applies exactly once
    expected = expected.replace(A7_OLD, A7_NEW);

    expect(expected.includes(A9_OLD)).toBe(true); // A9 target present in derivation (host w67 guard)
    expect(expected.split(A9_OLD).length - 1).toBe(1); // A9 applies exactly once
    expected = expected.replace(A9_OLD, A9_NEW);

    expect(expected.includes(A14_OLD)).toBe(true); // A14 target present in derivation (#4740 copy)
    expect(expected.split(A14_OLD).length - 1).toBe(1); // A14 applies exactly once
    expected = expected.replace(A14_OLD, A14_NEW);
    expect(expected.includes(A15_OLD)).toBe(true); // A15 target present in derivation (best-value dispatch)
    expect(expected.split(A15_OLD).length - 1).toBe(1); // A15 applies exactly once
    expected = expected.replace(A15_OLD, A15_NEW);
    // (A8 is a PART amendment — its byte-exactness is asserted by G2 via baseVerbatimZone, not by this host derivation)

    expect(host).toBe(expected); // EXACT equality — any unpinned drift = red
  });
});

describe("G7 family untouched", () => {
  it("api-keys-models.js identical to base", () => {
    // 2026-11-08 (C765): registry v5.9.9 (f4962ac1b) updated DeepSeek display
    // names/pricing inside the DEFAULT_MODELS data zone. Data-only change —
    // structure re-verified by r30 G2/G8 (green). Re-pinned to last-touch
    // commit, same precedent as AKH_BASE below.
    // 2026-11-11 (r208-G7 re-pin): 3b75aff1b (branding: Meta Llama in groq
    // provider hint) — one-line legit data-only change, structure re-verified
    // by r30 G2/G8 (green). Re-pinned to last-touch commit, C765 precedent.
    // 2026-11-15 (r208-G7 re-pin): e6e021197 (#2992) auto-fetch empty catch ->
    // bounded tagged warn, one-line instrumentation-only change, structure
    // re-verified by r30 G2/G8 (green). Re-pinned to last-touch commit, C765/C889
    // precedent.
    // 2026-12-05 (r208-G7 re-pin): #4910 registry v5.9.x (glm-5.4 routing + old-gen OpenAI cleanup) changed
    // DEFAULT_MODELS data only; structure re-verified by r30 G2/G8 (green). Re-pinned to last-touch commit,
    // C765/C889 precedent — and the PR that edits a pinned data file should update its pin in the same commit.
    // 2026-12-13 (r208-G7 re-pin): 804b2adcf (#5129) added five OpenAI model rows (GPT-6 Luna / 6.1 Terra /
    // 6 Cyber / 6 Astra / 6.1 Sol) -> DEFAULT_MODELS data only; structure re-verified by r30 G2/G8 (green, re-pinned
    // to the same commit in f23aefd8c). Re-pinned to the last-touch commit, C765/C889 precedent — the PR that edits
    // a pinned data file should update its pin in the same commit; #5129 did not, so main went red on 230f575ff.
    const AKM_BASE = "804b2adcf"; // #5129 OpenAI model rows (data-only)
    const a = fs.readFileSync(path.join(WT, "src/renderer/js/api-keys-models.js"), "utf8");
    const b = execSync(`git show ${AKM_BASE}:src/renderer/js/api-keys-models.js`, {
      cwd: WT,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    expect(sha(a)).toBe(sha(b));
  });
  it("api-keys-health.js pinned by content sha (lineage: git log)", () => {
    // Re-pin chain (B4 Connected wording → W1109-A7 timer rebind → #2564/#2911
    // single-owner badge) is git history. 2026-11-14 scar-prose retirement:
    // byte-verbatim extraction header, date-stamped lineage, catch rebuild
    // prose → deleted (same documented re-pin precedent). Semantics stay
    // positively guarded by u6 + quota-display + w1109-a7 tests.
    // 2026-11-18 r118 debt: updateApiHealthUI CC60 -> helpers (single owners),
    // two dup mechanisms collapsed (summary html, check-all label) — re-pin.
    const a = fs.readFileSync(path.join(WT, "src/renderer/js/api-keys-health.js"), "utf8");
    expect(sha(a).slice(0, 16)).toBe("d8bbda1b9807de65");
  });
});
