// Channel & Device Functions — extracted from index.html Phase 5f
// Functions: showChannelForm, cancelConnectionSetup, showConnectionSetup, getCurrentChannelName,
// confirmAndSaveChannel, saveNewChannel, _yoyEnumDevices, _yoyGetMicConstraints,
// _yoyTestMic, check, _yoySaveMicSettings, _yoyLoadMicSettings

// Single owner for the channel-form ids and their hide loop. Previously this
// array and its forEach were hand-copied into both showChannelForm() and
// cancelConnectionSetup(), so adding a channel form meant editing two lists.
const CHANNEL_FORM_IDS = [
  "telegram-form",
  "discord-form",
  "whatsapp-form",
  "slack-form",
  "matrix-form",
  "dingtalk-form",
  "line-form",
  "messenger-form",
  "lark-form",
  "wecom-form",
  "zalo-form",
  "qq-form",
];

function hideAllChannelForms() {
  CHANNEL_FORM_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
}

function showChannelForm() {
  try {
    console.log("showChannelForm called");
    const type = document.getElementById("new-channel-type").value;
    console.log("Selected type:", type);

    hideAllChannelForms();

    // Show selected form
    const formEl = document.getElementById(type + "-form");
    if (formEl) {
      console.log("Showing " + type + " form");
      formEl.style.display = "block";
    }
  } catch (e) {
    console.error("showChannelForm error:", e);
    showToast("Error showing channel form: " + e.message, "error");
  }
}

function cancelConnectionSetup() {
  // Reset channel dropdown and hide all forms
  document.getElementById("new-channel-type").value = "";
  hideAllChannelForms();
  try {
    document.getElementById("test-connection").style.display = "none";
  } catch (e) {
    console.warn("[renderer:channel-device:67]", e);
  }
}

function showConnectionSetup() {
  // Just reset and scroll to the setup dropdown (setup is always visible now)
  cancelConnectionSetup();
  document.getElementById("setup-intro").scrollIntoView({ behavior: "smooth" });
}

// Helper: get current connected channel name
function getCurrentChannelName() {
  if (_currentConnectedChannel) {
    return _currentConnectedChannel.charAt(0).toUpperCase() + _currentConnectedChannel.slice(1);
  }
  const el = document.getElementById("connected-app-name");
  return el ? el.textContent.trim() : null;
}

// Smart channel switch: test first, confirm before replacing
async function confirmAndSaveChannel(newType, newConfig, newName) {
  const currentChannel = getCurrentChannelName();

  if (currentChannel && currentChannel !== "None" && currentChannel.toLowerCase() !== newType.toLowerCase()) {
    // Existing connection - ask user to confirm replacement
    const confirmed = await _yoyConfirm({
      icon: "🔄",
      title: `Switch to ${newName || newType}?`,
      body: `You're connected to ${currentChannel}. Switching will disconnect it.`,
      okText: `Switch to ${newName || newType}`,
      okColor: "#4CAF50",
    });
    if (!confirmed) {
      showToast("Kept existing " + currentChannel + " connection", "info");
      return false;
    }
  }

  // Delete all other channels
  const allChannels = [
    "telegram",
    "discord",
    "whatsapp",
    "slack",
    "matrix",
    "dingtalk",
    "line",
    "messenger",
    "lark",
    "wecom",
    "zalo",
    "qq",
    "twilio",
    "weixin",
  ];
  for (const ch of allChannels) {
    if (ch !== newType) {
      try {
        await window.YOY.deleteChannel(ch);
      } catch (e) {
        console.warn("[renderer:channel-device:137]", e);
      }
    }
  }

  // Save new channel
  try {
    // save-channel answers {success:false, error} instead of throwing (ipc/channel-handlers _fail), so a bare
    // await reported "✅ connected!" for a write that never reached the disk. assertIpcOk turns that answer into
    // the throw this catch already looks like it handles. (fake-success sweep 2026-11-25)
    assertIpcOk(await window.YOY.saveChannel(newType, newConfig), "connect " + newType);
  } catch (e) {
    // Reached only after every other channel was disconnected just above, so a
    // silent throw here would lose the user's entire channel setup.
    showToast("❌ Could not save " + (newName || newType) + ": " + (e.message || e), "error");
    return false;
  }
  // save-channel restarts the live handler in-process (see ipc/channel-handlers
  // "Restart channel handler with new config"), so no app restart is needed.
  showToast("✅ " + (newName || newType) + " connected!", "success");

  // Update UI
  setTimeout(() => {
    loadChannelStatus();
    cancelConnectionSetup();
  }, 1000);

  return true;
}

async function saveNewChannel(type) {
  try {
    const config = { type, enabled: true };
    if (type === "telegram") {
      config.botToken = document.getElementById("new-chan-token")?.value?.trim();
      config.chatId = document.getElementById("new-chan-chatid")?.value?.trim();
      if (!config.botToken) {
        showToast("⚠️ Bot Token is required.", "error");
        return;
      }
      if (!config.chatId) {
        showToast("⚠️ Chat ID is required.", "error");
        return;
      }
    } else if (type === "discord") {
      config.botToken = document.getElementById("new-chan-token")?.value?.trim();
      if (!config.botToken) {
        showToast("⚠️ Bot Token is required.", "error");
        return;
      }
    } else if (type === "whatsapp") {
      config.phoneNumberId = document.getElementById("new-chan-phoneid")?.value?.trim();
      config.accessToken = document.getElementById("new-chan-token")?.value?.trim();
      if (!config.phoneNumberId || !config.accessToken) {
        showToast("⚠️ Phone Number ID and Access Token are required.", "error");
        return;
      }
    }
    assertIpcOk(await window.YOY.saveChannel(type, config), "connect " + type);
    showToast("✅ " + type + " connected!", "success");
    document.getElementById("new-channel-type").value = "";
    document.getElementById("channel-form-container").innerHTML = "";
    loadChannelStatus();
  } catch (e) {
    showToast("❌ Failed to save channel: " + e.message, "error");
  }
}

// Channel icon map
const channelIcons = {
  telegram: "📱",
  discord: "💬",
  whatsapp: "📱",
  slack: "💼",
  matrix: "🔒",
  line: "💚",
  messenger: "💬",
  lark: "🪶",
  wecom: "💚",
  zalo: "💚",
  qq: "🐧",
  dingtalk: "⚡",
};

// Store current connected channel name globally for switching logic
// biome-ignore lint/style/useConst: _currentConnectedChannel is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
let _currentConnectedChannel = null;

// ═══════════════════════════════════════════════════════

// VOICE CODING - Wireless mic support
async function _yoyEnumDevices() {
  try {
    var stream = await navigator.mediaDevices.getUserMedia(
      typeof _yoyGetMicConstraints === "function" ? _yoyGetMicConstraints() : { audio: true },
    );
    stream.getTracks().forEach((t) => {
      t.stop();
    });
    var devices = await navigator.mediaDevices.enumerateDevices();
    var mics = devices.filter((d) => d.kind === "audioinput");
    var sel = document.getElementById("voice-input-device");
    if (!sel) return;
    var savedId = localStorage.getItem("_yoy_mic_device") || "";
    sel.innerHTML = '<option value="">System Default</option>';
    mics.forEach((m) => {
      var label = m.label || "Microphone " + m.deviceId.substring(0, 8);
      var opt = document.createElement("option");
      opt.value = m.deviceId;
      opt.textContent = label;
      if (m.deviceId === savedId) opt.selected = true;
      sel.appendChild(opt);
    });
  } catch (err) {
    console.error("[Voice] Device enum failed:", err);
  }
}

function _yoyGetMicConstraints() {
  var deviceId = localStorage.getItem("_yoy_mic_device") || "";
  // [Boss 2026-12-23] Quiet-mic fix: capture is never left to browser defaults.
  // autoGainControl lifts a quiet voice BEFORE it is encoded to opus; noise
  // suppression + echo cancellation stop the AGC from amplifying room tone.
  var audio = { autoGainControl: true, noiseSuppression: true, echoCancellation: true };
  if (deviceId) audio.deviceId = { exact: deviceId };
  return { audio: audio };
}

async function _yoyTestMic() {
  var btn = document.getElementById("voice-test-btn");
  var result = document.getElementById("voice-test-result");
  if (!btn || !result) return;
  btn.textContent = "Recording...";
  btn.disabled = true;
  result.textContent = "";
  try {
    var constraints = _yoyGetMicConstraints();
    var stream = await navigator.mediaDevices.getUserMedia(constraints);
    var audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    var source = audioCtx.createMediaStreamSource(stream);
    var analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    var data = new Uint8Array(analyser.frequencyBinCount);
    var maxLevel = 0;
    function check() {
      analyser.getByteFrequencyData(data);
      var avg = data.reduce((a, b) => a + b, 0) / data.length;
      if (avg > maxLevel) maxLevel = avg;
    }
    var interval = setInterval(check, 50);
    setTimeout(() => {
      clearInterval(interval);
      stream.getTracks().forEach((t) => {
        t.stop();
      });
      audioCtx.close();
      var pct = Math.round((maxLevel / 255) * 100);
      result.textContent = "Peak audio level: " + pct + "% " + (pct > 5 ? "Working" : "No audio detected");
      result.style.color = pct > 5 ? "#065f46" : "#991b1b";
      btn.textContent = "Test";
      btn.disabled = false;
    }, 2000);
  } catch (err) {
    result.textContent = "Error: " + err.message;
    result.style.color = "#991b1b";
    btn.textContent = "Test";
    btn.disabled = false;
  }
}

function _yoySaveMicSettings() {
  var sel = document.getElementById("voice-input-device");
  var toggle = document.getElementById("voice-toggle-mode");
  var ptt = document.getElementById("voice-ptt-key");
  if (sel) localStorage.setItem("_yoy_mic_device", sel.value);
  if (toggle) localStorage.setItem("_yoy_mic_toggle", toggle.checked ? "1" : "0");
  if (ptt) localStorage.setItem("_yoy_mic_ptt", ptt.value);
}

function _yoyLoadMicSettings() {
  var toggle = document.getElementById("voice-toggle-mode");
  var ptt = document.getElementById("voice-ptt-key");
  if (toggle) toggle.checked = localStorage.getItem("_yoy_mic_toggle") === "1";
  if (ptt) ptt.value = localStorage.getItem("_yoy_mic_ptt") || "";
  // Only enumerate devices when user opens voice settings (not on every startup)
  // Previous: _yoyEnumDevices() on every load → opens mic stream → indicator stays on
  var voiceCard = document.getElementById("voice-input-card");
  if (voiceCard) {
    // Lazy-load: only grab devices when user clicks the device dropdown
    var sel = document.getElementById("voice-input-device");
    if (sel) {
      sel.innerHTML = '<option value="">System Default</option>';
      sel.addEventListener(
        "focus",
        function once() {
          _yoyEnumDevices();
          sel.removeEventListener("focus", once);
        },
        { once: true },
      );
      sel.addEventListener(
        "click",
        function once() {
          _yoyEnumDevices();
          sel.removeEventListener("click", once);
        },
        { once: true },
      );
    }
  }
}

// ── Auto-export to window (for cross-file scope sharing) ──
window._yoyEnumDevices = _yoyEnumDevices;
window._yoyGetMicConstraints = _yoyGetMicConstraints;
window._yoyLoadMicSettings = _yoyLoadMicSettings;
window._yoySaveMicSettings = _yoySaveMicSettings;
window._yoyTestMic = _yoyTestMic;
window.cancelConnectionSetup = cancelConnectionSetup;
window.confirmAndSaveChannel = confirmAndSaveChannel;
window.getCurrentChannelName = getCurrentChannelName;
if (typeof once !== "undefined") window.once = once; // AME-W7 guard
window.saveNewChannel = saveNewChannel;
window.showChannelForm = showChannelForm;
window.showConnectionSetup = showConnectionSetup;
