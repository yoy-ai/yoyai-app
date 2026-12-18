#!/usr/bin/env python3
"""
LibreOffice UNO Control Driver  (YOY app-control, cross-platform)

Why this exists
---------------
The old LibreOffice harness only exposed: open / open_file / convert_pdf /
check_installed. That is 4 shallow verbs -- enough to launch a file and make a
PDF, but nowhere near what real LibreOffice automation needs (Calc cells,
formulas, Writer text, Impress slides, save-as, formatting). This driver closes
that gap by talking to LibreOffice through its native UNO API.

Architecture
------------
1. Ensure a headless soffice listener exists on a private port with an isolated
   user profile (never disturbs a user's open LibreOffice window).
2. Attach to it via com.sun.star.bridge.UnoUrlResolver.
3. Execute exactly one JSON command.
4. Emit exactly one JSON result on stdout.

The soffice process is intentionally left running between calls so repeated
operations are fast (~0.4s) instead of paying a cold start each time.

Usage
-----
  python libreoffice-uno-driver.py <command.json>
  python libreoffice-uno-driver.py -            # read JSON from stdin

  {"cmd": "status"}
  {"cmd": "cells_set", "file": "C:/x.ods", "sheet": "Sheet1",
   "start": "A1", "values": [[1, 2], ["=SUM(A1:B1)", "hello"]]}

Every response: {"ok": true|false, ...}. Errors carry "error" and "stage".

Cross-platform
--------------
soffice binary and the bundled python are auto-detected for Windows, macOS and
Linux. Override with env LIBREOFFICE_SOFFICE / LIBREOFFICE_PYTHON.
"""

import json
import os
import re
import subprocess
import sys
import time


# --------------------------------------------------------------------------
# Core primitives (platform bootstrap, UNO helpers, file I/O, watchdog).
# Explicit imports: names starting with "_" are NOT re-exported by a star import.
# --------------------------------------------------------------------------
from libreoffice_uno_core import (
    PORT,
    PROFILE_DIR,
    SOFFICE,
    _IS_MAC,
    _IS_WIN,
    _arm_watchdog,
    _clear_lock,
    _colornum,
    _connect,
    _get_cell,
    _hard_shutdown,
    _load,
    _new,
    _prop,
    _purge_components,
    _save,
    _set_cell,
    _sheet,
    _to_url,
    doc_family,
    parse_ref,
    pick_filter,
)


CMDS = {}


def cmd(fn):
    CMDS[fn.__name__.replace("do_", "")] = fn
    return fn


@cmd
def do_status(ctx, desktop, args):
    doc_info = []
    for comp in desktop.Components:
        try:
            url = comp.getURL() or "(unsaved)"
        except Exception:
            url = "(unknown)"
        doc_info.append({"url": url, "family": doc_family(comp), "modified": bool(comp.isModified())})
    return {
        "ok": True,
        "soffice": SOFFICE,
        "port": PORT,
        "profile": PROFILE_DIR,
        "open_documents": doc_info,
        "platform": "win" if _IS_WIN else ("mac" if _IS_MAC else "linux"),
    }


@cmd
def do_ping(ctx, desktop, args):
    return {"ok": True, "pong": True}


@cmd
def do_open(ctx, desktop, args):
    """Open a file and keep it open. Hidden=False shows a real window."""
    path = args["file"]
    doc = _load(desktop, path, args.get("hidden", True), args.get("read_only", False))
    out = {"ok": True, "file": path, "family": doc_family(doc)}
    if args.get("save_as"):
        _save(doc, args["save_as"], out["family"])
        out["saved_as"] = args["save_as"]
    if args.get("close", True):
        doc.close(False)
        out["closed"] = True
    return out


@cmd
def do_create(ctx, desktop, args):
    """Create a new document; optionally populate + save it immediately."""
    hidden = args.get("hidden", True)
    doc = _new(desktop, args.get("kind", "calc"), hidden)
    fam = doc_family(doc)
    out = {"ok": True, "created": fam}
    if fam == "calc" and (args.get("values") or args.get("cells")):
        _apply_cells(doc, args)
        out["cells_written"] = True
    if fam == "writer" and args.get("text") is not None:
        doc.Text.setString(args["text"])
        out["text_written"] = True
    if args.get("save_as"):
        _save(doc, args["save_as"], fam)
        out["saved_as"] = args["save_as"]
    if args.get("close", True):
        doc.close(False)
        # a document that refuses to release its lock makes the NEXT load of the
        # same file deadlock -- force it out
        target = os.path.basename(args.get("save_as") or "")
        if target:
            _purge_components(desktop, target)
            _clear_lock(os.path.abspath(args["save_as"]))
    return out


def _apply_cells(doc, args):
    sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
    start = args.get("start") or "A1"
    c0, r0 = parse_ref(start)[:2]
    values = args.get("values") or []
    for ri, row in enumerate(values):
        if not isinstance(row, (list, tuple)):
            row = [row]
        for ci, val in enumerate(row):
            _set_cell(sheet.getCellByPosition(c0 + ci, r0 + ri), val)
    return {"start": start, "rows": len(values)}


@cmd
def do_cells_set(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        fam = doc_family(doc)
        if fam != "calc":
            raise RuntimeError("cells_set needs a spreadsheet, got %s" % fam)
        info = _apply_cells(doc, args)
        if args.get("save", True):
            _save(doc, args["file"], fam)
        return {"ok": True, **info, "saved": bool(args.get("save", True))}
    finally:
        doc.close(False)


@cmd
def do_cells_get(ctx, desktop, args):
    doc = _load(desktop, args["file"], True, read_only=True)
    try:
        sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
        ref = args.get("range") or "A1"
        parsed = parse_ref(ref)
        if len(parsed) == 2:
            c, r = parsed
            return {"ok": True, "range": ref, "cells": [[_get_cell(sheet.getCellByPosition(c, r))]]}
        c1, r1, c2, r2 = parsed
        rows = []
        for r in range(r1, r2 + 1):
            row = [_get_cell(sheet.getCellByPosition(c, r)) for c in range(c1, c2 + 1)]
            rows.append(row)
        return {"ok": True, "range": ref, "cells": rows}
    finally:
        doc.close(False)


@cmd
def do_sheet_list(ctx, desktop, args):
    doc = _load(desktop, args["file"], True, read_only=True)
    try:
        sheets = doc.Sheets
        out = []
        for i in range(sheets.Count):
            s = sheets.getByIndex(i)
            out.append({"index": i, "name": s.Name})
        return {"ok": True, "sheets": out, "active": doc.CurrentController.ActiveSheet.Name}
    finally:
        doc.close(False)


@cmd
def do_sheet_add(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        name = args.get("name") or "Sheet%d" % (doc.Sheets.Count + 1)
        doc.Sheets.insertNewByName(name, int(args.get("index", doc.Sheets.Count)))
        _save(doc, args["file"], "calc")
        return {"ok": True, "added": name, "count": doc.Sheets.Count}
    finally:
        doc.close(False)


@cmd
def do_sheet_delete(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        doc.Sheets.removeByName(args["name"])
        _save(doc, args["file"], "calc")
        return {"ok": True, "deleted": args["name"], "count": doc.Sheets.Count}
    finally:
        doc.close(False)


@cmd
def do_sheet_rename(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        sheet = _sheet(doc, args["name"])
        sheet.Name = args["to"]
        _save(doc, args["file"], "calc")
        return {"ok": True, "renamed": args["name"], "to": args["to"]}
    finally:
        doc.close(False)


@cmd
def do_rows(ctx, desktop, args):
    """rows_insert / rows_delete via 'op'."""
    doc = _load(desktop, args["file"], True)
    try:
        sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
        idx = int(args.get("index", 0))
        count = int(args.get("count", 1))
        if args.get("op", "insert") == "delete":
            sheet.Rows.removeByIndex(idx, count)
        else:
            sheet.Rows.insertByIndex(idx, count)
        _save(doc, args["file"], "calc")
        return {"ok": True, "op": args.get("op", "insert"), "index": idx, "count": count}
    finally:
        doc.close(False)


@cmd
def do_cols(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
        idx = int(args.get("index", 0))
        count = int(args.get("count", 1))
        if args.get("op", "insert") == "delete":
            sheet.Columns.removeByIndex(idx, count)
        else:
            sheet.Columns.insertByIndex(idx, count)
        _save(doc, args["file"], "calc")
        return {"ok": True, "op": args.get("op", "insert"), "index": idx, "count": count}
    finally:
        doc.close(False)


@cmd
def do_format(ctx, desktop, args):
    """Formatting for Calc ranges and Writer text. Only provided keys are applied."""
    import uno

    doc = _load(desktop, args["file"], True)
    try:
        fam = doc_family(doc)
        targets = []
        if fam == "calc":
            sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
            rng = sheet.getCellRangeByName(args.get("range", "A1"))
            targets = [
                rng,
            ] + [rng.getCellByPosition(c, r) for r in range(rng.Rows.Count) for c in range(rng.Columns.Count)]
        elif fam == "writer":
            targets = [doc.Text.createTextCursor()]
            if args.get("all", True):
                targets[0].gotoEnd(True)
        applied = []
        for t in targets:
            if "bold" in args:
                t.CharWeight = 150.0 if args["bold"] else 100.0
                applied.append("bold")
            if "italic" in args:
                t.CharPosture = uno.Enum(
                    "com.sun.star.awt.FontSlant", "ITALIC" if args["italic"] else "NONE"
                )
                applied.append("italic")
            if "underline" in args:
                t.CharUnderline = 1 if args["underline"] else 0
                applied.append("underline")
            if "size" in args:
                t.CharHeight = float(args["size"])
                applied.append("size")
            if "font" in args:
                t.CharFontName = args["font"]
                applied.append("font")
            if "color" in args:
                t.CharColor = _colornum(args["color"])
                applied.append("color")
            if "bg" in args and fam == "calc":
                t.CellBackColor = _colornum(args["bg"])
                applied.append("bg")
            if "align" in args and fam == "calc":
                t.HoriJustify = uno.Enum(
                    "com.sun.star.table.CellHoriJustify", args["align"].upper()
                )
                applied.append("align")
            if "wrap" in args and fam == "calc":
                t.IsTextWrapped = bool(args["wrap"])
                applied.append("wrap")
            if "number_format" in args and fam == "calc":
                key = _number_format_key(doc, args["number_format"])
                t.NumberFormat = key
                applied.append("number_format")
        if args.get("save", True):
            _save(doc, args["file"], fam)
        return {"ok": True, "family": fam, "applied": sorted(set(applied))}
    finally:
        doc.close(False)


def _number_format_key(doc, fmt):
    formats = doc.NumberFormats
    locale = doc.CharLocale if hasattr(doc, "CharLocale") else None
    from com.sun.star.lang import Locale

    if locale is None:
        locale = Locale()
        locale.Language, locale.Country = "en", "US"
    key = formats.queryKey(fmt, locale, True)
    if key == -1:
        key = formats.addNew(fmt, locale)
    return key


@cmd
def do_text_get(ctx, desktop, args):
    doc = _load(desktop, args["file"], True, read_only=True)
    try:
        fam = doc_family(doc)
        if fam == "writer":
            return {"ok": True, "family": fam, "text": doc.Text.getString()}
        if fam == "calc":
            sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
            return {"ok": True, "family": fam, "text": sheet.getCellRangeByName(
                args.get("range", "A1:Z100")).getString()}
        raise RuntimeError("text_get needs writer or calc, got %s" % fam)
    finally:
        doc.close(False)


@cmd
def do_text_set(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        fam = doc_family(doc)
        if fam != "writer":
            raise RuntimeError("text_set needs a writer document, got %s" % fam)
        if args.get("append"):
            cur = doc.Text.createTextCursor()
            cur.gotoEnd(False)
            doc.Text.insertString(cur, args.get("text", ""), False)
        else:
            doc.Text.setString(args.get("text", ""))
        if args.get("save", True):
            _save(doc, args["file"], fam)
        return {"ok": True, "length": len(doc.Text.getString())}
    finally:
        doc.close(False)


@cmd
@cmd
@cmd
def do_find_replace(ctx, desktop, args):
    """Find / replace that is safe on hidden documents.

    Two deliberate choices:
      * No XSearchable -- searching hangs on hidden documents.
      * Snapshot the paragraph list BEFORE mutating. Clearing text while an
        enumeration is still open invalidates it and hasMoreElements() never
        ends. That bug cost us a wedged soffice once; do not reintroduce it.

    Writer: per-paragraph. Calc: per-cell over the used area.
    """
    doc = _load(desktop, args["file"], True)
    try:
        fam = doc_family(doc)
        needle = args["find"]
        repl = args.get("replace")
        case_sensitive = bool(args.get("case_sensitive", False))

        def swap(s):
            if not s or not needle:
                return s, 0
            if case_sensitive:
                if needle not in s:
                    return s, 0
                return s.replace(needle, repl or ""), s.count(needle)
            low = s.lower()
            nl = needle.lower()
            if nl not in low:
                return s, 0
            out = []
            i = 0
            n = 0
            step = len(needle)
            while True:
                j = low.find(nl, i)
                if j < 0:
                    out.append(s[i:])
                    break
                out.append(s[i:j])
                out.append(repl or "")
                n += 1
                i = j + step
            return "".join(out), n

        total = 0
        if fam == "writer":
            # Use one bounded document-string operation. UNO paragraph enumeration
            # can hang indefinitely on hidden Writer documents in LibreOffice 26.x.
            current = doc.Text.getString()
            new_text, total = swap(current)
            if repl is not None and total:
                doc.Text.setString(new_text)
        elif fam == "calc":
            sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
            cur = sheet.createCursor()
            cur.gotoEndOfUsedArea(False)
            last_col = min(cur.RangeAddress.EndColumn, 255)
            last_row = min(cur.RangeAddress.EndRow, 20000)
            for r in range(last_row + 1):
                for c in range(last_col + 1):
                    cell = sheet.getCellByPosition(c, r)
                    s = cell.getString()
                    if not s:
                        continue
                    new_s, n = swap(s)
                    if n:
                        if repl is not None:
                            cell.setString(new_s)
                        total += n
        else:
            raise RuntimeError("find_replace unsupported for %s" % fam)

        if args.get("save", True) and repl is not None:
            _save(doc, args["file"], fam)
        return {"ok": True, "family": fam, "count": total}
    finally:
        doc.close(False)


@cmd
def do_slide_add(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        fam = doc_family(doc)
        if fam != "impress":
            raise RuntimeError("slide_add needs an impress document, got %s" % fam)
        pages = doc.getDrawPages()
        idx = int(args.get("index", pages.Count))
        pages.insertNewByIndex(idx)
        page = pages.getByIndex(idx)
        if args.get("title") or args.get("body"):
            _fill_slide_text(page, args.get("title"), args.get("body"))
        if args.get("save", True):
            _save(doc, args["file"], fam)
        return {"ok": True, "slides": pages.Count, "index": idx}
    finally:
        doc.close(False)


def _fill_slide_text(page, title, body):
    """Best-effort: put title/body into the first placeholder-like shapes."""
    text_shapes = []
    for i in range(page.Count):
        shape = page.getByIndex(i)
        if shape.supportsService("com.sun.star.drawing.Text"):
            text_shapes.append(shape)
    for shape, val in zip(text_shapes, [title, body]):
        if val:
            shape.setString(val)


@cmd
def do_export_pdf(ctx, desktop, args):
    doc = _load(desktop, args["file"], True, read_only=True)
    try:
        fam = doc_family(doc)
        out = args.get("out") or (os.path.splitext(args["file"])[0] + ".pdf")
        outdir = args.get("outdir")
        if outdir:
            out = os.path.join(outdir, os.path.basename(out))
        _save(doc, out, fam)
        ok = os.path.exists(out)
        return {"ok": ok, "pdf": out, "size": os.path.getsize(out) if ok else 0}
    finally:
        doc.close(False)


@cmd
def do_save_as(ctx, desktop, args):
    doc = _load(desktop, args["file"], True)
    try:
        fam = doc_family(doc)
        _save(doc, args["to"], fam)
        return {"ok": True, "from": args["file"], "to": args["to"], "family": fam}
    finally:
        doc.close(False)


@cmd
def do_convert(ctx, desktop, args):
    """Batch/format convert with optional filter override."""
    doc = _load(desktop, args["file"], True, read_only=True)
    try:
        fam = doc_family(doc)
        out = args.get("to")
        filt = args.get("filter") or pick_filter(out, fam)
        props = [_prop("Overwrite", True)]
        if filt:
            props.append(_prop("FilterName", filt))
        doc.storeToURL(_to_url(out), tuple(props))
        return {"ok": os.path.exists(out), "to": out, "filter": filt}
    finally:
        doc.close(False)


@cmd
@cmd
@cmd
def do_sort(ctx, desktop, args):
    """Sort a Calc range without any UNO structs.

    com.sun.star.table.TableSortDescriptor cannot be instantiated from pyuno in
    this build, so we sort the range's values in Python and write them back.
    Formulas stay formulas. Blank cells stay blank.
    """
    doc = _load(desktop, args["file"], True)
    try:
        sheet = _sheet(doc, args.get("sheet"), args.get("sheet_index"))
        ref = args.get("range", "A1:B10")
        rng = sheet.getCellRangeByName(ref)
        n_rows = rng.Rows.Count
        n_cols = rng.Columns.Count
        key_col = int(args.get("key_col", 0))
        has_header = bool(args.get("has_header", False))
        ascending = bool(args.get("ascending", True))

        # snapshot everything before writing anything back
        texts = []
        for r in range(n_rows):
            row = []
            for c in range(n_cols):
                cell = rng.getCellByPosition(c, r)
                row.append((cell.getFormula(), cell.getString(), cell.getValue()))
            texts.append(row)

        first = 1 if has_header else 0
        order = list(range(first))

        def skey(i):
            formula, text, value = texts[i][key_col]
            if formula and formula.startswith("="):
                return (0, float(value))
            if isinstance(value, float) and value != 0:
                return (0, value)
            try:
                return (0, float(text))
            except (TypeError, ValueError):
                return (1, (text or "").lower())

        body = sorted(range(first, n_rows), key=skey, reverse=not ascending)
        order = order + body

        for out_row, src_row in enumerate(order):
            if out_row == src_row:
                continue
            for c in range(n_cols):
                formula, text, value = texts[src_row][c]
                cell = rng.getCellByPosition(c, out_row)
                if formula and formula.startswith("="):
                    cell.setFormula(formula)
                elif text == "":
                    cell.setString("")
                else:
                    try:
                        cell.setValue(float(text))
                    except (TypeError, ValueError):
                        cell.setString(text)

        if args.get("save", True):
            _save(doc, args["file"], "calc")
        return {"ok": True, "range": ref, "key_col": key_col, "rows_sorted": n_rows - first}
    finally:
        doc.close(False)


@cmd
def do_close(ctx, desktop, args):
    closed = []
    for comp in list(desktop.Components):
        try:
            url = comp.getURL() or ""
        except Exception:
            url = ""
        if args.get("file") and url and os.path.basename(url) != os.path.basename(args["file"]):
            continue
        comp.close(bool(args.get("save", False)))
        closed.append(url)
    return {"ok": True, "closed": closed}


@cmd
def do_shutdown(ctx, desktop, args):
    for comp in list(desktop.Components):
        try:
            comp.close(False)
        except Exception:
            pass
    try:
        desktop.terminate()
    except Exception:
        pass
    return {"ok": True}




def main():
    raw = None
    if len(sys.argv) >= 2:
        src = sys.argv[1]
        if src == "-":
            raw = sys.stdin.read()
        else:
            with open(src, "r", encoding="utf-8-sig") as fh:
                raw = fh.read()
    else:
        raw = sys.stdin.read()

    try:
        args = json.loads(raw)
    except Exception as exc:
        print(json.dumps({"ok": False, "stage": "parse", "error": str(exc)}))
        return 2

    name = (args.get("cmd") or "").strip()
    _arm_watchdog(float(os.environ.get("LIBREOFFICE_CMD_TIMEOUT", "45")), name)
    fn = CMDS.get(name)
    if not fn:
        print(json.dumps({
            "ok": False, "stage": "dispatch",
            "error": "unknown cmd: %s" % name,
            "available": sorted(CMDS.keys()),
        }))
        return 2

    try:
        ctx, desktop = _connect()
    except Exception as exc:
        print(json.dumps({"ok": False, "stage": "connect", "error": str(exc)}))
        return 3

    try:
        result = fn(ctx, desktop, args)
    except Exception as exc:
        print(json.dumps({
            "ok": False, "stage": "exec", "cmd": name,
            "error": "%s: %s" % (type(exc).__name__, exc),
        }))
        return 4

    if not result.get("ok", False):
        result.setdefault("cmd", name)
    print(json.dumps(result))
    sys.stdout.flush()
    if os.environ.get("LIBREOFFICE_KEEPALIVE", "") != "1":
        _hard_shutdown(desktop)
    return 0


if __name__ == "__main__":
    sys.exit(main())

