// api-keys-mgmt.js - key CRUD + smart-route UI family (AME u272 seam-1; lifted byte-verbatim from api-keys.js L388-701)
function toggleManualModelInput() {} // removed — custom model entry is in Custom Endpoint form

// ── Smart Route UI helpers ─────────────────────────────────────────────
function toggleSmartRoute(el) {
  const primary = document.getElementById("smart-route-toggle");
  const mirror = document.getElementById("smart-route-toggle-mirror");
  const src = el || primary;
  const on = src?.checked ?? primary?.checked ?? false;
  if (primary) primary.checked = on;
  if (mirror) mirror.checked = on;
  const profiles = document.getElementById("smart-route-profiles");
  const modelGroup = document.querySelector("#add-key-card .form-group:has(#new-key-model)");
  if (profiles) profiles.style.display = on ? "block" : "none";
  // Hide manual model selector when Smart Route is on — routing handles it
  if (modelGroup) modelGroup.style.opacity = on ? "0.4" : "1";
  updateSmartRouteSelection();
}

function updateSmartRouteSelection() {
  const selected = document.querySelector('input[name="route-profile"]:checked')?.value || "balanced";
  ["performance", "balanced", "value"].forEach((v) => {
    const lbl = document.getElementById("sr-label-" + v);
    if (!lbl) return;
    if (v === selected) {
      lbl.style.border = "2px solid #3B82F6";
      lbl.style.background = "#EFF6FF";
    } else {
      lbl.style.border = "1px solid #D1D5DB";
      lbl.style.background = "#fff";
    }
  });
}

function resetSmartRouteForm() {
  const toggle = document.getElementById("smart-route-toggle");
  if (toggle) toggle.checked = false;
  const toggleM = document.getElementById("smart-route-toggle-mirror");
  if (toggleM) toggleM.checked = false;
  const profiles = document.getElementById("smart-route-profiles");
  if (profiles) profiles.style.display = "none";
  const balanced = document.querySelector('input[name="route-profile"][value="balanced"]');
  if (balanced) {
    balanced.checked = true;
    updateSmartRouteSelection();
  }
  const modelGroup = document.querySelector("#add-key-card .form-group:has(#new-key-model)");
  if (modelGroup) modelGroup.style.opacity = "1";
}

// ── Auto-detect model capabilities from custom endpoint ──────────────────
// Single owners for the probe family (was inlined 2-4x inside the handler):
// token formatting, result-panel rendering, button busy-state, capability
// labels, and the Oracle fallback. probeCustomEndpoint is now pure
// orchestration: validate -> invoke -> render.
const PROBE_BTN_IDLE = "Auto-detect";
const PROBE_BTN_BUSY = "⏳ Detecting…";

function _fmtTokens(n, withUnit = true) {
  if (!n) return "?";
  return (n / 1000).toFixed(0) + "K" + (withUnit ? " tokens" : "");
}

function _probeShow(resultEl, html, opts = {}) {
  if (!resultEl) return;
  resultEl.innerHTML = html;
  if (opts.warning) {
    resultEl.style.background = "var(--warning-light)";
    resultEl.style.borderColor = "var(--warning-border)";
    resultEl.style.color = "#92400e";
  }
  resultEl.style.display = "block";
}

function _probeSetBusy(btn, busy) {
  if (!btn) return;
  btn.textContent = busy ? PROBE_BTN_BUSY : PROBE_BTN_IDLE;
  btn.disabled = busy;
}

function _capLabels(result) {
  const vision = result.visionSupport ? "✅ Vision" : "❌ No vision";
  const tools =
    result.toolCalling === true ? "✅ Tools" : result.toolCalling === false ? "❌ No tools" : "? Tools";
  const reason = result.reasoning ? " · ✅ Reasoning" : "";
  const src = result.source ? ` <span style="opacity:0.6;">(source: ${__esc(result.source)})</span>` : "";
  return { vision, tools, reason, src };
}

function _probeDetectedHtml(result) {
  const { vision, tools, reason, src } = _capLabels(result);
  const ctx = _fmtTokens(result.contextWindow);
  const out = _fmtTokens(result.outputLimit);
  const html = `✅ Detected: Context <b>${ctx}</b> · Output <b>${out}</b> · ${vision} · ${tools}${reason}${src}`;
  return { ctx, html };
}

async function _tryOracleMatch(modelId, resultEl) {
  if (!modelId) return false;
  // w67: an IPC rejection here used to propagate out of the endpoint probe, so a dead oracle took the whole
  // "detect limits" action with it. Oracle is the last resort of the detection ladder, not a hard dependency.
  let oracle;
  try {
    oracle = await window.YOY.invoke("lookup-model-oracle", { modelId });
  } catch (e) {
    console.warn("[api-keys] oracle lookup failed:", e && e.message ? e.message : e);
    return false;
  }
  if (!oracle.success) return false;
  const ctx = _fmtTokens(oracle.contextWindow);
  const out = _fmtTokens(oracle.outputLimit, false);
  const srcNote = '<span style="opacity:0.6;">(source: OpenRouter oracle)</span>';
  _probeShow(resultEl, `🔍 Oracle match: Context <b>${ctx}</b> · Output <b>${out}</b> ${srcNote}`);
  return true;
}

async function probeCustomEndpoint() {
  const btn = document.getElementById("probe-endpoint-btn");
  const resultEl = document.getElementById("probe-result");
  const endpoint = document.getElementById("custom-endpoint")?.value?.trim();
  const apiKey = document.getElementById("new-api-key")?.value?.trim();
  const modelId = document.getElementById("custom-model-name")?.value?.trim();
  const authHeader = document.getElementById("custom-header")?.value?.trim() || "Authorization";
  const authPrefix = document.getElementById("custom-prefix")?.value?.trim() || "Bearer ";

  if (!endpoint) {
    showToast("Enter endpoint URL first", "warning");
    return;
  }

  _probeSetBusy(btn, true);
  if (resultEl) resultEl.style.display = "none";

  try {
    const result = await window.YOY.invoke("probe-custom-endpoint", {
      endpoint,
      apiKey,
      modelId,
      authHeader,
      authPrefix,
    });

    if (result.success) {
      const { ctx, html } = _probeDetectedHtml(result);
      _probeShow(resultEl, html);
      showToast(`Auto-detected: ${ctx} context window`, "success");
      return;
    }

    // Oracle lookup by model name as fallback
    if (await _tryOracleMatch(modelId, resultEl)) return;

    const warnMsg =
      "⚠️ Could not detect automatically. Set context window manually in your model registry, or check the model docs.";
    _probeShow(resultEl, warnMsg, { warning: true });
  } catch (e) {
    showToast("Probe error: " + e.message, "error");
  } finally {
    _probeSetBusy(btn, false);
  }
}

// ── 2026-12-12 (Boss: "edit a key, save, it saves again — the same key is added once more at the bottom") ──
// Three ways one save could turn into a second copy of the same key, closed here:
//   1. two saves in flight at once (a second click while the first is still validating) -> the second is ignored
//   2. "edit" was re-read AFTER the validation await, by which time another save had reset it to -1 -> captured first
//   3. saving a key that is already in the list (same provider + key) appended a copy -> now updates that entry
let _addApiKeyInFlight = false;

async function addApiKey() {
  if (_addApiKeyInFlight) return;
  _addApiKeyInFlight = true;
  const _editIndex = editingApiKeyIndex; // what "edit" means is decided BEFORE the first await
  try {
    const key = document.getElementById("new-api-key").value.trim();
    const provider = document.getElementById("new-key-provider")?.value?.trim() || "";
    const model = document.getElementById("new-key-model")?.value || "";

    // C2 fix: explicit provider validation — no silent fallback to 'minimax'
    if (!provider) {
      showToast("Please select a provider first", "error");
      return;
    }
    // Local AI providers don't need an API key (Ollama, LM Studio, Jan, llama.cpp)
    const _localProviders = new Set(["ollama", "lmstudio", "jan", "llamacpp"]);
    if (!key && !_localProviders.has(provider)) {
      showToast("Please enter an API key", "error");
      return;
    }

    // A2 settings:api#140 — the Settings save path never consulted the
    // validator that already existed (api-key-validator.js paints blur-time
    // feedback but never gates a save), so any string ("corr=sk-invalid")
    // persisted as a key. Gate the save on the SAME validate-api-key bridge
    // the onboarding wizard uses. Only a definitive {valid:false} refuses to
    // persist; an unreachable probe (offline / bridge missing) warns and lets
    // the save through — a broken probe must not lock a valid key out of the
    // app. That is deliberate degradation, not a silent pass.
    if (key && !_localProviders.has(provider)) {
      let _verdict = null;
      if (typeof window.YOY?.validateApiKey === "function") {
        try {
          _verdict = await window.YOY.validateApiKey({ key, provider });
        } catch (e) {
          console.warn("[api-keys] key validation probe unavailable:", e?.message || e);
        }
      }
      // A2 settings:api#140 — "rejected" and "unreachable" are different answers.
      // The IPC verdict carries `kind`; only a real verdict may refuse a save.
      // An unreachable probe (kind "unknown") warns and lets the key through:
      // a network blip must not lock a valid key out of the app (Charles, 22:02).
      if (_verdict && _verdict.valid === false && _verdict.kind !== "unknown") {
        showToast("❌ " + (_verdict.error || "API key validation failed - please check your key"), "error");
        return; // refuse: nothing pushed to apiKeys, nothing saved
      }
      if (!_verdict || _verdict.kind === "unknown") {
        showToast("⚠️ Could not verify this key right now — saved anyway", "warning");
      }
    }

    // Capture Smart Route settings
    const smartRouteOn = document.getElementById("smart-route-toggle")?.checked || false;
    const routeProfile = document.querySelector('input[name="route-profile"]:checked')?.value || "balanced";
    // For local AI providers: use placeholder key + capture baseURL
    const _localProvs = new Set(["ollama", "lmstudio", "jan", "llamacpp"]);
    const localBaseURL = _localProvs.has(provider)
      ? document.getElementById("local-provider-url")?.value?.trim() || ""
      : null;
    const effectiveKey = key || (localBaseURL ? provider : ""); // use provider name as placeholder key

    const payload = {
      key: effectiveKey,
      provider,
      model: smartRouteOn ? null : model, // null = auto-routed
      smartRoute: smartRouteOn,
      routeProfile: smartRouteOn ? routeProfile : null,
      label: smartRouteOn
        ? `${provider.charAt(0).toUpperCase() + provider.slice(1)} — ${routeProfile.charAt(0).toUpperCase() + routeProfile.slice(1)} ⚡`
        : null,
      ...(localBaseURL ? { baseURL: localBaseURL } : {}),
    };

    // Custom endpoint: save the endpoint/auth settings alongside the key
    if (provider === "custom") {
      const endpoint = document.getElementById("custom-endpoint")?.value?.trim() || "";
      const authHeader = document.getElementById("custom-header")?.value?.trim() || "Authorization";
      const authPrefix = document.getElementById("custom-prefix")?.value?.trim() || "Bearer ";
      const modelName = document.getElementById("custom-model-name")?.value?.trim() || model;
      if (!endpoint) {
        showToast("Custom endpoint URL is required", "error");
        return;
      }
      if (!modelName) {
        showToast("Model name is required for custom endpoint", "error");
        return;
      }
      payload.endpoint = endpoint;
      payload.authHeader = authHeader;
      payload.authPrefix = authPrefix;
      payload.model = modelName;
    }

    let _updatedExisting = false;
    let _prevEntry = null;
    if (_editIndex >= 0 && apiKeys[_editIndex]) {
      _prevEntry = apiKeys[_editIndex];
      apiKeys[_editIndex] = payload;
    } else {
      // Already saved = same provider + same key (the model is a setting of that entry, so re-saving with another
      // model selected updates it). A repeated secret is never a fallback — routing would just try the same key twice.
      const _existing = apiKeys.findIndex((k) => k && k.provider === payload.provider && k.key === payload.key);
      if (_existing >= 0) {
        _updatedExisting = true; // already saved: update that entry, add no copy
        _prevEntry = apiKeys[_existing];
        // An empty form field means "not chosen", not "clear it": keep the entry's model / label / name.
        if (!payload.smartRoute && !payload.model && _prevEntry.model) payload.model = _prevEntry.model;
        if (!payload.label && _prevEntry.label) payload.label = _prevEntry.label;
        if (!payload.name && _prevEntry.name) payload.name = _prevEntry.name;
        apiKeys[_existing] = payload;
      } else {
        _prevEntry = null;
        apiKeys.push(payload);
      }
    }

    const wasEditing = _editIndex >= 0;
    // MS-STORE-CERT FIX (2026-10-13): surface a REAL save failure instead
    // of always showing "API key added!" when nothing persisted.
    const _saveRes = await window.YOY.saveApiKeys(apiKeys);
    if (_saveRes && _saveRes.success === false) {
      // put the list back: a change the main process never accepted must not stay on screen (same contract as W63)
      if (_prevEntry) apiKeys[apiKeys.indexOf(payload)] = _prevEntry;
      else apiKeys.splice(apiKeys.lastIndexOf(payload), 1);
      renderApiKeys();
      showToast("Could not save API key: " + (_saveRes.error || "unknown error"), "error");
      return;
    }
    document.getElementById("new-api-key").value = "";
    document.getElementById("new-key-provider").value = "";
    // A2 settings:api — UI refresh must never turn a successful save into a
    // false "Error adding API key": api-keys-models.js owns updateModelDropdown
    // and loads after this script. Guard it the same way every other call
    // site in the codebase does (api-keys.js:477, email-lang-lists.js:271).
    if (typeof updateModelDropdown === "function") updateModelDropdown();
    resetSmartRouteForm();
    editingApiKeyIndex = -1;
    renderApiKeys();
    updateApiStatus();
    updateRoutingDropdowns();

    showToast(
      wasEditing
        ? "API key updated!"
        : _updatedExisting
          ? "This key was already saved — updated it in place (no second copy added)"
          : "API key added!",
      "success",
    );
  } catch (e) {
    console.error("addApiKey error:", e);
    showToast("Error adding API key: " + e.message, "error");
  } finally {
    _addApiKeyInFlight = false;
  }
}

function editApiKey(index) {
  const item = apiKeys[index];
  if (!item) return;
  editingApiKeyIndex = index;
  document.getElementById("new-api-key").value = item.key || "";
  document.getElementById("new-key-provider").value = item.provider || "";
  if (typeof updateModelDropdown === "function") updateModelDropdown(item.model || "");

  // Restore custom endpoint fields if this is a custom provider
  if (item.provider === "custom") {
    const ep = document.getElementById("custom-endpoint");
    const hdr = document.getElementById("custom-header");
    const pfx = document.getElementById("custom-prefix");
    const mn = document.getElementById("custom-model-name");
    if (ep) ep.value = item.endpoint || "";
    if (hdr) hdr.value = item.authHeader || "Authorization";
    if (pfx) pfx.value = item.authPrefix || "Bearer ";
    if (mn) mn.value = item.model || "";
  }
  // Restore local AI provider URL (Ollama, LM Studio, Jan, llama.cpp)
  const _localP = new Set(["ollama", "lmstudio", "jan", "llamacpp"]);
  if (_localP.has(item.provider)) {
    const urlEl = document.getElementById("local-provider-url");
    if (urlEl) urlEl.value = item.baseURL || LOCAL_AI_DEFAULTS[item.provider]?.url || "";
  }

  // If the saved model is not in the dropdown, show the manual input
  setTimeout(() => {
    const sel = document.getElementById("new-key-model");
    const savedModel = item.model || "";
    const inDropdown = sel && Array.from(sel.options).some((o) => o.value === savedModel);
    if (savedModel && inDropdown) sel.value = savedModel;
  }, 100);

  // Restore Smart Route settings
  const toggle = document.getElementById("smart-route-toggle");
  if (toggle) {
    toggle.checked = item.smartRoute || false;
    toggleSmartRoute();
    if (item.smartRoute && item.routeProfile) {
      const radio = document.querySelector(`input[name="route-profile"][value="${item.routeProfile}"]`);
      if (radio) {
        radio.checked = true;
        updateSmartRouteSelection();
      }
    }
  }

  showToast("Loaded API key for editing", "success");
}

async function rebuildPriorityList() {
  // Rebuild priorityList so SmartRouter + Current AI label use fresh indices.
  // apiKeys[0] = 1st preference, apiKeys[1] = 2nd fallback, etc.
  // [2026-12-07 Grace] Canonical form from the single owner. The old inline wrote GLOBAL indices; read
  // as provider ordinals (whenever a provider's keys do not start at index 0) that named one key twice
  // and pushed another out of the ranked order — one fallback silently missing.
  const _PL = globalThis.YoyPriorityList;
  const newPriorityList =
    _PL && typeof _PL.buildPriorityList === "function"
      ? _PL.buildPriorityList(apiKeys)
      : apiKeys.map((k, i) => (k?.key ? (k.provider || "unknown") + ":" + i : null)).filter(Boolean); // resolver not loaded yet: legacy form, healed on read
  if (window.YOY?.saveRouting) {
    await window.YOY.saveRouting({
      task1: "auto",
      priorityList: newPriorityList,
      autoFailover: true,
      returnToPreferred: true,
    }).catch((err) => {
      console.error("rebuildPriorityList saveRouting error:", err);
    });
  }
  return newPriorityList;
}

// W63: save with rollback. A rejected saveApiKeys used to be swallowed by the
// renderer, so the list showed a change the main process never persisted.
async function _saveKeys() {
  try { await window.YOY.saveApiKeys(apiKeys); return true; }
  catch (e) {
    console.error("saveApiKeys failed:", e);
    showToast("\u274c Could not save API keys: " + (e?.message || e), "error");
    return false;
  }
}

async function deleteApiKey(index) {
  // [FIX 2026-11-19 Alex, PR #1b/C2] The ollama bridge entry is OWNED by the
  // Advanced tab's Local AI settings (advSaveLocalSettings re-creates it on
  // every save). Deleting it here while that toggle stays ON silently removed
  // local AI with no reconciliation — two owners of one entry, zero sync.
  // Block with an explanation pointing at the owning surface.
  const _victim = apiKeys[index];
  if (_victim && _victim.provider === "ollama") {
    if (typeof showToast === "function") {
      showToast("This entry is managed by Local AI (Settings \u2192 Advanced). Disable Local AI there to remove it.", "error");
    }
    return renderApiKeys();
  }
  const _removed = apiKeys.splice(index, 1)[0];
  if (!(await _saveKeys())) { apiKeys.splice(index, 0, _removed); return renderApiKeys(); }
  await rebuildPriorityList();
  renderApiKeys();
  updateApiStatus();
  updateRoutingDropdowns();
}

async function moveApiKey(index, direction) {
  const swapWith = direction === "up" ? index - 1 : index + 1;
  if (swapWith < 0 || swapWith >= apiKeys.length) return;
  const temp = apiKeys[index];
  apiKeys[index] = apiKeys[swapWith];
  apiKeys[swapWith] = temp;
  if (!(await _saveKeys())) { apiKeys[index] = apiKeys[swapWith]; apiKeys[swapWith] = temp; return renderApiKeys(); }

  await rebuildPriorityList();

  renderApiKeys();
  updateApiStatus();
  updateRoutingDropdowns();
  const topName = (apiKeys[0] && (apiKeys[0].name || apiKeys[0].provider)) || "top key";
  showToast("\u2705 Preference updated \u2014 now using " + topName + " as #1", "success");
}
