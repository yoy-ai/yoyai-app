// creative-python-sheet-family.js — read / update / create spreadsheet family
// Extracted verbatim from creative-python-tools.js (AME C514).
// Same-directory extraction — all relative requires resolve identically.
// Applied from within applyCreativePythonTools (caller surface unchanged).
// Methods: _readSpreadsheet / _updateSpreadsheet / _createSpreadsheet

// ── [AME 2026-11-09] bounded warn-once for the fail-open paths below ──
// These paths must never throw, but a bare `catch (_) {}` hid a real
// ReferenceError here for 4 days (see create_spreadsheet dedup ordering).
// Warn once per site+code so a permanently broken dependency cannot flood the log.
const _os = require("os");
const _SHEET_WARN_CAP = 8;
const _sheetWarnSeen = new Set();
function _sheetWarnOnce(site, err) {
  const code = (err && (err.code || err.name)) || "ERR";
  const key = site + ":" + code;
  if (_sheetWarnSeen.has(key) || _sheetWarnSeen.size >= _SHEET_WARN_CAP) return;
  _sheetWarnSeen.add(key);
  // code/class only — it says which call died; messages here are routinely
  // generic and can carry user paths.
  console.warn(`[spreadsheet] ${site} failed (${code}) — continuing, creation unaffected`);
}
// One owner for the "unexpected throw → tool error envelope" shape (3 copies).
const _sheetErr = (what, e) => ({ success: false, error: what + " error: " + e.message });

// ── [2026-11-17 debt 5.0] ONE owner for every fs call in this file ──────────
// The three non-literal fs sites below all take a caller-supplied (or
// script-echoed) path. Containment is decided here, once — resolve + normalise +
// allowed-root check through src/security/safe-path.js, the repo's single path
// owner — and every fs call in this module goes through _sheetExists /
// _sheetMkdirp instead of touching `fs` directly.
//
const _p = require("path");
const { checkWithin, resolveWithin } = require("../security/safe-path.js");
const boundary = require("../runtime/util/boundary-fs");
const _SHEET_ROOTS = [
  _p.resolve(process.cwd()),
  _p.resolve(_os.homedir()),
  _p.resolve(_os.tmpdir()),
  _p.resolve("/Volumes"),
];

/** Resolve one caller path and prove it lands inside an allowed root. Throws. */
function _sheetPath(raw, label) {
  const candidate = _p.isAbsolute(String(raw)) ? String(raw) : _p.resolve(process.cwd(), String(raw));
  const root = _SHEET_ROOTS.find((r) => checkWithin(r, candidate, { allowAbsolute: true }));
  if (!root) {
    throw new Error(`spreadsheet: ${label} is outside the allowed roots (home, tmp, cwd, /Volumes)`);
  }
  return resolveWithin(root, candidate, { allowAbsolute: true, label });
}

/** Existence probe — fail-closed: an out-of-root path answers "no", never throws. */
function _sheetExists(raw) {
  try {
    return boundary.exists(_sheetPath(raw, "exists probe"));
  } catch (_) {
    return false;
  }
}

/** Recursive mkdir through the same owner. Throws on an out-of-root target. */
function _sheetMkdirp(dir) {
  boundary.mkdirp(_sheetPath(dir, "mkdir target"));
}

/** The workbook sheet a call refers to — named one, else the first. */
function _sheetOf(workbook, sheetName) {
  return sheetName ? workbook.Sheets[sheetName] : workbook.Sheets[workbook.SheetNames[0]];
}

/** One applier per update action. Returns an error envelope, or null on success. */
function _applyUpdateAction(XLSX, workbook, action, args) {
  if (action === "add_sheet") {
    const ws = XLSX.utils.aoa_to_sheet([args.headers || []]);
    XLSX.utils.book_append_sheet(workbook, ws, args.new_sheet_name || "Sheet" + (workbook.SheetNames.length + 1));
    return null;
  }
  if (action === "add_rows") {
    if (!Array.isArray(args.rows)) return { success: false, error: "rows array is required for add_rows" };
    const sheet = _sheetOf(workbook, args.sheet);
    if (!sheet) return { success: false, error: "Sheet not found" };
    const combined = [...XLSX.utils.sheet_to_json(sheet, { header: 1 }), ...args.rows];
    const newSheet = XLSX.utils.aoa_to_sheet(combined);
    if (args.sheet) {
      delete workbook.Sheets[args.sheet];
      workbook.Sheets[args.sheet] = newSheet;
    } else {
      workbook.Sheets[workbook.SheetNames[0]] = newSheet;
    }
    return null;
  }
  if (action === "update_cells") {
    if (!Array.isArray(args.cells)) return { success: false, error: "cells array is required for update_cells" };
    const sheet = _sheetOf(workbook, args.sheet);
    if (!sheet) return { success: false, error: "Sheet not found" };
    for (const cell of args.cells) {
      const ref = cell.ref || null;
      if (ref) {
        sheet[ref] = {
          t: typeof cell.value === "number" ? "n" : typeof cell.value === "boolean" ? "b" : "s",
          v: cell.value,
        };
      }
    }
    return null;
  }
  return { success: false, error: "Unknown action: " + action + ". Use: update_cells|add_rows|add_sheet" };
}

// One owner for the fail-open module loads: optional runtime module → inline
// equivalent, reported once. Two copy-pasted copies is how the TDZ bug survived
// a fix to the other copy.
function _loadOrFallback(site, load, pick, fallback) {
  try {
    return pick(load());
  } catch (e) {
    _sheetWarnOnce(site, e);
    return fallback;
  }
}

const _safeStem = _loadOrFallback(
  "sheet.filename-safe-load",
  () => require("../runtime/filename-safe"),
  (m) => m.safeStem,
  (n, f) => String(n || f || "file"),
);
// D35-F001 — fail-closed: without sheet-cell-guard we still inject an equivalent.
const SAFE_CELL_PY = _loadOrFallback(
  "sheet.cell-guard-load",
  () => require("../runtime/sheet-cell-guard"),
  (m) => m.SAFE_CELL_PY,
  'def _yoy_safe_cell(cell, value):\n    if isinstance(value, str) and value[:1] == "=":\n        cell.data_type = "s"\n    return cell',
);

function applyCreativePythonSheetFamily(ToolExecutor, deps = {}) {
  // ── read_spreadsheet (xlsx library) ──────────────────────────
  ToolExecutor.prototype._readSpreadsheet = async (args) => {
    try {
      const XLSX = require("xlsx");
      const { file_path, sheet: sheetName, range, max_rows } = args || {};
      if (!file_path) return { success: false, error: "file_path is required" };

      const workbook = XLSX.readFile(file_path);
      const sheet = sheetName ? workbook.Sheets[sheetName] : workbook.Sheets[workbook.SheetNames[0]];
      if (!sheet)
        return {
          success: false,
          error: "Sheet not found. Available: " + workbook.SheetNames.join(", "),
        };

      const opts = {};
      if (range) opts.range = range;
      if (max_rows) opts.blankrows = false;

      const data = XLSX.utils.sheet_to_json(sheet, { header: 1, ...opts });
      const headers = data[0] || [];
      const rows = data.slice(1, max_rows ? max_rows + 1 : undefined);

      return {
        success: true,
        headers,
        rows,
        total_rows: rows.length,
        sheet_names: workbook.SheetNames,
      };
    } catch (e) {
      return _sheetErr("read_spreadsheet", e);
    }
  };

  // ── update_spreadsheet (xlsx library) ─────────────────────────
  ToolExecutor.prototype._updateSpreadsheet = async (args) => {
    try {
      const XLSX = require("xlsx");
      const { file_path, action, sheet: sheetName } = args || {};
      if (!file_path) return { success: false, error: "file_path is required" };
      if (!action)
        return {
          success: false,
          error: "action is required (update_cells|add_rows|add_sheet)",
        };

      let _safePath;
      try {
        _safePath = _sheetPath(file_path, "file_path");
      } catch (pathErr) {
        return { success: false, error: "update_spreadsheet blocked: " + pathErr.message };
      }

      let workbook;
      const _fileExisted = _sheetExists(file_path);
      if (_fileExisted) {
        try {
          workbook = XLSX.readFile(_safePath);
        } catch (readErr) {
          // SAFETY: file exists but cannot be read — writing a fresh blank workbook
          // would silently DESTROY the user's spreadsheet. Block instead.
          return {
            success: false,
            error:
              "update_spreadsheet blocked: file exists but could not be read (" +
              readErr.message +
              "). No changes were made to avoid wiping the existing spreadsheet.",
          };
        }
      } else {
        workbook = XLSX.utils.book_new();
      }

      const actionErr = _applyUpdateAction(XLSX, workbook, action, args);
      if (actionErr) return actionErr;

      // SAFETY: timestamped backup before overwriting an existing spreadsheet
      if (_fileExisted) {
        try {
          const _bakPath = _safePath + "." + Date.now() + ".safebak";
          boundary.copy(_safePath, _bakPath);
        } catch (bakErr) {
          return { success: false, error: "update_spreadsheet backup failed, write aborted: " + bakErr.message };
        }
      }
      XLSX.writeFile(workbook, _safePath);
      return {
        success: true,
        file_path: _safePath,
        sheets: workbook.SheetNames,
        backup: _fileExisted ? "created" : "n/a",
      };
    } catch (e) {
      return _sheetErr("update_spreadsheet", e);
    }
  };

  // ── create_spreadsheet (openpyxl) ─────────────────────────────
  ToolExecutor.prototype._createSpreadsheet = async function (args) {
    const { title, sheets = [], output_path } = args || {};
    if (!title || !sheets.length)
      return {
        success: false,
        error: "title and at least one sheet are required.",
      };

    const p = require("path");
    const os = require("os");
    const outDir = this._downloadsDir();
    const _cleanTitle =
      title && title.length > 2 && !/^(created?|spreadsheet|untitled|new?|file|xlsx|data|output)$/i.test(title.trim())
        ? title.trim()
        : "YOY-Spreadsheet-" + Date.now();

    const safeName = _safeStem(_cleanTitle, "YOY-Report-" + Date.now());
    const outFile = output_path
      ? (() => {
          const r = p.resolve(output_path.replace(/^~(?=$|[/\\])/, os.homedir()));
          return r.toLowerCase().endsWith(".xlsx") ? r : r + ".xlsx";
        })()
      : p.join(outDir, `${safeName}.xlsx`);

    // ── [2026-11-05 G2] Deliverable dedup — same pre-flight gate as create_document ──
    // [AME 2026-11-09] This block used to run BEFORE `outFile` was initialised
    // (const TDZ) — every single call threw ReferenceError and the bare catch ate
    // it, so spreadsheet dedup had been dead since 2026-11-05. Ordering fixed:
    // resolve the target path first, then ask the manifest. mkdir stays below so a
    // reuse hit never creates a directory.
    if (args?.dedup !== false) {
      try {
        const { check: _dedupCheck } = require("../runtime/deliverable-manifest.js");
        // outPath only when the caller asked for a specific file: manifest treats a
        // DIFFERENT outPath as "wants a distinct artifact" (D35-F002) and allows it,
        // so passing the default downloads path would disable reuse entirely.
        // Same contract as create_presentation.
        const gate = _dedupCheck({ title: _cleanTitle, outPath: output_path ? outFile : undefined });
        if (gate.action === "reuse") {
          return {
            success: true,
            deduped: true,
            reused: true,
            path: gate.existingPath,
            message: `📊 ${gate.message}`,
            attachments: [],
          };
        }
      } catch (dedupErr) {
        _sheetWarnOnce("create_spreadsheet.dedup-check", dedupErr);
      }
    }

    if (output_path) _sheetMkdirp(p.dirname(outFile));

    const script = `
import sys, json
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

title_text = ${JSON.stringify(title)}
sheets_data = json.loads(${JSON.stringify(JSON.stringify(sheets))})
out_file = ${JSON.stringify(outFile)}

wb = Workbook()
# Remove default sheet
wb.remove(wb.active)

# YOY styles
header_font = Font(name="Calibri", bold=True, color="FFFFFF", size=11)
header_fill = PatternFill(start_color="1B3A5C", end_color="1B3A5C", fill_type="solid")
data_font = Font(name="Calibri", size=10, color="333333")
alt_fill = PatternFill(start_color="F9FAFB", end_color="F9FAFB", fill_type="solid")
thin_border = Border(
    left=Side(style="thin", color="D0D0D0"),
    right=Side(style="thin", color="D0D0D0"),
    top=Side(style="thin", color="D0D0D0"),
    bottom=Side(style="thin", color="D0D0D0"),
)

${SAFE_CELL_PY}

for sheet_info in sheets_data:
    name = sheet_info.get("name", "Sheet")
    headers = sheet_info.get("headers", [])
    rows = sheet_info.get("rows", [])
    col_widths = sheet_info.get("column_widths", [])

    ws = wb.create_sheet(title=name)

    # Headers
    for col_idx, header in enumerate(headers, 1):
        cell = ws.cell(row=1, column=col_idx, value=header)
        _yoy_safe_cell(cell, header)
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = thin_border

    # Data rows
    for row_idx, row_data in enumerate(rows, 2):
        for col_idx, value in enumerate(row_data, 1):
            cell = ws.cell(row=row_idx, column=col_idx, value=value)
            _yoy_safe_cell(cell, value)
            cell.font = data_font
            cell.border = thin_border
            cell.alignment = Alignment(vertical="center")
            if row_idx % 2 == 0:
                cell.fill = alt_fill
            # Auto-detect number formatting
            if isinstance(value, (int, float)):
                cell.alignment = Alignment(horizontal="right", vertical="center")

    # Column widths
    if col_widths:
        for col_idx, width in enumerate(col_widths, 1):
            ws.column_dimensions[get_column_letter(col_idx)].width = width
    else:
        # Auto-width based on content
        for col_idx in range(1, len(headers) + 1):
            max_len = len(str(headers[col_idx - 1]))
            for row in rows:
                if col_idx - 1 < len(row):
                    max_len = max(max_len, len(str(row[col_idx - 1])))
            ws.column_dimensions[get_column_letter(col_idx)].width = min(max_len + 3, 40)

    # Freeze header row
    ws.freeze_panes = "A2"
    # Auto-filter
    if headers:
        ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{len(rows) + 1}"

wb.save(out_file)
print("OK:" + out_file)
`;

    try {
      // [P3-169] run on the interpreter that can import `openpyxl`
      const res = await this._runPythonFile(script, 30000, "openpyxl");
      if (!res.ok) {
        const errMsg = (res.error || res.output || "").trim();
        return {
          success: false,
          error: `Spreadsheet creation failed: ${errMsg || "Unknown error"}`,
        };
      }
      const output = (res.output || "").trim();
      if (!output.startsWith("OK:"))
        return {
          success: false,
          error: `Spreadsheet creation failed: ${output}`,
        };
      const filePath = output.replace("OK:", "").trim();
      if (!_sheetExists(filePath))
        return {
          success: false,
          error: `Spreadsheet file not created at: ${filePath}`,
        };
      // [2026-11-05 G2] record for cross-session deliverable dedup
      try {
        const { record: _dedupRecord } = require("../runtime/deliverable-manifest.js");
        _dedupRecord({ title: _cleanTitle, filePath, source: "create_spreadsheet" });
      } catch (recordErr) {
        // A dropped record means this file is invisible to dedup forever — say so.
        _sheetWarnOnce("create_spreadsheet.dedup-record", recordErr);
      }
      await this._notifyFileSaved(filePath, p.basename(filePath));
      return {
        success: true,
        path: filePath,
        verified: true,
        outcome: "saved",
        message: `📊 Spreadsheet saved → ${p.basename(filePath)} (${sheets.length} sheets)`,
        attachments: [
          {
            type: "file",
            path: filePath,
            name: p.basename(filePath),
            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          },
        ],
      };
    } catch (e) {
      return _sheetErr("create_spreadsheet", e);
    }
  };
}

module.exports = { applyCreativePythonSheetFamily };
