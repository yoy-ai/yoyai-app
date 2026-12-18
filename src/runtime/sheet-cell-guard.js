"use strict";

/**
 * sheet-cell-guard.js — D35-F001 spreadsheet formula-injection guard.
 *
 * WHY THIS EXISTS
 * ---------------
 * OOXML spreadsheets have no "this is text" flag on a cell value beyond the
 * value's leading character: both openpyxl and Excel treat ANY string whose
 * first character is "=" as a **live formula** and serialise it as an <f>
 * node (confirmed empirically: openpyxl 3.1.5 stores "=HYPERLINK(...)" with
 * data_type 'f'). Cell content reaching the spreadsheet generators originates
 * from untrusted data (web pages, uploaded files, user paste), so a single
 * crafted value becomes an *executable* formula inside the .xlsx YOY hands
 * back to the user — a delivered-artifact injection sink (OWASP: CSV/formula
 * injection).
 *
 * OBSERVED (not inferred):
 *   • openpyxl writes  "=…"  → data_type 'f'  → <f>…</f> in sheet XML  (SINK)
 *   • openpyxl writes  "+…" / "-…" / "@…"     → data_type 's'           (safe)
 *   → only a LEADING "=" creates a live formula in this (openpyxl) path.
 *
 * FIX STRATEGY
 *   Do not alter the user's text (fidelity matters — card acceptance requires
 *   表格數據正確 / 內容不截斷). Instead force the cell to be written as a
 *   string: after the value is assigned, set `cell.data_type = "s"`. openpyxl
 *   then emits <is><t>…</t></is> and the exact original text is preserved.
 *   (Order matters: re-assigning `cell.value` re-infers the formula type, so
 *   the data_type override MUST come after the final value assignment.)
 */

/**
 * True when a value would be interpreted as a live formula by openpyxl/Excel.
 * @param {*} value
 * @returns {boolean}
 */
function isFormulaInjectionValue(value) {
  return typeof value === "string" && value.length > 0 && value[0] === "=";
}

/**
 * Python helper injected into generated scripts. Call it immediately AFTER a
 * cell receives its value; it re-tags "="-leading strings as text so openpyxl
 * writes <is><t> instead of a live <f> formula node.
 *
 * @type {string}
 */
const SAFE_CELL_PY = `def _yoy_safe_cell(cell, value):
    # D35-F001: untrusted text must never become a live spreadsheet formula.
    # Order matters: data_type must be forced AFTER the value assignment.
    if isinstance(value, str) and value[:1] == "=":
        cell.data_type = "s"
    return cell`;

module.exports = {
  isFormulaInjectionValue,
  SAFE_CELL_PY,
};
