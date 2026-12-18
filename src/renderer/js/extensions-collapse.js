// ═══════════════════════════════════════════════════════
// EXTENSIONS TAB — collapsible sections + toolbar
// ═══════════════════════════════════════════════════════
// The Extensions panel stacks 6 sections + 11 native rows
// into one long scroll. This makes each section header
// click-to-collapse, WITHOUT touching source HTML structure:
// we wrap the siblings that follow each header into a
// container at runtime. Pure additive; degrades to the
// original expanded layout if anything is unexpected.
//
// AME-W25: adds a toolbar above the panel with:
//   • a filter box — type to narrow the whole tab (sections + rows)
//   • Expand-all / Collapse-all
// Also adds a "no match" hint. Toolbar is inline-styled so we
// do not touch main.css. All failures are non-fatal (try/catch).
(function () {
  "use strict";

  var sections = []; // { header, body, caret }

  function isHeader(el) {
    // Section headers are direct-child leaf <div>s with inline font-weight:700
    return el && el.tagName === "DIV" && el.children.length === 0 && el.style && el.style.fontWeight === "700";
  }

  function setCollapsed(sec, collapsed) {
    if (!sec || !sec.body) return;
    sec.body.style.display = collapsed ? "none" : "";
    if (sec.caret) sec.caret.textContent = collapsed ? "▸" : "▾";
    if (sec.header) sec.header.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }

  function expandAll() {
    sections.forEach(function (s) {
      setCollapsed(s, false);
    });
  }
  function collapseAll() {
    sections.forEach(function (s) {
      setCollapsed(s, true);
    });
  }

  // Filter the whole tab by text. q="" resets. Returns visible section count.
  function applyFilter(q) {
    q = (q || "").toLowerCase().trim();
    var visibleCount = 0;
    sections.forEach(function (sec) {
      var rows = Array.prototype.slice.call(sec.body.children);
      var headerMatch = q !== "" && sec.header.textContent.toLowerCase().indexOf(q) !== -1;
      var rowHits = 0;
      rows.forEach(function (row) {
        var hit = q === "" || headerMatch || row.textContent.toLowerCase().indexOf(q) !== -1;
        row.style.display = hit ? "" : "none";
        if (hit && q !== "") rowHits++;
      });
      var hasHit = q === "" || headerMatch || rowHits > 0;
      sec.header.style.display = hasHit ? "" : "none";
      if (!hasHit) {
        setCollapsed(sec, true); // hide non-matching section
      } else {
        setCollapsed(sec, false); // auto-expand so hits are visible
        if (q !== "") visibleCount++;
      }
    });
    var empty = document.getElementById("ext-filter-empty");
    if (empty) empty.style.display = q !== "" && visibleCount === 0 ? "block" : "none";
    return visibleCount;
  }

  function buildToolbar(panel) {
    try {
      var bar = document.createElement("div");
      bar.className = "ext-toolbar";
      bar.style.cssText = "display:flex;gap:8px;align-items:center;margin:8px 4px 12px";

      var input = document.createElement("input");
      input.type = "search";
      input.id = "ext-filter";
      input.placeholder = "Filter settings & sections…";
      input.setAttribute("aria-label", "Filter extensions settings");
      input.style.cssText =
        "flex:1;padding:8px 12px;border:1px solid var(--border);border-radius:9px;font-size:13px;font-family:inherit;box-sizing:border-box";
      input.addEventListener("input", function () {
        applyFilter(input.value);
      });

      var btn = document.createElement("button");
      btn.type = "button";
      btn.id = "ext-collapse-toggle";
      btn.textContent = "Collapse all";
      btn.style.cssText =
        "padding:8px 14px;border:1px solid var(--border-strong);border-radius:9px;background:var(--surface);color:var(--text-secondary);font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap";
      var allCollapsed = false;
      btn.addEventListener("click", function () {
        allCollapsed = !allCollapsed;
        if (allCollapsed) {
          collapseAll();
          btn.textContent = "Expand all";
        } else {
          expandAll();
          btn.textContent = "Collapse all";
        }
      });

      var empty = document.createElement("div");
      empty.id = "ext-filter-empty";
      empty.textContent = "No matching settings.";
      empty.style.cssText = "display:none;font-size:12px;color:var(--text-muted);padding:8px 6px";

      bar.appendChild(input);
      bar.appendChild(btn);
      panel.insertBefore(bar, panel.firstChild);
      panel.insertBefore(empty, bar.nextSibling);
    } catch (e) {
      /* toolbar is optional — never break the tab */
    }
  }

  function init() {
    var panel = document.getElementById("content-extensions");
    if (!panel) return;

    var children = Array.prototype.slice.call(panel.children);
    var headers = children.filter(isHeader);
    if (!headers.length) return;

    headers.forEach(function (header) {
      var start = children.indexOf(header) + 1;
      var end = children.length;
      foreachHeader: for (var j = start; j < children.length; j++) {
        if (isHeader(children[j])) {
          end = j;
          break foreachHeader;
        }
      }

      var body = document.createElement("div");
      body.className = "ext-collapse-body";
      var toMove = children.slice(start, end);
      if (!toMove.length) {
        return; // last empty header → leave as-is
      }
      panel.insertBefore(body, toMove[0]);
      toMove.forEach(function (n) {
        body.appendChild(n);
      });

      // Build the toggle caret + make header interactive
      header.classList.add("ext-collapse-header");
      header.setAttribute("role", "button");
      header.setAttribute("tabindex", "0");
      header.setAttribute("aria-expanded", "true");
      var caret = document.createElement("span");
      caret.className = "ext-collapse-caret";
      caret.setAttribute("aria-hidden", "true");
      caret.textContent = "▾";
      header.insertBefore(caret, header.firstChild);

      var sec = { header: header, body: body, caret: caret };
      sections.push(sec);

      function toggle() {
        var collapsed = body.style.display === "none";
        setCollapsed(sec, !collapsed);
      }
      header.addEventListener("click", toggle);
      header.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
    });

    // Toolbar last — sections fully built so filter knows every boundary.
    buildToolbar(panel);

    // Expose for tests / other modules (safe names, never collide).
    try {
      window.__YOY_EXT_EXPAND_ALL = expandAll;
      window.__YOY_EXT_COLLAPSE_ALL = collapseAll;
      window.__YOY_EXT_FILTER = applyFilter;
    } catch (e) {
      // expected — assignment to a frozen/hardened global in embedded webviews; hooks are optional sugar (panel already built); safe to skip
      console.warn("[renderer:extensions-collapse] QA hook exposure failed:", e?.message ? e.message : String(e).slice(0, 80));
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
