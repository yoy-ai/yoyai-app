/**
 * Hamburger Menu — topic actions family (extracted from hamburger-menu.js, AME L2 knife).
 *
 * ZERO BEHAVIOUR CHANGE: topic loading, row rendering, inline rename, and
 * delete-confirm behavior moved as one cohesive family. Dependencies are
 * supplied explicitly by the host facade; this remains a classic browser
 * script loaded after hamburger-menu.js.
 */
(function () {
  "use strict";

  async function loadTopics(setTopics) {
    try {
      const res = await window.electronAPI.invoke("topic:list");
      const data = res && res.success ? res.topics || res.list || [] : [];
      setTopics(Array.isArray(data) ? data : []);
    } catch (e) {
      // fail-open is intentional: a failed topic:list must not brick the hamburger menu —
      // render an empty list, but surface the degradation instead of swallowing it silently.
      console.warn("[HMTopicActions] topic:list failed — rendering empty topic list (fail-open is intentional)", e && e.message ? e.message : e);
      setTopics([]);
    }
  }

  function topicItem(tp, deps) {
    const id = tp && (tp.id || tp.topicId);
    const active = !!(tp && (tp.active || tp.isActive));
    const name = (tp && (tp.name || tp.title)) || "Untitled";

    const row = document.createElement("div");
    row.style.cssText = [
      "display:flex",
      "align-items:center",
      "gap:8px",
      "width:100%",
      "padding:7px 12px 7px 16px",
      "cursor:pointer",
      "font-size:13px",
      "color:var(--navy,#1e293b)",
      "border-radius:0",
    ].join(";");
    row.onmouseover = () => (row.style.background = "rgba(0,0,0,.05)");
    row.onmouseout = () => (row.style.background = active ? "rgba(99,102,241,.07)" : "none");
    if (active) row.style.background = "rgba(99,102,241,.07)";

    const icon = document.createElement("span");
    icon.textContent = active ? "📍" : "💬";
    icon.style.cssText = "font-size:14px;flex-shrink:0;width:18px;text-align:center";
    row.appendChild(icon);

    const label = document.createElement("div");
    label.textContent = name;
    label.style.cssText = "flex:1;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
    row.appendChild(label);

    // Status indicator (wave / unread dot / nothing)
    row.appendChild(deps.statusBadge(id));

    // Hover actions: rename + delete (Boss v3: topics must support edit/remove)
    const actions = document.createElement("span");
    actions.style.cssText = "display:none;gap:2px;flex-shrink:0";
    const editBtn = document.createElement("button");
    editBtn.textContent = "✏️";
    editBtn.title = "Rename";
    editBtn.style.cssText = "border:none;background:none;cursor:pointer;font-size:12px;padding:2px";
    editBtn.onclick = (e) => { e.stopPropagation(); deps.renameTopic(id, name, label); };
    const delBtn = document.createElement("button");
    delBtn.textContent = "🗑";
    delBtn.title = "Delete";
    delBtn.style.cssText = "border:none;background:none;cursor:pointer;font-size:12px;padding:2px";
    delBtn.onclick = (e) => { e.stopPropagation(); deps.deleteTopic(id, name, row); };
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    row.appendChild(actions);
    row.onmouseover = () => { actions.style.display = "inline-flex"; };
    row.addEventListener("mouseleave", () => { actions.style.display = "none"; });

    row.onclick = () => {
      if (window.TopicSidebar && typeof window.TopicSidebar.switchTo === "function") {
        window.TopicSidebar.switchTo(id);
      } else {
        window.electronAPI.invoke("topic:switch", id).catch((err) => {
          console.error("hamburgerMenu topic switch error:", err);
        });
      }
      deps.hide();
    };
    return row;
  }

  function renameTopic(id, currentName, labelEl, render) {
    const input = document.createElement("input");
    input.type = "text";
    input.value = currentName;
    input.style.cssText = [
      "flex:1", "min-width:0", "font-size:13px", "font-weight:600",
      "padding:2px 6px", "border:1px solid #c7d2fe", "border-radius:6px",
      "outline:none", "font-family:inherit",
    ].join(";");
    labelEl.replaceWith(input);
    input.focus();
    input.select();
    const commit = async () => {
      const nn = input.value.trim();
      if (nn && nn !== currentName) {
        try { await window.electronAPI.invoke("topic:rename", id, nn); } catch (e) {
          // best-effort rename: a failed topic:rename is non-fatal (list re-renders with the
          // old name), but the lost edit must be visible — not silently swallowed.
          console.warn("[HMTopicActions] topic:rename failed — rename discarded, keeping old name (best-effort, non-fatal)", e && e.message ? e.message : e);
        }
      }
      // #321: a refused delete used to look identical to a successful one — the row
      // reappeared after render() with no warning. Say so instead of silently re-rendering.
      if (!delRes || delRes.success !== true) {
        console.warn("[HMTopicActions] topic:delete refused — topic not deleted:", (delRes && delRes.error) || "unknown");
      }
      render();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      if (e.key === "Escape") { e.preventDefault(); render(); }
    });
    input.addEventListener("blur", commit);
  }

  function deleteTopic(id, name, rowEl, render) {
    const confirmBar = document.createElement("div");
    confirmBar.style.cssText = [
      "display:flex", "align-items:center", "gap:8px",
      "padding:8px 16px", "font-size:12px", "background:#fef2f2",
      "border-top:1px solid #fecaca", "border-bottom:1px solid #fecaca",
      "color:#991b1b", "flex-shrink:0",
    ].join(";");
    const msg = document.createElement("span");
    msg.textContent = "Delete「" + name + "」?";
    msg.style.cssText = "flex:1";
    const yes = document.createElement("button");
    yes.textContent = "Delete";
    yes.style.cssText = "background:#dc2626;color:#fff;border:none;border-radius:6px;padding:4px 10px;font-size:11px;font-weight:700;cursor:pointer";
    const no = document.createElement("button");
    no.textContent = "Cancel";
    no.style.cssText = "background:none;border:1px solid #fca5a5;color:#991b1b;border-radius:6px;padding:4px 10px;font-size:11px;cursor:pointer";
    yes.onclick = async (e) => {
      e.stopPropagation();
      let delRes = null;
      try { delRes = await window.electronAPI.invoke("topic:delete", id); } catch (e) {
        // best-effort delete: a failed topic:delete is non-fatal (re-render restores the
        // topic row), but the failed deletion must be visible — not silently swallowed.
        console.warn("[HMTopicActions] topic:delete failed — topic not deleted, row restored (best-effort, non-fatal)", e && e.message ? e.message : e);
      }
      render();
    };
    no.onclick = (e) => { e.stopPropagation(); confirmBar.remove(); rowEl.style.display = ""; };
    confirmBar.appendChild(msg); confirmBar.appendChild(no); confirmBar.appendChild(yes);
    rowEl.style.display = "none";
    rowEl.parentNode.insertBefore(confirmBar, rowEl);
  }

  window.HMTopicActions = { loadTopics, topicItem, renameTopic, deleteTopic };
})();
