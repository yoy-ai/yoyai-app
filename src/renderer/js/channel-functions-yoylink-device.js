/**
 * channel-functions.js — YOY Link / device management part.
 * AME u314: byte-verbatim extraction from channel-functions.js L586-757 (172 lines).
 * Classic-script global functions (no module system): loaded BEFORE channel-functions.js
 * via <script defer> in index.html so all declarations exist by the time the host runs.
 * Zero logic change, zero reordering. Guard: r227.
 */
// [restored 2026-11-05] confirm family dropped in merge e0bee54d9 (Alex #504
// sync-conflict casualty, re-imported to Mac main via #1186) — recovered
// byte-verbatim from f6d96af41. G7 caught the phantom export; the dialog
// buttons (index.html _confirmResolve onclick) and every _yoyConfirm caller
// were dead on main without this.
let _confirmResolveCallback = null;
function _confirmResolve(result) {
  const overlay = document.getElementById("yoy-confirm-overlay");
  if (overlay) overlay.classList.remove("active");
  if (_confirmResolveCallback) {
    _confirmResolveCallback(result);
    _confirmResolveCallback = null;
  }
}
function _yoyConfirm({ icon = "⚠️", title = "Are you sure?", body = "", okText = "OK", okColor = "#EF4444" }) {
  return new Promise((resolve) => {
    _confirmResolveCallback = resolve;
    const overlay = document.getElementById("yoy-confirm-overlay");
    document.getElementById("yoy-confirm-icon").textContent = icon;
    document.getElementById("yoy-confirm-title").textContent = title;
    document.getElementById("yoy-confirm-body").textContent = body;
    const okBtn = document.getElementById("yoy-confirm-ok");
    okBtn.textContent = okText;
    okBtn.style.background = okColor;
    overlay.classList.add("active");
  });
}

async function removeDevice(deviceId) {
  const ok = await _yoyConfirm({
    icon: "📱",
    title: "Remove this device?",
    body: "It will be disconnected and will need to scan a new QR code to reconnect.",
    okText: "Remove",
    okColor: "#EF4444",
  });
  if (!ok) return;
  try {
    await YOY.yoyLinkRemoveDevice(deviceId);
    await renderDeviceCards();
    showToast("Device removed", "info");
  } catch (e) {
    showToast("Could not remove device", "error");
  }
}

// ── [W310 u3] Revoke all pending invites (Security options) ────────────
// Softer than "Generate New Link": un-scanned QRs die instantly
// (sessions closed + list cleared + secret rotated), but every
// REGISTERED device keeps working. Use when an invite QR/link got
// shared further than intended; use Generate New Link if you suspect
// an unauthorised device already paired.
async function revokeAllYOYInvites() {
  const ok = await _yoyConfirm({
    icon: "🚫",
    title: "Revoke All Invites?",
    body: "Every un-scanned QR code and pending invite link stops working immediately. Registered devices stay connected.",
    okText: "Revoke Pending Invites",
    okColor: "#F59E0B",
  });
  if (!ok) return;
  try {
    const res = await YOY.yoyLinkRevokeInvites();
    if (res && res.success) {
      closeAddDevicePanel(); // hide any QR still on screen (it's dead now)
      showToast(
        "🚫 Revoked " +
          (res.revoked || 0) +
          " pending invite(s)" +
          (res.secretRotated === false ? " — ⚠️ secret rotation failed" : " — new QRs unaffected"),
        "success",
      );
    } else {
      showToast("❌ Could not revoke: " + ((res && res.error) || "unknown error"), "error");
    }
  } catch (e) {
    showToast("❌ Could not revoke invites", "error");
  }
}

// ── Add Device (one QR = one device) ───────────────────────────────────
async function showAddDevicePanel() {
  const devs = await YOY.yoyLinkGetDevices().catch(() => []);
  if (devs.length >= YOY_MAX_DEVICES) {
    showToast("Maximum 5 devices reached. Remove one first.", "info");
    return;
  }
  // Generate a single-use invite URL
  let result;
  try {
    result = await YOY.yoyLinkGenerateInvite();
  } catch (e) {
    showToast("Could not generate invite. Is YOY running?", "error");
    return;
  }
  if (result && result.error === "max_devices") {
    showToast("Maximum 5 devices reached. Remove one first.", "info");
    return;
  }
  if (!result?.url) {
    showToast("Could not generate invite link", "error");
    return;
  }
  // Show panel
  const panel = document.getElementById("yoy-add-panel");
  const addWrap = document.getElementById("yoy-add-device-wrap");
  if (panel) panel.style.display = "block";
  if (addWrap) addWrap.style.display = "none";
  // Show QR
  document.getElementById("yoy-chat-link").value = result.url;
  _renderQRInSection(result.qrDataUrl, result.url);
  // Start countdown timer
  _startInviteTimer(result.expiresAt);
}

function closeAddDevicePanel() {
  const panel = document.getElementById("yoy-add-panel");
  const addWrap = document.getElementById("yoy-add-device-wrap");
  if (panel) panel.style.display = "none";
  if (addWrap) addWrap.style.display = "block";
  _stopInviteTimer();
}

function _startInviteTimer(expiresAt) {
  _stopInviteTimer();
  const el = document.getElementById("yoy-invite-timer");
  _inviteTimerInterval = setInterval(() => {
    const remaining = Math.max(0, expiresAt - Date.now());
    const mins = Math.floor(remaining / 60000);
    const secs = Math.floor((remaining % 60000) / 1000);
    if (el) el.textContent = mins + ":" + String(secs).padStart(2, "0");
    if (remaining <= 0) {
      _stopInviteTimer();
      closeAddDevicePanel();
      showToast("Invite expired. Tap Add Device to generate a new one.", "info");
    }
  }, 1000);
}

function _stopInviteTimer() {
  if (_inviteTimerInterval) {
    clearInterval(_inviteTimerInterval);
    _inviteTimerInterval = null;
  }
}

// Auto-close QR panel when a new device registers (e2e confirmed from phone)
async function _onNewDeviceRegistered() {
  closeAddDevicePanel();
  await renderDeviceCards();
  // Get the most recently registered device for a specific toast
  try {
    const devs = await YOY.yoyLinkGetDevices().catch(() => []);
    const newest = devs?.length ? devs[devs.length - 1] : null;
    if (newest) {
      const locStr = newest.location ? " · " + newest.location : "";
      const platStr = newest.platform ? " · " + newest.platform : "";
      showToast("📱 " + (newest.deviceName || "Device") + " connected" + locStr + platStr, "success");
    } else {
      showToast("📱 New device connected!", "success");
    }
  } catch (e) {
    showToast("📱 New device connected!", "success");
  }
}

// Legacy stubs
function refreshDeviceList() {
  renderDeviceCards();
}
async function addNewChatLinkDevice() {
  showAddDevicePanel();
}
async function saveNewDevice() {}
function cancelNewDevice() {
  closeAddDevicePanel();
}
async function deleteDevice(id) {
  removeDevice(id);
}

// selectChannel — for "More Channels" grid buttons
function selectChannel(type) {
  const sel = document.getElementById("new-channel-type");
  if (sel) {
    sel.value = type;
    showChannelForm();
  }
}
