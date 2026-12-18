/**
 * P3-134 — "install it with `<python> -m pip install --user <name>`" was advice
 * that cannot work on this fleet.
 *
 * Measured 2026-10-31 on macmini1 (the box GraceRoy/HugoDay run on):
 *
 *   $ python3 -m pip install --user pyobjc-framework-Quartz
 *   error: externally-managed-environment
 *   … See PEP 668 for the detailed specification.
 *
 *   $ python3 -c "import sysconfig,os;print(os.path.exists(os.path.join(sysconfig.get_path('stdlib'),'EXTERNALLY-MANAGED')))"
 *   True
 *
 *   $ python3 -m venv /tmp/p3t-venv && /tmp/p3t-venv/bin/pip install pyobjc-framework-Quartz
 *   $ /tmp/p3t-venv/bin/python -c "import Quartz; print('QUARTZ_OK', Quartz.__file__)"
 *   QUARTZ_OK /private/tmp/p3t-venv/lib/python3.15/site-packages/Quartz/__init__.py
 *
 * So the hint's literal remedy is refused before it installs anything, and the
 * second half of the same template is wrong too: `<name>` is the IMPORT name.
 * `pip install Quartz` installs an unrelated PyPI project, `pip install PIL` and
 * `pip install cv2` do not exist at all.
 *
 * Fleet rows behind this (four Mac agents, mirrored logs):
 *   GraceRoy 2026-10-31T00:18:18Z  `import Quartz, time`        → No module named 'Quartz'
 *   GraceRoy 2026-10-31T03:34:37Z  `import Quartz`              → No module named 'Quartz'   (3.5 h apart)
 *   GraceRoy 2026-10-28T11:40:48Z  `from PIL import Image`      → No module named 'PIL'
 *   GraceRoy 2026-10-28T15:25:20Z  `import ApplicationServices` → No module named 'ApplicationServices'
 *   Hugo     2026-10-28T07:53:26Z  `import matplotlib`          → No module named 'matplotlib'
 *   Fay      2026-10-27T23:17:38Z  `import fitz` / `import pdfminer`
 *
 * The hint now names the PYPI DISTRIBUTION and installs into a venv — the shape
 * proven above — instead of repeating the `--user` move that always fails.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "shell-hints.js");
const { shellHint, HINTS, moduleNotFoundHint, MODULE_DISTRIBUTIONS } = require(SRC);

const traceback = (line) => `Traceback (most recent call last):
  File "<string>", line 2, in <module>
    ${line}
ModuleNotFoundError: No module named '${line.split("'")[1] || ""}'`;

test("every HINTS entry is either a static hint or a build(hay) function", () => {
  assert.ok(HINTS.length >= 10, "table still populated");
  for (const entry of HINTS) {
    assert.ok(entry.re instanceof RegExp, "entry has a RegExp matcher");
    assert.ok(
      typeof entry.hint === "string" || typeof entry.build === "function",
      `entry ${entry.re} must carry hint or build`,
    );
  }
});

test("Quartz resolves to the pyobjc framework, not the unrelated `Quartz` project", () => {
  const h = moduleNotFoundHint("Quartz");
  assert.match(h, /pyobjc-framework-Quartz/, "names the real distribution:\n" + h);
  assert.match(h, /venv/, "points at the install shape that works:\n" + h);
  assert.doesNotMatch(h, /install --user <name>/, "the refused template is gone:\n" + h);
  assert.match(h, /externally-managed/, "says WHY --user is refused:\n" + h);
});

test("the renamed-import class maps to its real distribution", () => {
  const cases = {
    PIL: /pillow/,
    cv2: /opencv-python/,
    fitz: /PyMuPDF/,
    yaml: /PyYAML/,
    bs4: /beautifulsoup4/,
    skimage: /scikit-image/,
    Crypto: /pycryptodome/,
    dateutil: /python-dateutil/,
    psycopg2: /psycopg2-binary/,
    pdfminer: /pdfminer\.six/,
    win32com: /pywin32/,
    ApplicationServices: /pyobjc-framework-ApplicationServices/,
    AppKit: /pyobjc-framework-Cocoa/,
  };
  for (const [name, re] of Object.entries(cases)) {
    const h = moduleNotFoundHint(name);
    assert.match(h, re, `${name} must name its distribution:\n${h}`);
    assert.doesNotMatch(h, /install --user <name>/, `${name} keeps the broken template:\n${h}`);
  }
});

test("a dotted import is looked up by its root module", () => {
  assert.match(moduleNotFoundHint("PIL.Image"), /pillow/, "PIL.Image → pillow");
  assert.match(moduleNotFoundHint("PIL.Image"), /root module is `PIL`/, "names the root only when dotted");
  assert.doesNotMatch(moduleNotFoundHint("Quartz"), /you imported/, "no redundant restatement for a bare name");
  const generic = moduleNotFoundHint("google.protobuf");
  assert.match(generic, /venv/, "unknown dotted module keeps the venv shape");
  assert.doesNotMatch(generic, /pip install protobuf/, "does not invent a distribution mapping");
});

test("tkinter is named as interpreter-provided, never pip-installable", () => {
  const h = moduleNotFoundHint("tkinter");
  assert.match(h, /brew install python-tk/, "names the only working install:\n" + h);
  assert.match(h, /never works/, "says pip cannot provide it:\n" + h);
  assert.doesNotMatch(h, /patch-version|pip install --user tkinter/, "no dead-end install:\n" + h);
});

test("an unknown module still gets the venv shape and the name warning", () => {
  const h = moduleNotFoundHint("zzznotarealmodule");
  assert.match(h, /python3 -m venv \/tmp\/venv/);
  assert.match(h, /zzznotarealmodule/);
  assert.match(h, /often not the import name/, "warns that <name> may not be the distribution:\n" + h);
  assert.doesNotMatch(h, /install --user <name>/);
});

test("shellHint() reaches the new text through the real failure shape", () => {
  const stderr =
    "Traceback (most recent call last):\n" +
    '  File "<string>", line 2, in <module>\n' +
    "    import Quartz\n" +
    "ModuleNotFoundError: No module named 'Quartz'";
  const h = shellHint(stderr, "");
  assert.match(h, /pyobjc-framework-Quartz/, "table entry builds instead of returning a fixed line:\n" + h);

  // the P1-10 shape: stderr empty, traceback merged into stdout by `2>&1`
  const errMsg = "Exit code 1 with no stderr. Last output:\n" + stderr;
  assert.match(shellHint("", errMsg), /pyobjc-framework-Quartz/);
});

test("other entries are untouched by the build() support", () => {
  const h = shellHint("Error: listen EADDRINUSE: address already in use :::9240", "");
  assert.match(h, /lsof -nP -iTCP/, "static hint still returned verbatim");
  assert.match(h, /do not start a second instance/);
});

test("the P3-122 single-line invariant also holds for built hints", () => {
  const names = [...Object.keys(MODULE_DISTRIBUTIONS), "Quartz", "tkinter", "PIL.Image", "zzzunknown", undefined, ""];
  for (const n of names) {
    const h = moduleNotFoundHint(n);
    assert.ok(typeof h === "string" && h.length > 40, `${String(n)} yields a real hint`);
    assert.doesNotMatch(h, /\n/, `${String(n)} hint must stay one line`);
  }
});

test("the mapping has no obviously-wrong self-mappings", () => {
  for (const [imp, dist] of Object.entries(MODULE_DISTRIBUTIONS)) {
    assert.ok(typeof dist === "string" && dist.length > 0, `${imp} has a distribution`);
    assert.notStrictEqual(dist.toLowerCase(), imp, `${imp} must not map to itself (pointless entry)`);
  }
});
