#!/usr/bin/env python3
"""
LibreOffice UNO core primitives (YOY app-control).

Split out of libreoffice-uno-driver.py so the driver stays a thin command
registry. Everything here is plumbing: platform discovery, the private
headless soffice listener, UNO property/URL helpers, cell-ref geometry,
file-type/filter tables, load/new/save helpers, and the watchdog that turns
a wedged UNO call into actionable JSON instead of a silent hang.

Nothing in this module imports the driver -- the dependency arrow points
one way (driver -> core), so no circular import is possible.
"""

import json
import os
import re
import subprocess
import sys
import time

# --------------------------------------------------------------------------
# Platform / path discovery
# --------------------------------------------------------------------------

# Unique listener port per driver process: commands never share a soffice,
# so a stalled instance cannot poison the next command.
PORT = int(os.environ.get("LIBREOFFICE_UNO_PORT", "0")) or (21000 + (os.getpid() % 2000))

_IS_WIN = sys.platform.startswith("win")
_IS_MAC = sys.platform == "darwin"


def _find_soffice():
    env = os.environ.get("LIBREOFFICE_SOFFICE")
    if env and os.path.exists(env):
        return env
    candidates = []
    if _IS_WIN:
        for base in (
            os.environ.get("ProgramFiles", r"C:\Program Files"),
            os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
            os.environ.get("LOCALAPPDATA", ""),
        ):
            if base:
                candidates.append(os.path.join(base, "LibreOffice", "program", "soffice.exe"))
    elif _IS_MAC:
        candidates += [
            "/Applications/LibreOffice.app/Contents/MacOS/soffice",
            os.path.expanduser("~/Applications/LibreOffice.app/Contents/MacOS/soffice"),
        ]
    else:
        candidates += ["/usr/bin/soffice", "/usr/local/bin/soffice", "/opt/libreoffice/program/soffice"]
    for c in candidates:
        if c and os.path.exists(c):
            return c
    return None


def _find_lo_python():
    """Python that already has the 'uno' module wired up."""
    env = os.environ.get("LIBREOFFICE_PYTHON")
    if env and os.path.exists(env):
        return env
    candidates = []
    if _IS_WIN:
        base = os.environ.get("ProgramFiles", r"C:\Program Files")
        candidates.append(os.path.join(base, "LibreOffice", "program", "python.exe"))
    elif _IS_MAC:
        candidates += [
            "/Applications/LibreOffice.app/Contents/Resources/python",
            "/Applications/LibreOffice.app/Contents/MacOS/python",
        ]
    # If the current interpreter already imports uno, no need for a separate one.
    return next((c for c in candidates if os.path.exists(c)), None)


SOFFICE = _find_soffice()
PROFILE_DIR = os.path.join(
    os.environ.get("TEMP") or os.environ.get("TMPDIR") or "/tmp",
    "yoy-lo-uno-%d" % PORT,
)

# the soffice process this driver spawned (None when attaching to an existing one)
_SOFFICE_PROC = None


def _profile_url():
    p = PROFILE_DIR.replace("\\", "/")
    if not p.startswith("/"):
        p = "/" + p
    return "uno:file://" + p if False else "file://" + p


# --------------------------------------------------------------------------
# UNO bootstrap
# --------------------------------------------------------------------------


def _connect(timeout_s=45.0):
    """Attach to the listener, spawning a headless soffice if needed."""
    import uno  # noqa: F401  (import inside so 'status' can report cleanly)

    local_ctx = uno.getComponentContext()
    resolver = local_ctx.ServiceManager.createInstanceWithContext(
        "com.sun.star.bridge.UnoUrlResolver", local_ctx
    )
    url = "uno:socket,host=localhost,port=%d;urp;StarOffice.ComponentContext" % PORT

    try:
        ctx = resolver.resolve(url)
    except Exception:
        ctx = None

    if ctx is None:
        if not SOFFICE:
            raise RuntimeError(
                "LibreOffice not found. Install it or set LIBREOFFICE_SOFFICE."
            )
        os.makedirs(PROFILE_DIR, exist_ok=True)
        args = [
            SOFFICE,
            "--headless",
            "--invisible",
            "--nologo",
            "--nodefault",
            "--norestore",
            "--nofirststartwizard",
            "--nolockcheck",
            "-env:UserInstallation=" + _profile_url(),
            "--accept=socket,host=localhost,port=%d;urp;StarOffice.ComponentContext" % PORT,
        ]
        kwargs = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
        if _IS_WIN:
            kwargs["creationflags"] = 0x00000008 | 0x00000200  # DETACHED | NEW_GROUP
        else:
            kwargs["start_new_session"] = True
        global _SOFFICE_PROC
        _SOFFICE_PROC = subprocess.Popen(args, **kwargs)

        deadline = time.time() + timeout_s
        last = None
        while time.time() < deadline:
            time.sleep(0.4)
            try:
                ctx = resolver.resolve(url)
                break
            except Exception as exc:  # listener not up yet
                last = exc
                ctx = None
        if ctx is None:
            raise RuntimeError("soffice listener did not come up: %s" % last)

    smgr = ctx.ServiceManager
    desktop = smgr.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
    return ctx, desktop


def _prop(name, value):
    from com.sun.star.beans import PropertyValue

    p = PropertyValue()
    p.Name = name
    p.Value = value
    return p


def _to_url(path):
    import uno

    return uno.systemPathToFileUrl(os.path.abspath(path))


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------

_A1 = re.compile(r"^([A-Za-z]+)(\d+)$")


def col_to_index(letters):
    n = 0
    for ch in letters.upper():
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def index_to_col(i):
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def parse_ref(ref):
    """'A1' -> (col, row) zero-based.  Also accepts 'A1:C5' -> (col,row,col2,row2)."""
    parts = ref.replace("$", "").split(":")
    out = []
    for p in parts:
        m = _A1.match(p.strip())
        if not m:
            raise ValueError("bad cell ref: %s" % ref)
        out.append(col_to_index(m.group(1)))
        out.append(int(m.group(2)) - 1)
    return tuple(out)


FILTERS = {
    ".xlsx": "Calc MS Excel 2007 XML",
    ".xls": "MS Excel 97",
    ".ods": "calc8",
    ".csv": "Text - txt - csv (StarCalc)",
    ".docx": "MS Word 2007 XML",
    ".doc": "MS Word 97",
    ".odt": "writer8",
    ".rtf": "Rich Text Format",
    ".txt": "Text",
    ".pptx": "Impress MS PowerPoint 2007 XML",
    ".odp": "impress8",
    ".pdf": None,  # resolved per document family
}

PDF_FILTERS = {
    "calc": "calc_pdf_Export",
    "writer": "writer_pdf_Export",
    "impress": "impress_pdf_Export",
}


def doc_family(doc):
    for fam, impl in (
        ("calc", "com.sun.star.sheet.SpreadsheetDocument"),
        ("writer", "com.sun.star.text.TextDocument"),
        ("impress", "com.sun.star.presentation.PresentationDocument"),
        ("draw", "com.sun.star.drawing.DrawingDocument"),
    ):
        if doc.supportsService(impl):
            return fam
    return "unknown"


def pick_filter(path, fam):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pdf":
        return PDF_FILTERS.get(fam)
    return FILTERS.get(ext)


# --------------------------------------------------------------------------
# Command implementations
# --------------------------------------------------------------------------


def _purge_components(desktop, path):
    """Close any component still holding `path`.

    Loading the same URL twice in one soffice session deadlocks when the first
    component was not fully released. Clearing it first is the cheap cure.
    """
    target = os.path.basename(path).lower()
    for comp in list(desktop.Components):
        try:
            url = comp.getURL() or ""
        except Exception:
            continue
        if url and os.path.basename(url).lower() == target:
            try:
                comp.close(False)
            except Exception:
                pass


def _clear_lock(path):
    """Delete LibreOffice lock files left behind by a previous component."""
    folder = os.path.dirname(path) or "."
    base = os.path.basename(path)
    for candidate in (
        os.path.join(folder, "~lock." + base + "#"),
        os.path.join(folder, ".~lock." + base + "#"),
    ):
        try:
            if os.path.exists(candidate):
                os.remove(candidate)
        except Exception:
            pass


# Extension -> document family, used when a command targets a file that does
# not exist yet. Family names match the prefixes _new() understands.
_EXT_FAMILY = {
    ".xlsx": "calc", ".xls": "calc", ".ods": "calc", ".csv": "calc",
    ".docx": "writer", ".doc": "writer", ".odt": "writer",
    ".rtf": "writer", ".txt": "writer",
    ".pptx": "impress", ".ppt": "impress", ".odp": "impress",
    ".odg": "draw",
}


def _family_for_path(path):
    return _EXT_FAMILY.get(os.path.splitext(path)[1].lower(), "calc")


def _load(desktop, path, hidden, read_only=False):
    _purge_components(desktop, path)
    _clear_lock(path)
    if not os.path.exists(path):
        # LibreOffice cannot type-detect a URL that does not exist yet, so a
        # brand-new target must be created rather than loaded. The write command
        # saves into this path when it finishes.
        if read_only:
            raise RuntimeError("no such file: %s" % path)
        return _new(desktop, _family_for_path(path), hidden)
    props = (_prop("Hidden", bool(hidden)), _prop("ReadOnly", bool(read_only)))
    doc = desktop.loadComponentFromURL(_to_url(path), "_blank", 0, props)
    if doc is None:
        raise RuntimeError("LibreOffice refused to load: %s" % path)
    return doc


def _new(desktop, kind, hidden):
    kind = (kind or "calc").lower()
    if kind.startswith("w"):
        factory = "private:factory/swriter"
    elif kind.startswith("i") or kind.startswith("p"):
        factory = "private:factory/simpress"
    elif kind.startswith("d"):
        factory = "private:factory/sdraw"
    else:
        factory = "private:factory/scalc"
    props = (_prop("Hidden", bool(hidden)),)
    return desktop.loadComponentFromURL(factory, "_blank", 0, props)


def _sheet(doc, name=None, index=None):
    sheets = doc.Sheets
    if name:
        if not sheets.hasByName(name):
            raise RuntimeError("no such sheet: %s (have: %s)" % (name, list(sheets.ElementNames)))
        return sheets.getByName(name)
    if index is not None:
        return sheets.getByIndex(int(index))
    return sheets.getByIndex(0)


def _set_cell(cell, value):
    if isinstance(value, bool):
        cell.setValue(1.0 if value else 0.0)
    elif isinstance(value, (int, float)):
        cell.setValue(float(value))
    elif isinstance(value, str):
        if value.startswith("="):
            cell.setFormula(value)
        else:
            cell.setString(value)
    elif value is None:
        cell.setString("")
    else:
        cell.setString(str(value))


def _get_cell(cell):
    # Prefer the formula if there is one, else the displayed string, else number.
    f = cell.getFormula()
    if f and f.startswith("="):
        return {"formula": f, "value": cell.getValue(), "text": cell.getString()}
    if cell.getType().value == "FORMULA":
        return {"formula": f, "value": cell.getValue(), "text": cell.getString()}
    return {"value": cell.getValue(), "text": cell.getString()}


def _save(doc, path, fam):
    filt = pick_filter(path, fam)
    props = [_prop("Overwrite", True)]
    if filt:
        props.append(_prop("FilterName", filt))
    if os.path.splitext(path)[1].lower() == ".csv":
        props.append(_prop("FilterOptions", "44,34,76,1"))
    doc.storeToURL(_to_url(path), tuple(props))
    if not os.path.exists(path):
        raise RuntimeError("store produced no file: %s" % path)
    if os.path.getsize(path) == 0:
        raise RuntimeError("store produced an empty file: %s" % path)
    return path


def _colornum(v):
    if v is None:
        return None
    if isinstance(v, int):
        return v
    s = str(v).lstrip("#")
    return int(s[:6], 16)


# --------------------------------------------------------------------------
# Entry point
# --------------------------------------------------------------------------


def _kill_soffice():
    """Kill ONLY this driver's soffice process tree.

    Never a global /IM kill: that would take out a sibling command's instance
    (that exact race broke a whole E2E run).
    """
    proc = _SOFFICE_PROC
    if proc is None:
        return
    try:
        if _IS_WIN:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            proc.kill()
    except Exception:
        pass


def _hard_shutdown(desktop):
    """Terminate this command's soffice so the next command starts clean."""
    import threading

    def guard():
        time.sleep(8)
        _kill_soffice()
        os._exit(0)

    threading.Thread(target=guard, daemon=True).start()
    try:
        for comp in list(desktop.Components):
            try:
                comp.close(False)
            except Exception:
                pass
        desktop.terminate()
    except Exception:
        pass


def _arm_watchdog(limit_s, cmd_name):
    """Emit a JSON error instead of hanging silently forever.

    A wedged UNO call cannot be interrupted from Python, so a watchdog thread
    prints the diagnostic and kills the process. The caller (E2E / app-control)
    then gets actionable JSON rather than a 60s silence.
    """
    import threading

    def run():
        time.sleep(limit_s)
        try:
            print(json.dumps({
                "ok": False,
                "stage": "watchdog",
                "cmd": cmd_name,
                "error": "UNO call exceeded %ss -- soffice wedged (see _purge_components)" % int(limit_s),
            }))
            sys.stdout.flush()
        finally:
            _kill_soffice()
            os._exit(9)

    t = threading.Thread(target=run, daemon=True)
    t.start()