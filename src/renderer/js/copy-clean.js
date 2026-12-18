/* ─────────────────────────────────────────────────────────────
 * copy-clean.js — Clean clipboard when copying AI messages
 * Fixes: pasting into Google Docs / Word shows weird fonts,
 * huge spacing, odd colors (bubble CSS leaking via clipboard).
 *
 * How: intercept 'copy' → rebuild selection as clean HTML
 * (structural tags only: h1-h6, p, ul/ol/li, table, b/strong,
 * i/em, code, pre, a, br) with ZERO inline styles / classes.
 * Google Docs then applies its own default (normal) typography.
 *
 * Byte-exact rule (2026-11-23): when the user copies a WHOLE code
 * block, text/plain must be byte-identical to the DOM bytes.
 * Blink's Range→string serialization (sel.toString()) drops the
 * trailing newline at block boundaries, which silently corrupts
 * pasted code (missing final newline). For full-block selections
 * we therefore read the bytes straight from the DOM.
 * ───────────────────────────────────────────────────────────── */
(function () {
  "use strict";

  // Tags we KEEP (structure + basic semantics). Everything else → unwrap.
  var KEEP = new Set([
    "P",
    "BR",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "UL",
    "OL",
    "LI",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
    "TD",
    "TH",
    "B",
    "STRONG",
    "I",
    "EM",
    "U",
    "CODE",
    "PRE",
    "BLOCKQUOTE",
    "A",
    "HR",
    "SPAN",
  ]);

  // Block-level tags that imply a paragraph break after unwrap,
  // so pasted text doesn't collapse into one long line.
  var BLOCK = new Set([
    "DIV",
    "SECTION",
    "ARTICLE",
    "P",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "UL",
    "OL",
    "LI",
    "TABLE",
    "TR",
    "BLOCKQUOTE",
    "PRE",
    "HR",
    "HEADER",
    "FOOTER",
  ]);

  function cleanNode(node, out) {
    if (node.nodeType === 3) {
      // text
      out.push({ t: node.nodeValue });
      return;
    }
    if (node.nodeType !== 1) return; // comments etc → drop

    var tag = node.tagName;

    // Drop non-content elements entirely
    if (
      tag === "SCRIPT" ||
      tag === "STYLE" ||
      tag === "BUTTON" ||
      tag === "SVG" ||
      tag === "IMG" ||
      tag === "VIDEO" ||
      tag === "AUDIO" ||
      (node.classList &&
        (node.classList.contains("message-meta") ||
          node.classList.contains("msg-actions") ||
          node.classList.contains("bubble-time")))
    ) {
      return;
    }

    var keep = KEEP.has(tag);
    var outTag = keep ? tag : null;

    if (outTag) out.push({ open: outTag });
    for (var i = 0; i < node.childNodes.length; i++) {
      cleanNode(node.childNodes[i], out);
    }
    // If we unwrapped a block element, add a line break so paragraphs survive
    if (!keep && BLOCK.has(tag)) out.push({ br: true });
    if (outTag) out.push({ close: outTag });
  }

  // Byte-exact plain text for full code-block selections.
  // Conservative: only engages when the selection exactly spans a <code>
  // element AND the sole difference from sel.toString() is the trailing
  // newline(s) that Range serialization drops. Any partial selection or
  // other mismatch keeps the old behaviour (sel.toString()).
  function byteExactPlainText(sel) {
    try {
      if (sel.rangeCount === 1) {
        var r = sel.getRangeAt(0);
        var anc = r.commonAncestorContainer;
        var el = anc && anc.nodeType === 1 ? anc : anc ? anc.parentElement : null;
        if (el && el.tagName === "CODE") {
          var selStr = sel.toString();
          var domStr = el.textContent;
          if (domStr.replace(/\n+$/, "") === selStr.replace(/\n+$/, "")) {
            return domStr; // byte-exact, trailing newline preserved
          }
        }
      }
    } catch (e2) {
      if (typeof window !== "undefined" && typeof window.yoyWarnOnce === "function")
        window.yoyWarnOnce("copy-clean:selection", e2);
      /* fall through to legacy behaviour */
    }
    return sel.toString();
  }

  function buildCleanHtml(selection) {
    var frag = selection.getRangeAt(0).cloneContents();
    var container = document.createElement("div");
    container.appendChild(frag);
    var parts = [];
    cleanNode(container, parts);
    // Run: emit HTML, skipping empty <span> wrappers and duplicate <br>
    var html = "";
    var lastWasBr = false;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.t !== undefined) {
        html += escapeHtml(p.t);
        lastWasBr = false;
      } else if (p.open) {
        if (p.open === "SPAN") continue; // span adds nothing; keep contents
        html += "<" + p.open.toLowerCase() + ">";
        lastWasBr = false;
      } else if (p.close) {
        if (p.close === "SPAN") continue;
        html += "</" + p.close.toLowerCase() + ">";
      } else if (p.br) {
        if (!lastWasBr) html += "<br>";
        lastWasBr = true;
      }
    }
    return html;
  }

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  document.addEventListener(
    "copy",
    function (e) {
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

      // Only clean copies that start inside a chat message bubble
      var anchor = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      if (!anchor || !anchor.closest(".message-content, .bubble-content, .text, .message-bubble, .chat-message")) {
        return; // copying from settings/inputs → leave native behaviour
      }

      try {
        var cleanHtml = buildCleanHtml(sel);
        var cleanText = byteExactPlainText(sel);
        if (e.clipboardData) {
          e.clipboardData.setData("text/plain", cleanText);
          e.clipboardData.setData("text/html", cleanHtml);
          e.preventDefault();
        }
      } catch (err) {
        // Never break native copy on failure — silently fall back
        console.warn("[copy-clean] fell back to native copy:", err && err.message);
      }
    },
    true,
  ); // capture phase — beat any other handlers
})();
