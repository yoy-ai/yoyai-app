/**
 * relay-md-html.js — Markdown -> HTML converter family (extracted C635 from relay-utils.js)
 *
 * Contains:
 * - _mdToHtml() — full markdown -> HTML for rich card preview
 *   (code blocks, tables, lists, blockquotes, headings, links, images, bold, italic, HR)
 *
 * Seam: host relay-utils.js re-exports _mdToHtml; all legacy consumers unchanged.
 */

const _e = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function _makeInlineFormatter(inlineCodes) {
  return (text) =>
    _e(text)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.+?)\*/g, "<em>$1</em>")
      .replace(/~~(.+?)~~/g, "<del>$1</del>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" style="color:#0066cc;text-decoration:none;">$1</a>')
      .replace(/!\[([^\\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" style="max-width:100%;border-radius:6px;">')
      .replace(/%%INLINE_(\d+)%%/g, (_, idx) => inlineCodes[parseInt(idx, 10)]);
}

function _protectCodeSpans(md) {
  const codeBlocks = [];
  let processed = md.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(
      `<pre style="background:#1e1e2e;color:#cdd6f4;padding:12px 16px;border-radius:8px;overflow-x:auto;font-size:13px;line-height:1.5;margin:8px 0;"><code>${_e(code.trimEnd())}</code></pre>`,
    );
    return `%%CODEBLOCK_${idx}%%`;
  });

  const inlineCodes = [];
  processed = processed.replace(/`([^`]+)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(
      `<code style="background:#f0f0f0;padding:2px 6px;border-radius:4px;font-size:13px;">${_e(code)}</code>`,
    );
    return `%%INLINE_${idx}%%`;
  });
  return { processed, codeBlocks, inlineCodes };
}

const _TABLE_ROW = /^\|.*\|$/;
const _TABLE_SEP = /^\|[\s-:|]+\|$/;

function _renderTable(lines, i, fmt) {
  const line = lines[i];
  if (i + 1 >= lines.length || !_TABLE_ROW.test(line.trim()) || !_TABLE_SEP.test(lines[i + 1].trim())) {
    return null;
  }
  const headerCells = line
    .trim()
    .split("|")
    .filter((c) => c.trim() !== "");
  const aligns = lines[i + 1]
    .trim()
    .split("|")
    .filter((c) => c.trim() !== "")
    .map((c) => {
      if (/^:-+:$/.test(c.trim())) return "center";
      if (/:-+$/.test(c.trim())) return "left";
      if (/^-+:/.test(c.trim())) return "right";
      return "left";
    });
  let tableHtml = `<table style="width:100%;border-collapse:collapse;margin:8px 0;font-size:14px;"><thead><tr>`;
  headerCells.forEach((c, ci) => {
    tableHtml += `<th style="padding:8px 12px;border:1px solid #ddd;background:#f5f5f5;text-align:${aligns[ci] || "left"};font-weight:600;">${fmt(c.trim())}</th>`;
  });
  tableHtml += `</tr></thead><tbody>`;
  let j = i + 2;
  while (j < lines.length && _TABLE_ROW.test(lines[j].trim())) {
    const cells = lines[j]
      .trim()
      .split("|")
      .filter((c) => c.trim() !== "");
    tableHtml += "<tr>";
    cells.forEach((c, ci) => {
      tableHtml += `<td style="padding:8px 12px;border:1px solid #ddd;text-align:${aligns[ci] || "left"};">${fmt(c.trim())}</td>`;
    });
    tableHtml += "</tr>";
    j++;
  }
  tableHtml += "</tbody></table>";
  return { html: tableHtml, next: j };
}

const _HEADINGS = [
  [/^#### (.+)/, 5, `<h5 style="font-size:14px;font-weight:600;margin:12px 0 4px;color:#333;">`, "</h5>"],
  [/^### (.+)/, 4, `<h4 style="font-size:15px;font-weight:600;margin:14px 0 6px;color:#222;">`, "</h4>"],
  [/^## (.+)/, 3, `<h3 style="font-size:17px;font-weight:700;margin:16px 0 8px;color:#111;">`, "</h3>"],
  [
    /^# (.+)/,
    2,
    `<h2 style="font-size:20px;font-weight:700;margin:18px 0 10px;color:#000;border-bottom:2px solid #eee;padding-bottom:6px;">`,
    "</h2>",
  ],
];

function _renderHeading(line, fmt) {
  for (const [re, cut, open, close] of _HEADINGS) {
    if (re.test(line)) return { html: `${open}${fmt(line.slice(cut))}${close}`, next: null };
  }
  return null;
}

function _renderHr(line) {
  if (/^---+$/.test(line.trim()) || /^\*\*\*+$/.test(line.trim())) {
    return { html: `<hr style="border:none;border-top:1px solid #ddd;margin:12px 0;">`, next: null };
  }
  return null;
}

function _renderQuote(lines, i, fmt) {
  if (!/^>\s/.test(lines[i])) return null;
  let quote = lines[i].slice(2);
  let j = i + 1;
  while (j < lines.length && /^>\s/.test(lines[j])) {
    quote += "\n" + lines[j].slice(2);
    j++;
  }
  return {
    html: `<blockquote style="border-left:4px solid #ddd;padding:8px 16px;margin:8px 0;color:#555;background:#fafafa;border-radius:4px;">${fmt(quote)}</blockquote>`,
    next: j,
  };
}

// One list walker, two configs (old ul/ol walkers were line-for-line duplicates).
const _LIST_KINDS = [
  [/^[-*]\s/, "ul"],
  [/^\d+\.\s/, "ol"],
];

function _renderList(lines, i, fmt) {
  const trimmed = lines[i].trim();
  const kind = _LIST_KINDS.find(([re]) => re.test(trimmed));
  if (!kind) return null;
  const [marker, tag] = kind;
  const items = [];
  let j = i;
  while (j < lines.length && marker.test(lines[j].trim())) {
    items.push(lines[j].trim().replace(marker, ""));
    j++;
  }
  return {
    html: `<${tag} style="margin:6px 0;padding-left:24px;">${items.map((it) => `<li style="margin:3px 0;">${fmt(it)}</li>`).join("")}</${tag}>`,
    next: j,
  };
}

function _mdToHtml(md) {
  const { processed, codeBlocks, inlineCodes } = _protectCodeSpans(md);
  const fmt = _makeInlineFormatter(inlineCodes);
  const lines = processed.split("\n");
  let html = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Multi-line blocks: each owner returns { html, next } or null to pass on.
    const block =
      _renderTable(lines, i, fmt) ??
      _renderHeading(line, fmt) ??
      _renderHr(line) ??
      _renderQuote(lines, i, fmt) ??
      _renderList(lines, i, fmt);
    if (block) {
      html += block.html;
      i = block.next === null ? i + 1 : block.next;
      continue;
    }

    // Single-line blocks: fenced-code placeholder, blank line, paragraph.
    if (/^%%CODEBLOCK_\d+%%$/.test(line.trim())) {
      html += line.trim().replace(/%%CODEBLOCK_(\d+)%%/, (_, idx) => codeBlocks[parseInt(idx, 10)]);
    } else if (line.trim() !== "") {
      html += `<p style="margin:4px 0;line-height:1.6;">${fmt(line)}</p>`;
    }
    i++;
  }

  // Restore any inline-code placeholders that survived block formatting.
  return html.replace(/%%INLINE_(\d+)%%/g, (_, idx) => inlineCodes[parseInt(idx, 10)]);
}
module.exports = { _mdToHtml };
