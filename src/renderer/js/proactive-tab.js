// ═══════════════════════════════════════════════════════════════
//  PROACTIVE AI TAB — Functions
// ═══════════════════════════════════════════════════════════════

// ── Scheduled Tasks Tab ──────────────────────────────
async function loadProactiveTab() {
  await loadProactiveTasks();
  await loadMorningBriefingControls();
}

// Fill chat input with example text when user clicks an example card
function fillChatInput(text) {
  const input =
    document.getElementById("chatInput") ||
    document.getElementById("message-input") ||
    document.querySelector("textarea");
  if (input) {
    input.value = text;
    input.focus();
    // Trigger input event for auto-resize
    input.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    showToast("Type this in the chatroom: " + text, "info");
  }
}

// ── D48-F001/F002 FIX: Electron blocks native prompt()/confirm() ──
// Red toast "prompt() is not supported" appeared on Proactive task create/delete.
// Self-contained modal helpers (no external dependency) replace them.
function _yoyPrompt(title, defVal) {
  return new Promise(function (resolve) {
    var ov = document.createElement("div");
    ov.style.cssText =
      "position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999;";
    ov.innerHTML =
      '<div style="background:var(--card-bg,#fff);color:var(--text,#111);border-radius:12px;padding:20px;width:min(420px,90vw);box-shadow:0 20px 60px rgba(0,0,0,.3);">' +
      '<div style="font-weight:600;font-size:14px;margin-bottom:10px;">' +
      title +
      "</div>" +
      '<input id="_yoyPromptInput" style="width:100%;padding:9px;border:1px solid var(--border,#ccc);border-radius:8px;box-sizing:border-box;font-size:13px;" />' +
      '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;">' +
      '<button id="_yoyPromptCancel" style="padding:7px 14px;border:1px solid var(--border,#ccc);border-radius:8px;background:transparent;cursor:pointer;">Cancel</button>' +
      '<button id="_yoyPromptOk" style="padding:7px 14px;border:none;border-radius:8px;background:#2563EB;color:#fff;cursor:pointer;">OK</button>' +
      "</div></div>";
    document.body.appendChild(ov);
    var inp = ov.querySelector("#_yoyPromptInput");
    inp.value = defVal || "";
    inp.focus();
    inp.select();
    function done(v) {
      ov.remove();
      resolve(v);
    }
    ov.querySelector("#_yoyPromptOk").onclick = function () {
      done(inp.value);
    };
    ov.querySelector("#_yoyPromptCancel").onclick = function () {
      done(null);
    };
    inp.onkeydown = function (e) {
      if (e.key === "Enter") done(inp.value);
      if (e.key === "Escape") done(null);
    };
  });
}
function _yoyConfirm(msg) {
  return new Promise(function (resolve) {
    var ov = document.createElement("div");
    ov.style.cssText =
      "position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:99999;";
    ov.innerHTML =
      '<div style="background:var(--card-bg,#fff);color:var(--text,#111);border-radius:12px;padding:20px;width:min(380px,90vw);box-shadow:0 20px 60px rgba(0,0,0,.3);">' +
      '<div style="font-size:14px;margin-bottom:16px;">' +
      msg +
      "</div>" +
      '<div style="display:flex;gap:8px;justify-content:flex-end;">' +
      '<button id="_yoyConfirmCancel" style="padding:7px 14px;border:1px solid var(--border,#ccc);border-radius:8px;background:transparent;cursor:pointer;">Cancel</button>' +
      '<button id="_yoyConfirmOk" style="padding:7px 14px;border:none;border-radius:8px;background:#E74C3C;color:#fff;cursor:pointer;">Delete</button>' +
      "</div></div>";
    document.body.appendChild(ov);
    function done(v) {
      ov.remove();
      resolve(v);
    }
    ov.querySelector("#_yoyConfirmOk").onclick = function () {
      done(true);
    };
    ov.querySelector("#_yoyConfirmCancel").onclick = function () {
      done(false);
    };
  });
}

// Load and render scheduled tasks list
async function createProactiveTaskPrompt() {
  var desc = await _yoyPrompt('Describe the task (e.g. "Check BTC price daily at 9am")');
  if (!desc || !desc.trim()) return;
  var schedule = await _yoyPrompt('When? (e.g. "daily at 9am", "every hour", "in 30 minutes", "tomorrow at 3pm")');
  if (!schedule || !schedule.trim()) return;
  _showToast("Task queued — YOY will set it up via chat...", "info");
  // Forward to YOY via the chat input
  try {
    var chatInput = document.querySelector('#chat-input, textarea[data-role="chat-input"]');
    if (chatInput) {
      chatInput.value = "Please create a scheduled task: " + desc + " — schedule: " + schedule;
      chatInput.dispatchEvent(new Event("input", { bubbles: true }));
      var sendBtn = document.querySelector('#send-btn, button[data-action="send"]');
      if (sendBtn) sendBtn.click();
    } else {
      _showToast('To create: type in chat: "Remind me to ' + desc + " " + schedule + '"', "info");
    }
  } catch (e) {
    _showToast('Type in chat: "Remind me to ' + desc + " " + schedule + '"', "info");
  }
}

async function loadProactiveTasks() {
  var container = document.getElementById("proactive-tasks-list");
  var countEl = document.getElementById("proactive-task-count");
  if (!container) return;
  try {
    var tasks = await window.YOY?.listScheduledTasks?.();
    if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
      container.innerHTML =
        '<div style="text-align: center; padding: 24px; color: var(--text-muted); font-size: 13px;">No scheduled tasks yet \u2014 ask YOY to set one up!</div>';
      if (countEl) countEl.textContent = "0 tasks";
      return;
    }
    if (countEl) countEl.textContent = tasks.length + (tasks.length === 1 ? " task" : " tasks");
    container.innerHTML = tasks
      .map((t) => {
        var isActive = t.status !== "done";
        var nextRun = t.nextRun ? new Date(t.nextRun).toLocaleString() : "Pending";
        var lastRun = t.fireCount > 0 ? t.fireCount + " run" + (t.fireCount > 1 ? "s" : "") : "Never";
        var statusDot = isActive ? "#27AE60" : "#95A5A6";
        var statusText = isActive ? "Active" : "Done";
        var msg = (t.message || t.task || "Untitled").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        var runsHtml =
          lastRun !== "Never" ? '<div style="font-size:10px;color:var(--text-muted);">Runs: ' + lastRun + "</div>" : "";
        return (
          '<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--card-bg,#f8fafc);color:var(--text);">' +
          '<div style="width:8px;height:8px;border-radius:50%;background:' +
          statusDot +
          ';flex-shrink:0;"></div>' +
          '<div style="flex:1;min-width:0;">' +
          '<div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
          msg +
          "</div>" +
          '<div style="font-size:10px;color:var(--text-muted);">' +
          String(t.schedule || "Once").replace(/[&<>]/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c];
          }) +
          " \u00b7 " +
          statusText +
          " \u00b7 Next: " +
          nextRun +
          "</div>" +
          runsHtml +
          "</div>" +
          "<button onclick=\"removeProactiveTask('" +
          encodeURIComponent(String(t.id)) +
          '\')" style="font-size:11px;padding:4px 8px;border:1px solid var(--border);border-radius:4px;background:transparent;color:#E74C3C;cursor:pointer;" title="Delete">\u2715</button>' +
          "</div>"
        );
      })
      .join("");
  } catch (e) {
    container.innerHTML =
      '<div style="text-align:center;padding:20px;color:var(--text-muted);font-size:13px;">Error loading tasks</div>';
  }
}

// Delete a scheduled task
async function removeProactiveTask(encodedId) {
  var id = decodeURIComponent(String(encodedId));
  if (!(await _yoyConfirm("Delete this scheduled task?"))) return;
  try {
    await window.YOY?.unscheduleTask?.(id);
    showToast("Task deleted", "success");
    loadProactiveTasks();
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

// Single owner for both email + calendar paint blocks (were byte-identical
// except for the DOM-id prefix; duplicated logic sank into this helper).
function _paintProactiveConnection(kind, connected) {
  const status = document.getElementById("proactive-" + kind + "-status");
  const options = document.getElementById("proactive-" + kind + "-options");
  const hint = document.getElementById("proactive-" + kind + "-connect-hint");
  const briefStatus = document.getElementById("brief-" + kind + "-status");
  if (connected) {
    if (status) {
      status.textContent = "Connected";
      status.style.background = "var(--success-light)";
      status.style.color = "var(--success-dark)";
      status.style.borderColor = "var(--success-dark)";
    }
    if (options) {
      options.style.opacity = "1";
      options.style.pointerEvents = "auto";
    }
    if (hint) hint.parentElement.style.display = "none";
    // Enable checkboxes
    document
      .querySelectorAll("#proactive-" + kind + "-options input[type=checkbox]")
      .forEach((cb) => (cb.disabled = false));
    if (briefStatus) briefStatus.textContent = "✅ Active";
  } else if (briefStatus) {
    briefStatus.textContent = "Requires " + kind + " connection";
  }
}

function updateProactiveConnectionStatus(type, connected) {
  if (type === "email") _paintProactiveConnection("email", connected);
  if (type === "calendar") _paintProactiveConnection("calendar", connected);
}

// (loadProactiveTasks + removeProactiveTask defined above in new UI code)

// ── Morning Briefing controls ──────────────────────────────
// The engine reads `config.proactive.morningBriefing.{enabled,hour,minute}`
// (routine-agent/morning-briefing.js). preload.toggleProactive() writes a
// DIFFERENT key (`proactive.enabled`), so it can never reach the engine.
// `proactive-config save` shallow-merges into config.proactive, so we send
// the whole morningBriefing object to keep hour/minute/city/etc intact.
async function _getBriefingCfg() {
  var cfg = {};
  try {
    cfg = (await window.YOY?.getProactiveSettings?.()) || {};
  } catch (e) {
    cfg = {};
  }
  return cfg.morningBriefing || {};
}
async function _saveMorningBriefing(patch) {
  var cur = await _getBriefingCfg();
  var next = Object.assign({}, cur, patch);
  try {
    await window.YOY?.saveProactiveSettings?.({ morningBriefing: next });
  } catch (e) {
    showToast("Could not save Morning Briefing setting: " + (e && e.message ? e.message : e), "error");
    return null;
  }
  return next;
}
async function loadMorningBriefingControls() {
  var enabledEl = document.getElementById("morning-briefing-enabled");
  var timeEl = document.getElementById("morning-briefing-time");
  if (!enabledEl || !timeEl) return; // card not on this page
  var mb = await _getBriefingCfg();
  enabledEl.checked = !!mb.enabled;
  var h = parseInt(mb.hour, 10);
  var m = parseInt(mb.minute, 10);
  timeEl.value = String(isFinite(h) ? h : 7).padStart(2, "0") + ":" + String(isFinite(m) ? m : 0).padStart(2, "0");
  await loadBriefingExtraControls();
}
async function onMorningBriefingToggle(checked) {
  var next = await _saveMorningBriefing({ enabled: !!checked });
  if (next === null) {
    var el = document.getElementById("morning-briefing-enabled");
    if (el) el.checked = !checked;
    return;
  }
  showToast(checked ? "Morning Briefing on" : "Morning Briefing off", "success");
}
async function onMorningBriefingTime(value) {
  var parts = String(value || "").split(":");
  var h = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  if (!isFinite(h) || !isFinite(m)) return;
  await _saveMorningBriefing({ hour: h, minute: m });
}

// ── G14 (2026-12-23): Afternoon + Evening briefing controls ──────────────
// routine-agent/morning-briefing.js supports three slots
// (config.proactive.{morningBriefing,afternoonBriefing,eveningBriefing}), but the
// static HTML only rendered the morning card — users had no way to switch the
// other two on. Rows are injected at runtime so index.html stays untouched
// (editing index.html would drift ~35 pinned guard tests).
var _BRIEFING_EXTRA_SLOTS = [
  { key: "afternoon", cfgKey: "afternoonBriefing", icon: "☀️", label: "Afternoon Briefing", hour: 13, minute: 0 },
  { key: "evening", cfgKey: "eveningBriefing", icon: "🌙", label: "Evening Briefing", hour: 18, minute: 30 },
];

async function _getProactiveCfg() {
  try {
    return (await window.YOY?.getProactiveSettings?.()) || {};
  } catch (e) {
    return {};
  }
}

async function _saveBriefingSlot(cfgKey, patch) {
  var cfg = await _getProactiveCfg();
  var cur = cfg[cfgKey] || {};
  var payload = {};
  payload[cfgKey] = Object.assign({}, cur, patch);
  try {
    await window.YOY?.saveProactiveSettings?.(payload);
  } catch (e) {
    showToast("Could not save briefing setting: " + (e && e.message ? e.message : e), "error");
    return null;
  }
  return payload[cfgKey];
}

function ensureBriefingExtraControls() {
  var card = document.getElementById("morning-briefing-card");
  if (!card) return;
  for (var i = 0; i < _BRIEFING_EXTRA_SLOTS.length; i++) {
    var s = _BRIEFING_EXTRA_SLOTS[i];
    if (document.getElementById(s.cfgKey + "-enabled")) continue;
    var row = document.createElement("div");
    row.setAttribute("data-briefing-slot", s.key);
    row.style.cssText =
      "display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;margin-top:10px;padding-top:10px;border-top:1px dashed var(--border);";
    row.innerHTML =
      '<span style="font-size:16px;">' +
      s.icon +
      "</span>" +
      '<span style="font-weight:600;">' +
      s.label +
      "</span>" +
      '<input type="time" id="' +
      s.cfgKey +
      '-time" value="' +
      String(s.hour).padStart(2, "0") +
      ":" +
      String(s.minute).padStart(2, "0") +
      '" style="font-size:12px;padding:4px 6px;border:1px solid var(--border);border-radius:6px;background:var(--bg-secondary);color:var(--text);" />' +
      '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-left:auto;">' +
      '<input type="checkbox" id="' +
      s.cfgKey +
      '-enabled" />' +
      "<span>On</span></label>";
    card.appendChild(row);
    (function (slot) {
      var cb = document.getElementById(slot.cfgKey + "-enabled");
      var tm = document.getElementById(slot.cfgKey + "-time");
      if (cb)
        cb.addEventListener("change", function () {
          onBriefingSlotToggle(slot, this.checked);
        });
      if (tm)
        tm.addEventListener("change", function () {
          onBriefingSlotTime(slot, this.value);
        });
    })(s);
  }
}

async function loadBriefingExtraControls() {
  ensureBriefingExtraControls();
  var cfg = await _getProactiveCfg();
  for (var i = 0; i < _BRIEFING_EXTRA_SLOTS.length; i++) {
    var s = _BRIEFING_EXTRA_SLOTS[i];
    var slotCfg = cfg[s.cfgKey] || {};
    var cb = document.getElementById(s.cfgKey + "-enabled");
    var tm = document.getElementById(s.cfgKey + "-time");
    if (cb) cb.checked = !!slotCfg.enabled;
    if (tm) {
      var h = parseInt(slotCfg.hour, 10);
      var m = parseInt(slotCfg.minute, 10);
      tm.value =
        String(isFinite(h) ? h : s.hour).padStart(2, "0") + ":" + String(isFinite(m) ? m : s.minute).padStart(2, "0");
    }
  }
}

async function onBriefingSlotToggle(slot, checked) {
  var next = await _saveBriefingSlot(slot.cfgKey, { enabled: !!checked });
  if (next === null) {
    var cb = document.getElementById(slot.cfgKey + "-enabled");
    if (cb) cb.checked = !checked;
    return;
  }
  showToast(slot.label + (checked ? " on" : " off"), "success");
}

async function onBriefingSlotTime(slot, value) {
  var parts = String(value || "").split(":");
  var h = parseInt(parts[0], 10);
  var m = parseInt(parts[1], 10);
  if (!isFinite(h) || !isFinite(m)) return;
  await _saveBriefingSlot(slot.cfgKey, { hour: h, minute: m });
}

// ── Window exports for HTML onclick access ──
window.createProactiveTaskPrompt = createProactiveTaskPrompt;

// ── Auto-export to window (for cross-file scope sharing) ──
window.fillChatInput = fillChatInput;
window.loadProactiveTab = loadProactiveTab;
window.loadProactiveTasks = loadProactiveTasks;
window.removeProactiveTask = removeProactiveTask;
window.onMorningBriefingToggle = onMorningBriefingToggle;
window.onMorningBriefingTime = onMorningBriefingTime;
window.loadMorningBriefingControls = loadMorningBriefingControls;
window.loadBriefingExtraControls = loadBriefingExtraControls;
window.onBriefingSlotToggle = onBriefingSlotToggle;
window.onBriefingSlotTime = onBriefingSlotTime;
window.updateProactiveConnectionStatus = updateProactiveConnectionStatus;
