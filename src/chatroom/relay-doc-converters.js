/**
 * relay-doc-converters.js — document -> rich-card converter family (extracted C637 from relay-utils.js)
 *
 * Contains:
 * - _esc() — HTML escaper
 * - _docxXmlToCard() — DOCX XML -> card converter
 * - _xlsxZipToCard() — XLSX zip -> card converter
 * - _csvToCard() — CSV -> card converter
 *
 * Seam: host relay-utils.js re-exports all four; all legacy consumers
 * (relay.js destructure, _extractRichCard internal calls) unchanged.
 */

function _esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Single owner for the relay-card table shell (XLSX + CSV both inlined it). */
function _rowsToTable(rows) {
  const body = rows
    .map((row, i) => {
      const tag = i === 0 ? "th" : "td";
      return "<tr>" + row.map((c) => `<${tag}>${_esc(c)}</${tag}>`).join("") + "</tr>";
    })
    .join("");
  return `<table class="rc-table"><tbody>${body}</tbody></table>`;
}

/** Single owner for the XLSX sharedStrings walk (was inlined 3 levels deep). */
function _readSharedStrings(zip) {
  const sharedStrs = [];
  const ssBuf = zip["xl/sharedStrings.xml"];
  if (!ssBuf) return sharedStrs;
  const ssXml = Buffer.from(ssBuf).toString("utf8");
  const siRx = /<si>([\s\S]*?)<\/si>/g;
  let sm;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((sm = siRx.exec(ssXml)) !== null) {
    const parts = [];
    const tRx = /<t[^>]*>([^<]*)<\/t>/g;
    let tm;
    // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
    while ((tm = tRx.exec(sm[1])) !== null) parts.push(tm[1]);
    sharedStrs.push(parts.join(""));
  }
  return sharedStrs;
}

function _docxXmlToCard(xml) {
  const blocks = [];
  const paraRx = /<w:p[ >]([\s\S]*?)<\/w:p>/g;
  let pm;
  // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
  while ((pm = paraRx.exec(xml)) !== null) {
    const pXml = pm[1];
    const styleM = /<w:pStyle w:val="([^"]+)"/.exec(pXml);
    const style = (styleM ? styleM[1] : "").toLowerCase();
    const runRx = /<w:r[ >]([\s\S]*?)<\/w:r>/g;
    let rm,
      paraText = "",
      paraHtml = "";
    // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
    while ((rm = runRx.exec(pXml)) !== null) {
      const rXml = rm[1];
      const bold = /<w:b\/>|<w:b>|<w:b\s/.test(rXml) && !/<w:bCs\/>/.test(rXml.split("<w:b")[0] + "<END>");
      const italic = /<w:i\/>|<w:i>|<w:i\s/.test(rXml);
      const tm = /<w:t[^>]*>([\s\S]*?)<\/w:t>/.exec(rXml);
      if (!tm) continue;
      paraText += tm[1];
      let h = _esc(tm[1]);
      if (bold) h = `<strong>${h}</strong>`;
      if (italic) h = `<em>${h}</em>`;
      paraHtml += h;
    }
    if (!paraText.trim()) continue;
    let tag = "p";
    if (/heading[- ]?1/.test(style) || style === "title") tag = "h2";
    else if (/heading[- ]?2/.test(style)) tag = "h3";
    else if (/heading[- ]?3/.test(style)) tag = "h4";
    blocks.push(`<${tag}>${paraHtml}</${tag}>`);
  }
  const text = blocks.map((b) => b.replace(/<[^>]+>/g, "")).join("\n");
  return { text: text.slice(0, 20000), html: blocks.join(""), title: null };
}

function _xlsxZipToCard(zip) {
  try {
    const sharedStrs = _readSharedStrings(zip);
    // Find first sheet
    const sheetKey =
      Object.keys(zip).find((k) => /xl\/worksheets\/sheet\d+\.xml/.test(k)) || "xl/worksheets/sheet1.xml";
    const shBuf = zip[sheetKey];
    if (!shBuf) return null;
    const shXml = Buffer.from(shBuf).toString("utf8");
    const rows = [];
    const rowRx = /<row[^>]*>([\s\S]*?)<\/row>/g;
    let rowM;
    // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
    while ((rowM = rowRx.exec(shXml)) !== null && rows.length < 200) {
      const cells = [];
      // FIXED regex: old regex couldn't capture t= attr for openpyxl inlineStr XLSX
      const cellRx = /<c\s+r="([A-Z]+\d+)"([^>]*)>([\s\S]*?)<\/c>/g;
      let cm;
      // biome-ignore lint/suspicious/noAssignInExpressions: standard regex iteration idiom
      while ((cm = cellRx.exec(rowM[1])) !== null) {
        const _attrs = cm[2] || "";
        const _typeMatch = /\st="([^"]*)"/.exec(_attrs);
        const type = _typeMatch ? _typeMatch[1] : "";
        const vm = /<v>([^<]*)<\/v>/.exec(cm[3]);
        let val = vm ? vm[1] : "";
        if (type === "s") val = sharedStrs[parseInt(val, 10)] || val;
        if (type === "inlineStr" || type === "str") {
          const isT = /<t[^>]*>([^<]*)<\/t>/.exec(cm[3]);
          if (isT) val = isT[1];
        }
        cells.push(val);
      }
      if (cells.some((c) => c !== "")) rows.push(cells);
    }
    if (rows.length === 0) return null;
    const text = rows.map((r) => r.join("\t")).join("\n");
    return { text, html: _rowsToTable(rows), title: null };
  } catch (e) {
    return null;
  }
}

function _csvToCard(text) {
  const lines = text
    .split("\n")
    .filter((l) => l.trim())
    .slice(0, 200);
  if (lines.length === 0) return null;
  const rows = lines.map((l) => l.split(",").map((c) => c.trim().replace(/^"|"$/g, "")));
  return { text: lines.join("\n"), html: _rowsToTable(rows), title: null };
}

module.exports = { _esc, _docxXmlToCard, _xlsxZipToCard, _csvToCard };
