/**
 * [2026-11-22 launch] LOOSE MARKDOWN TABLES.
 *
 * Measured live on the launch journeys: two of four lanes (deepseek-flash on
 * QAFlash and markgor-abl on May) answered a table request as ONE line —
 *
 *   OK | Fruit | Colour | Price | |---|---| | Apple | red | $2.99 | ...
 *
 * A markdown renderer cannot turn that into a <table>: the separator row must sit
 * on its own line, so the user reads raw pipe soup. The renderer is not at fault
 * and the model is not wrong about the content — the transport is.
 *
 * This module reflows a single-line table into real block form. It is deliberately
 * conservative: without an unambiguous separator group (>=2 columns) and rows that
 * divide evenly by the column count, the text is returned untouched.
 */

const SEP_CELL = /^:?-{2,}:?$/;

function parseOneLineTable(line) {
  if (typeof line !== "string" || line.indexOf("|") < 0) return null;

  // Cells with offsets, keeping only the ones that carry content: in the
  // one-line form rows are delimited by an extra "| |", so empties are artifacts.
  const cells = [];
  let start = 0;
  for (let i = 0; i <= line.length; i++) {
    if (i === line.length || line[i] === "|") {
      const raw = line.slice(start, i);
      if (raw.trim() !== "") cells.push({ text: raw.trim(), start, end: i });
      start = i + 1;
    }
  }
  if (cells.length < 4) return null;

  let sepStart = -1;
  let sepLen = 0;
  for (let i = 0; i < cells.length; i++) {
    if (SEP_CELL.test(cells[i].text)) {
      if (sepStart === -1) sepStart = i;
      sepLen++;
    } else if (sepStart !== -1) break;
  }
  if (sepStart < 1 || sepLen < 2) return null;

  const headerStart = sepStart - sepLen; // header has the same column count as the separator
  if (headerStart < 0) return null;
  const header = cells.slice(headerStart, sepStart).map((c) => c.text);
  if (header.length !== sepLen || header.some((h) => SEP_CELL.test(h))) return null;

  const body = cells.slice(sepStart + sepLen).map((c) => c.text);
  if (body.length === 0 || body.length % sepLen !== 0) return null;

  const rows = [];
  for (let i = 0; i < body.length; i += sepLen) rows.push(body.slice(i, i + sepLen));

  const prose = line.slice(0, cells[headerStart].start).replace(/[\s|]+$/, "");
  const fmt = (arr) => `| ${arr.join(" | ")} |`;
  const block = [fmt(header), `|${" --- |".repeat(sepLen)}`, ...rows.map(fmt)].join("\n");
  return { prose, block };
}

/**
 * Reflow every line that holds a whole table inline.
 * @param {string} text
 * @returns {string} text with any loose table moved onto its own lines
 */
function reflowLooseTables(text) {
  if (typeof text !== "string") return text;
  const src = text;
  if (!src || src.length < 40) return src;
  if (src.indexOf("|") < 0 || !/-{2,}/.test(src)) return src;

  const lines = src.split("\n");
  let changed = false;
  const out = lines.map((line) => {
    if (line.indexOf("|") < 0) return line;
    const dashCells = line.match(/:?-{2,}:?/g);
    if (!dashCells || dashCells.length < 2) return line;
    const parsed = parseOneLineTable(line);
    if (!parsed) return line;
    changed = true;
    return parsed.prose ? `${parsed.prose}\n\n${parsed.block}` : parsed.block;
  });
  return changed ? out.join("\n") : src;
}

module.exports = { reflowLooseTables, parseOneLineTable };
