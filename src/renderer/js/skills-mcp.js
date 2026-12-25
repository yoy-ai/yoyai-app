// Skills & MCP Tab — extracted from index.html Phase 5f
// Functions: loadMcpTab, skillAddFile, mcpToggleServerByName, mcpRemoveServerByName, mcpRestartServerById
// Edition-aware: maxSlots=0 means unlimited (HQ/sandbox), maxSlots=3 means public

// ═══════════════════════════════════════════════════════
// SKILLS TAB — File-Based Plugin Skill Register
// ═══════════════════════════════════════════════════════

// Edition-aware: fetch slot info once, cache for render
let _editionSlotCache = { used: 0, max: 3, isUnlimited: false };

async function _refreshEditionSlots() {
  try {
    const slotInfo = await window.YOY.pluginGetSlotInfo();
    _editionSlotCache = {
      used: slotInfo.used || 0,
      max: slotInfo.max !== undefined ? slotInfo.max : 3,
      isUnlimited: slotInfo.isUnlimited || slotInfo.max === 0,
    };
  } catch (err) {
    console.warn("[Skills&MCP] slot info probe failed — using edition defaults:", err?.message || err);
    _editionSlotCache = { used: 0, max: 3, isUnlimited: false };
  }
}

async function loadMcpTab() {
  try {
    await _refreshEditionSlots();
    await unifiedRenderList();
    await skillUpdateContextBar();
    await toolPluginUpdateStats();
  } catch (err) {
    console.error("[Skills & Tools] loadMcpTab error:", err);
  }
}

async function skillAddFile() {
  try {
    const filePath = await window.YOY.openFileDialog();
    if (!filePath) return;

    skillShowToast("Loading skill...", "info");
    const result = await window.YOY.pluginRegisterSkill(filePath);
    if (result?.success) {
      skillShowToast(`"${result.skill.name}" loaded`, "success");
      await skillRenderList();
      await skillUpdateContextBar();
    } else {
      skillShowToast(result?.error || "Failed to load skill", "error");
    }
  } catch (err) {
    console.error("[Skills&MCP] skillAddFile:", err);
    skillShowToast("Error: " + (err.message || "Unknown"), "error");
  }
}

async function skillToggle(id, enable) {
  try {
    const result = await window.YOY.pluginToggleSkill(id, enable);
    if (result?.success) {
      skillShowToast(enable ? "Skill enabled" : "Skill disabled", "success");
      await skillRenderList();
      await skillUpdateContextBar();
    } else {
      skillShowToast(result?.error || "Failed to toggle", "error");
      await skillRenderList();
    }
  } catch (err) {
    console.error("[Skills&MCP] skillToggle:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

async function skillRemove(id) {
  if (!confirm("Remove this skill from your registry?")) return;
  try {
    const result = await window.YOY.pluginRemoveSkill(id);
    if (result?.success) {
      skillShowToast("Skill removed", "success");
      await skillRenderList();
      await skillUpdateContextBar();
    } else {
      skillShowToast(result?.error || "Failed to remove", "error");
    }
  } catch (err) {
    console.error("[Skills&MCP] skillRemove:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

async function skillRenderList() {
  const container = document.getElementById("skill-register-list");
  if (!container) return;

  container.innerHTML =
    '<div style="text-align:center;padding:30px;color:var(--text-muted)"><div style="font-size:18px">⏳</div><div>Loading...</div></div>';

  try {
    const skills = await window.YOY.pluginGetAll();
    if (!skills || skills.length === 0) {
      container.innerHTML = `
              <div style="text-align:center;padding:40px;color:var(--text-muted)">
                <div style="font-size:36px;margin-bottom:8px">🧩</div>
                <div style="font-size:14px;font-weight:600;margin-bottom:4px">No local skills or MCP connections have been added yet.</div>
                <div style="font-size:12px">Use the built-in app connections above or add a custom app connection.</div>
              </div>`;
      return;
    }

    // Edition-aware: use cached slot info (max=0 means unlimited)
    const slotInfo = _editionSlotCache;
    const activeCount = slotInfo.used || 0;
    const maxSlots = slotInfo.max;
    const isUnlimited = slotInfo.isUnlimited;

    container.innerHTML = skills
      .map((s) => {
        const isActive = s.enabled;
        const canEnable = !isActive && (isUnlimited || maxSlots === 0 || activeCount < maxSlots);
        const charLabel = s.charCount >= 1000 ? `${(s.charCount / 1000).toFixed(1)}K` : s.charCount;
        const borderColor = isActive ? "#bbf7d0" : "#e5e7eb";
        const statusBg = isActive ? "#f0fdf4" : "#f9fafb";
        const statusLabel = isActive ? "✅ Active" : "⏸ Disabled";
        const _sn = _escHtml(s.name);
        const _sd = _escHtml(s.description || "No description");
        const _sa = _escHtml(s.author || "");
        const _si = _escHtml(s.id);

        return `
              <div style="background:white;border:1.5px solid ${borderColor};border-radius:12px;padding:14px 16px;margin-bottom:10px;transition:all 0.2s"
                   onmouseover="this.style.boxShadow='0 2px 8px rgba(0,0,0,0.06)'" onmouseout="this.style.boxShadow='none'">
                <div style="display:flex;justify-content:space-between;align-items:center">
                  <div style="flex:1;min-width:0">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                      <label style="position:relative;display:inline-block;width:40px;height:22px;flex-shrink:0">
                        <input type="checkbox" ${isActive ? "checked" : ""} ${canEnable ? "" : "disabled"}
                          onchange="skillToggle('${_si}', this.checked)"
                          style="opacity:0;width:0;height:0" />
                        <span style="position:absolute;cursor:${canEnable || isActive ? "pointer" : "not-allowed"};top:0;left:0;right:0;bottom:0;background:${isActive ? "#10b981" : "#e5e7eb"};border-radius:11px;transition:0.3s">
                          <span style="position:absolute;height:18px;width:18px;left:${isActive ? "20px" : "2px"};bottom:2px;background:white;border-radius:50%;transition:0.3s"></span>
                        </span>
                      </label>
                      <div style="font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_sn}</div>
                      ${isActive ? '<span style="font-size:10px;padding:2px 8px;background:#dcfce7;color:#065f46;border-radius:10px;flex-shrink:0">active</span>' : ""}
                    </div>
                    <div style="font-size:12px;color:#6b7280;margin-bottom:4px">${_sd}</div>
                    <div style="font-size:11px;color:#9ca3af">
                      ${_sa ? `by ${_sa} · ` : ""}${charLabel} chars ${s.filePath ? "· " + _escHtml(s.filePath) : ""}
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;flex-shrink:0;margin-left:8px">
                    <button onclick="skillRemove('${_si}')"
                      style="padding:5px 10px;border:1px solid #fee2e2;background:#fef2f2;color:#991b1b;border-radius:8px;font-size:11px;cursor:pointer;font-weight:600">Remove</button>
                  </div>
                </div>
              </div>`;
      })
      .join("");
  } catch (err) {
    console.error("[Skills&MCP] skillRenderList:", err);
    container.innerHTML = `<div style="text-align:center;padding:30px;color:#991b1b;font-size:13px">Error loading skills: ${_escHtml(err.message)}</div>`;
  }
}

async function skillUpdateContextBar() {
  try {
    const skills = await window.YOY.pluginGetAll().catch(() => []);
    const activeCount = (skills || []).filter((s) => s.enabled).length;
    const stats = await window.YOY.pluginContextStats().catch(() => ({}));
    const totalChars = stats.totalChars || 0;
    const maxChars = stats.maxChars || 15000;
    const charPct = maxChars > 0 ? Math.min(100, (totalChars / maxChars) * 100) : 0;

    const activeEl = document.getElementById("skill-active-count");
    if (activeEl) activeEl.textContent = activeCount;

    // Edition-aware skill max label
    const _skillMaxLabel = document.getElementById("skill-max-label");
    if (_skillMaxLabel) {
      const _isUnlimited = stats.isUnlimited || stats.maxSlots === 0 || _editionSlotCache.isUnlimited;
      _skillMaxLabel.textContent = _isUnlimited
        ? "unlimited"
        : "of " + (stats.maxSlots || _editionSlotCache.max || 3) + " active";
    }

    const barEl = document.getElementById("skill-context-bar");
    if (barEl) barEl.style.width = charPct + "%";

    const labelEl = document.getElementById("skill-context-label");
    if (labelEl) labelEl.textContent = `${(totalChars / 1000).toFixed(1)}K / ${(maxChars / 1000).toFixed(0)}K chars`;
  } catch (err) {
    console.error("[Skills] skillUpdateContextBar error:", err);
  }
}

// ═══════════════════════════════════════════════════════
// TOOLS TAB — MCP Server & Plugin Management
// ═══════════════════════════════════════════════════════

async function toolPluginUpdateStats() {
  try {
    const downloads = await window.YOY.pluginGetDownloads().catch(() => []);
    const mcpServers = await window.YOY.mcpListServers().catch((e) => {
      console.error("[MCP-UI] Failed to list servers:", e);
      return [];
    });
    const activeTools = downloads.filter((d) => d.status === "installed");
    const mcpCount = (mcpServers || []).filter((s) => s.status === "running" || s.status === "connected").length;
    const activeEl = document.getElementById("tool-active-count");
    const labelEl = document.getElementById("tool-context-label");
    const barEl = document.getElementById("tool-context-bar");

    if (activeEl) activeEl.textContent = activeTools.length;

    if (labelEl)
      labelEl.textContent = `${downloads.filter((d) => d.status === "installed" || d.status === "downloaded").length + (mcpServers || []).length} total (${activeTools.length} plugins + ${(mcpServers || []).length} MCP)`;

    // Edition-aware progress bar (unlimited = don't show capacity)
    if (barEl) {
      if (_editionSlotCache.isUnlimited) {
        barEl.style.width = Math.min(100, activeTools.length * 20) + "%";
      } else {
        const _maxSlots = _editionSlotCache.max || 3;
        barEl.style.width = (activeTools.length / _maxSlots) * 100 + "%";
      }
    }

    // Edition-aware tool max label
    const _toolMaxLabel = document.getElementById("tool-max-label");
    if (_toolMaxLabel) {
      _toolMaxLabel.textContent = _editionSlotCache.isUnlimited
        ? "unlimited"
        : "of " + (_editionSlotCache.max || 3) + " active";
    }
  } catch (err) {
    console.error("[Skills&MCP] toolPluginUpdateStats:", err);
  }
}

async function toolPluginAddLocal() {
  try {
    const filePath = await window.YOY.openFileDialog();
    if (!filePath) return;
    skillShowToast("Adding MCP tool...", "info");
    const result = await window.YOY.pluginAddLocalTool(filePath);
    if (result?.success) {
      skillShowToast('"' + (result.name || "Tool") + '" installed', "success");
      await toolPluginRenderList();
      await toolPluginUpdateStats();
    } else {
      skillShowToast(result?.error || "Failed to add tool", "error");
    }
  } catch (err) {
    console.error("[Skills&MCP] toolPluginAddLocal:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

function skillShowToast(message, type) {
  const existing = document.getElementById("mcp-toast");
  if (existing) existing.remove();
  const colors = {
    success: { bg: "#f0fdf4", border: "#bbf7d0", text: "#065f46" },
    error: { bg: "#fef2f2", border: "#fecaca", text: "#991b1b" },
    info: { bg: "#eff6ff", border: "#bfdbfe", text: "#1e40af" },
  };
  const c = colors[type] || colors.info;
  const toast = document.createElement("div");
  toast.id = "mcp-toast";
  toast.style.cssText = `position:fixed;bottom:20px;right:20px;background:${c.bg};border:1.5px solid ${c.border};color:${c.text};padding:12px 20px;border-radius:10px;font-size:13px;font-weight:600;z-index:100000;box-shadow:0 4px 12px rgba(0,0,0,0.1);max-width:300px`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transition = "opacity 0.3s";
  }, 2500);
  setTimeout(() => {
    if (toast.parentNode) toast.remove();
  }, 3000);
}

async function toolPluginRenderList() {
  const container = document.getElementById("tool-plugin-list");
  if (!container) return;

  container.innerHTML =
    '<div style="text-align:center;padding:30px;color:var(--text-muted)"><div style="font-size:18px">⏳</div><div>Loading...</div></div>';

  try {
    const downloads = await window.YOY.pluginGetDownloads();
    const activeDownloads = downloads.filter((d) => d.status === "installed" || d.status === "downloaded");

    // Get MCP servers (Phase A: merge into unified list)
    const mcpServers = await window.YOY.mcpListServers().catch((e) => {
      console.error("[MCP-UI] Failed to list servers:", e);
      return [];
    });

    // Edition-aware slot info
    const slotInfo = _editionSlotCache;
    const maxSlots = slotInfo.max;
    const isUnlimited = slotInfo.isUnlimited;

    if (activeDownloads.length === 0 && (!mcpServers || mcpServers.length === 0)) {
      container.innerHTML = `
              <div style="text-align:center;padding:32px 20px;color:var(--text-muted);border:2px dashed var(--border);border-radius:12px;background:var(--surface,#f8f9fa)">
                <div style="font-size:32px;margin-bottom:8px;opacity:0.5">🔧</div>
                <div style="font-size:13px;font-weight:600;margin-bottom:4px">No tool plugins installed</div>
                <div style="font-size:11px;color:#9ca3af">Click <b>"Add Tool"</b> to use the built-in app connections above or add a custom app connection.</div>
                <div style="font-size:10px;color:#9ca3af;margin-top:6px">MCP-compatible app connections</div>
              </div>`;
      return;
    }

    // Build MCP server cards first (🌐 badge)
    const mcpCards = (mcpServers || [])
      .map((s) => {
        const MCP_ST = {
          running: { label: "✅ Running", color: "#065f46", bg: "#f0fdf4", border: "#bbf7d0" },
          connected: { label: "✅ Connected", color: "#065f46", bg: "#f0fdf4", border: "#bbf7d0" },
          starting: { label: "⏳ Starting", color: "#92400e", bg: "#fffbeb", border: "#fde68a" },
          stopping: { label: "⏹ Stopping", color: "#6b7280", bg: "#f9fafb", border: "#e5e7eb" },
          error: { label: "❌ Error", color: "#991b1b", bg: "#fef2f2", border: "#fecaca" },
          crashed: { label: "Crashed", color: "#991b1b", bg: "#fef2f2", border: "#fecaca" },
          stopped: { label: "⏹ Stopped", color: "#6b7280", bg: "#f9fafb", border: "#e5e7eb" },
          standby: { label: "💤 Standby", color: "#6b7280", bg: "#f9fafb", border: "#e5e7eb" },
          default: { label: "⏸ Disabled", color: "#6b7280", bg: "#f9fafb", border: "#e5e7eb" },
        };
        const st = MCP_ST[s.status] || MCP_ST.default;
        const _sn = _escHtml(s.name || s.id);
        const _si = _escHtml(s.id || s.name);
        const canToggle = s.status !== "starting" && s.status !== "stopping";
        return `
            <div style="background:${st.bg};border:1.5px solid ${st.border};border-radius:12px;padding:14px 16px;margin-bottom:10px">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <div style="flex:1;min-width:0">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                    <span style="font-size:16px">🌐</span>
                    <div style="font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_sn}</div>
                    <span style="font-size:10px;padding:2px 8px;background:${st.bg};color:${st.color};border-radius:10px;flex-shrink:0">${st.label}</span>
                  </div>
                  <div style="font-size:11px;color:#6b7280;margin-left:24px">${s.toolCount || 0} tools · MCP Server</div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;margin-left:8px">
                  <button onclick="mcpToggleServerByName('${_si}')"
                    style="padding:5px 10px;border:1px solid ${st.border};background:white;color:${st.color};border-radius:8px;font-size:11px;cursor:pointer;font-weight:600">${s.status === "running" || s.status === "connected" ? "⏹ Stop" : "▶ Start"}</button>
                  <button onclick="mcpRemoveServerByName('${_si}')"
                    style="padding:5px 10px;border:1px solid #fee2e2;background:#fef2f2;color:#991b1b;border-radius:8px;font-size:11px;cursor:pointer;font-weight:600">Remove</button>
                </div>
              </div>
            </div>`;
      })
      .join("");

    // Build tool plugin cards (🔧 badge)
    const pluginCards = activeDownloads
      .map((d) => {
        const _dn = _escHtml(d.name || "Unknown");
        const _di = _escHtml(d.id || d.name);
        const isInstalled = d.status === "installed";
        const borderColor = isInstalled ? "#bbf7d0" : "#e5e7eb";
        const statusBg = isInstalled ? "#f0fdf4" : "#f9fafb";
        const statusLabel = isInstalled ? "✅ Installed" : "⏳ Downloaded";
        return `
            <div style="background:${statusBg};border:1.5px solid ${borderColor};border-radius:12px;padding:14px 16px;margin-bottom:10px">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <div style="flex:1;min-width:0">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                    <span style="font-size:16px">🔧</span>
                    <div style="font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_dn}</div>
                    <span style="font-size:10px;padding:2px 8px;background:${statusBg};color:${isInstalled ? "#065f46" : "#92400e"};border-radius:10px;flex-shrink:0">${statusLabel}</span>
                  </div>
                  <div style="font-size:11px;color:#6b7280;margin-left:24px">${d.toolCount || 0} tools · Plugin</div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0;margin-left:8px">
                  <button onclick="pluginRemoveTool('${_di}')"
                    style="padding:5px 10px;border:1px solid #fee2e2;background:#fef2f2;color:#991b1b;border-radius:8px;font-size:11px;cursor:pointer;font-weight:600">Remove</button>
                </div>
              </div>
            </div>`;
      })
      .join("");

    container.innerHTML = mcpCards + pluginCards;
  } catch (err) {
    console.error("[Skills&MCP] toolPluginRenderList:", err);
    container.innerHTML = `<div style="text-align:center;padding:30px;color:#991b1b;font-size:13px">Error loading tools: ${_escHtml(err.message)}</div>`;
  }
}

async function mcpToggleServerByName(name) {
  try {
    const result = await window.YOY.mcpToggleServer(name);
    if (result?.success) {
      skillShowToast("Server toggled", "success");
      await toolPluginRenderList();
      await toolPluginUpdateStats();
    } else {
      skillShowToast(result?.error || "Failed to toggle server", "error");
    }
  } catch (err) {
    console.error("[Skills&MCP] mcpToggleServerByName:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

async function mcpRemoveServerByName(name) {
  if (!confirm("Remove this MCP server?")) return;
  try {
    const result = await window.YOY.mcpRemoveServer(name);
    if (result?.success) {
      skillShowToast("Server removed", "success");
      await toolPluginRenderList();
      await toolPluginUpdateStats();
    } else {
      skillShowToast(result?.error || "Failed to remove server", "error");
    }
  } catch (err) {
    console.error("[Skills&MCP] mcpRemoveServerByName:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

async function mcpRestartServerById(id) {
  try {
    await window.YOY.mcpStopServer(id);
    await new Promise((r) => setTimeout(r, 500));
    const result = await window.YOY.mcpStartServer(id);
    if (result?.success) {
      skillShowToast("Server restarted", "success");
      await toolPluginRenderList();
      await toolPluginUpdateStats();
    } else {
      skillShowToast(result?.error || "Failed to restart server", "error");
    }
  } catch (err) {
    console.error("[Skills&MCP] mcpRestartServerById:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

async function pluginRemoveTool(id) {
  if (!confirm("Remove this tool plugin?")) return;
  try {
    const result = await window.YOY.pluginRemoveTool(id);
    if (result?.success) {
      skillShowToast("Tool removed", "success");
      await toolPluginRenderList();
      await toolPluginUpdateStats();
    } else {
      skillShowToast(result?.error || "Failed to remove tool", "error");
    }
  } catch (err) {
    console.error("[Skills&MCP] pluginRemoveTool:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

// ═══════════════════════════════════════════════════════
// UNIFIED INSTALLED LIST — Skill Packs + MCP Tools, deduped
// ═══════════════════════════════════════════════════════
async function unifiedRenderList() {
  const container = document.getElementById("unified-addon-list");
  if (!container) return;

  container.innerHTML =
    '<div style="text-align:center;padding:20px;color:var(--text-muted,#9ca3af);font-size:12px">Loading...</div>';

  try {
    // Fetch both registries in parallel
    const [skills, mcpServers] = await Promise.all([
      window.YOY.pluginGetAll().catch(() => []),
      window.YOY.mcpListServers().catch((e) => {
        console.error("[MCP-UI] Failed to list servers:", e);
        return [];
      }),
    ]);

    // Merge by id — MCP server info wins for status, skill info fills description
    const merged = new Map();
    const addSkill = (s) => {
      const existing = merged.get(s.id) || {};
      merged.set(
        s.id,
        Object.assign({}, s, existing, {
          kind: "skill",
          // Preserve MCP fields if this is also an MCP server
          mcpStatus: existing.mcpStatus || null,
          toolCount: existing.toolCount || 0,
          mcpCommand: existing.mcpCommand || null,
        }),
      );
    };
    const addMcp = (s) => {
      const existing = merged.get(s.id) || {};
      merged.set(
        s.id,
        Object.assign({}, existing, s, {
          kind: s.source === "skill-installer" ? "skill" : "mcp",
          id: s.id || s.name || existing.id,
          name: s.name || existing.name || s.id,
          description: s.description || existing.description || "MCP server",
          // [toggle-fix] The skill store (plugin-slots.json) is AUTHORITATIVE for
          // `enabled` when the same id exists in both registries. mcp-servers.json
          // carries enabled:true for starter-pack entries (same id as the skill),
          // so an MCP-wins merge overwrote the skill's paused state and the switch
          // snapped back ON after every pause — even with the mirror in
          // unifiedToggle, the stale mcp-servers.json value still won at render.
          enabled:
            existing.kind === "skill" && existing.enabled !== undefined
              ? existing.enabled !== false
              : s.enabled !== undefined
                ? s.enabled !== false
                : existing.enabled !== false,
          mcpStatus: s.status || "lazy",
          toolCount: s.toolCount || 0,
          mcpCommand: s.command || null,
        }),
      );
    };

    (skills || []).forEach(addSkill);
    (mcpServers || []).forEach(addMcp);

    const items = [...merged.values()];
    const activeCount = items.filter((i) => i.enabled).length;

    // Update counters
    const acEl = document.getElementById("unified-active-count");
    if (acEl) acEl.textContent = activeCount;
    const tcEl = document.getElementById("unified-total-count");
    if (tcEl) tcEl.textContent = items.length;

    // Honest empty state
    if (items.length === 0) {
      container.innerHTML = `
              <div style="text-align:center;padding:32px 20px;color:var(--text-muted);border:2px dashed var(--border);border-radius:12px;background:var(--surface,#f8f9fa)">
                <div style="font-size:32px;margin-bottom:8px;opacity:0.5">🧩</div>
                <div style="font-size:13px;font-weight:600;margin-bottom:4px">Nothing installed yet</div>
                <div style="font-size:11px;color:#9ca3af">Load a SKILL.md file or add an MCP tool above to get started.</div>
              </div>`;
      return;
    }

    // Render unified cards
    container.innerHTML = items
      .map((s) => {
        const isActive = s.enabled;
        // MCP rows carry a live mcpStatus — an enabled but stopped/errored
        // server must not read "✅ Active" (2026-12-19 audit: context7 was
        // stopped with 0 tools and still showed ✅ Active).
        const _mcpRow = !!s.mcpCommand;
        const _mcpBad =
          _mcpRow && isActive && !!s.mcpStatus && s.mcpStatus !== "connected" && s.mcpStatus !== "starting";
        const _mcpErr = _mcpBad && s.mcpStatus === "error";
        const statusLabel = !isActive
          ? "⏸ Paused"
          : _mcpBad
            ? _mcpErr
              ? "❌ Error"
              : "⚠️ Not connected"
            : s.mcpStatus === "starting" && _mcpRow
              ? "⏳ Starting"
              : "✅ Active";
        const statusColor = !isActive ? "#6b7280" : _mcpBad ? (_mcpErr ? "#991b1b" : "#92400e") : "#065f46";
        const statusBg = !isActive ? "#f9fafb" : _mcpBad ? (_mcpErr ? "#fef2f2" : "#fffbeb") : "#f0fdf4";
        const statusBorder = !isActive ? "#e5e7eb" : _mcpBad ? (_mcpErr ? "#fecaca" : "#fde68a") : "#bbf7d0";
        const isSkillPack = s.kind === "skill" || (!s.mcpCommand && s.kind !== "mcp");
        const typeLabel = isSkillPack ? "Skill Pack" : "MCP Tool";
        const typeColor = isSkillPack ? "#7c3aed" : "#2563eb";
        const typeBg = isSkillPack ? "#f5f3ff" : "#eff6ff";
        const icon = s.icon || (isSkillPack ? "🧩" : "🌐");
        const _sn = _escHtml(s.name || s.id);
        const _sd = _escHtml(s.description || "No description");
        const _si = _escHtml(s.id || s.name);
        const _extra =
          s.toolCount > 0
            ? `<span style="font-size:11px;color:#6b7280">${s.toolCount} tool${s.toolCount > 1 ? "s" : ""}</span>`
            : "";

        return `
              <div style="background:white;border:1.5px solid ${statusBorder};border-radius:12px;padding:14px 16px;margin-bottom:10px;transition:all 0.2s"
                   onmouseover="this.style.boxShadow='0 2px 8px rgba(0,0,0,0.06)'" onmouseout="this.style.boxShadow='none'">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                  <div style="flex:1;min-width:0">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;flex-wrap:wrap">
                      <span style="font-size:16px;flex-shrink:0">${icon}</span>
                      <div style="font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${_sn}</div>
                      <span style="font-size:10px;padding:2px 8px;background:${typeBg};color:${typeColor};border-radius:10px;flex-shrink:0;font-weight:600">${typeLabel}</span>
                      <span style="font-size:10px;padding:2px 8px;background:${statusBg};color:${statusColor};border:1px solid ${statusBorder};border-radius:10px;flex-shrink:0;font-weight:600">${statusLabel}</span>
                    </div>
                    <div style="font-size:12px;color:#6b7280;margin-bottom:4px">${_sd}</div>
                    <div style="font-size:11px;color:#9ca3af;display:flex;gap:10px;align-items:center">${_extra}${s.mcpCommand ? "<span>· " + _escHtml(String(s.mcpCommand)) + "</span>" : ""}</div>
                  </div>
                  <div style="display:flex;gap:6px;flex-shrink:0;align-items:center">
                    <label style="position:relative;display:inline-block;width:40px;height:22px;flex-shrink:0" title="${isActive ? "Pause" : "Activate"}">
                      <input type="checkbox" ${isActive ? "checked" : ""} onchange="unifiedToggle('${_si}', this.checked)" style="opacity:0;width:0;height:0" />
                      <span style="position:absolute;cursor:pointer;top:0;left:0;right:0;bottom:0;background:${isActive ? "#10b981" : "#e5e7eb"};border-radius:11px;transition:0.3s">
                        <span style="position:absolute;height:18px;width:18px;left:${isActive ? "20px" : "2px"};bottom:2px;background:white;border-radius:50%;transition:0.3s"></span>
                      </span>
                    </label>
                    <button onclick="unifiedRemove('${_si}')"
                      style="padding:5px 10px;border:1px solid #fee2e2;background:#fef2f2;color:#991b1b;border-radius:8px;font-size:11px;cursor:pointer;font-weight:600">Remove</button>
                  </div>
                </div>
              </div>`;
      })
      .join("");
  } catch (err) {
    console.error("[Skills&MCP] unifiedRenderList:", err);
    container.innerHTML = `<div style="text-align:center;padding:30px;color:#991b1b;font-size:13px">Error loading installed items: ${_escHtml(err.message)}</div>`;
  }
}

async function unifiedToggle(id, enable) {
  // Skills use pluginToggleSkill; MCP servers use mcpSetEnabled (persisted
  // config.enabled + start/stop) — try skill first, fall back to MCP.
  try {
    const skillRes = await window.YOY.pluginToggleSkill(id, enable).catch(() => null);
    // [toggle-mirror] Starter-pack entries exist in BOTH registries under the
    // same id (plugin-slots.json + mcp-servers.json). unifiedRenderList prefers
    // the MCP `enabled` field, so pausing only the skill left mcp-servers.json
    // at enabled:true → the switch snapped back ON. Mirror the toggle into the
    // MCP store too; unknown ids reject ("Server not found") and are ignored.
    const mcpRes = window.YOY.mcpSetEnabled
      ? await window.YOY.mcpSetEnabled(id, enable).catch(() => null)
      : await window.YOY.mcpToggleServer(id).catch(() => null);
    if (skillRes?.success || mcpRes?.success) {
      skillShowToast(enable ? "Activated" : "Paused", "success");
      await unifiedRenderList();
      return;
    }
    skillShowToast(skillRes?.error || mcpRes?.error || "Failed to toggle", "error");
    await unifiedRenderList();
  } catch (err) {
    console.error("[Skills&MCP] unifiedToggle:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

async function unifiedRemove(id) {
  if (!confirm("Remove this item?")) return;
  try {
    const skillRes = await window.YOY.pluginRemoveSkill(id).catch(() => null);
    if (skillRes?.success) {
      skillShowToast("Removed", "success");
      await unifiedRenderList();
      return;
    }
    const mcpRes = await window.YOY.mcpRemoveServer(id).catch(() => null);
    if (mcpRes?.success) {
      skillShowToast("Removed", "success");
      await unifiedRenderList();
      return;
    }
    skillShowToast(skillRes?.error || mcpRes?.error || "Failed to remove", "error");
    await unifiedRenderList();
  } catch (err) {
    console.error("[Skills&MCP] unifiedRemove:", err);
    skillShowToast("Error: " + err.message, "error");
  }
}

// Expose to global scope
window.loadMcpTab = loadMcpTab;
window.skillAddFile = skillAddFile;
window.skillToggle = skillToggle;
window.skillRemove = skillRemove;
window.skillRenderList = skillRenderList;
window.skillUpdateContextBar = skillUpdateContextBar;
window.toolPluginUpdateStats = toolPluginUpdateStats;
window.toolPluginAddLocal = toolPluginAddLocal;
window.toolPluginRenderList = toolPluginRenderList;
window.mcpToggleServerByName = mcpToggleServerByName;
window.mcpRemoveServerByName = mcpRemoveServerByName;
window.mcpRestartServerById = mcpRestartServerById;
window.pluginRemoveTool = pluginRemoveTool;
window._refreshEditionSlots = _refreshEditionSlots;
window.unifiedRenderList = unifiedRenderList;
window.unifiedToggle = unifiedToggle;
window.unifiedRemove = unifiedRemove;
