/**
 * shell-hints-python-family.js — [AME C572 2026-11-02] extracted verbatim from
 * runtime/shell-hints.js (L474-704). Python-specific failure hints + the
 * import-name → PyPI-distribution map.
 *
 * Dependency direction is one-way: this module requires nothing from the host,
 * and the host requires ONLY pythonInShellHint / pythonTracebackHint /
 * moduleNotFoundHint / MODULE_DISTRIBUTIONS from here. `HINTS` (the shell
 * table, first-match-wins) deliberately stays in the host because its ROW
 * ORDER is asserted by p3-122/p3-26/p3-36.
 */

/**
 * [P3-134 2026-10-31] Import name → PyPI distribution, for the modules the fleet
 * actually imports. Keys are lower-cased, dot-free (`PIL.Image` → `pil`).
 * Only pairs measured or documented upstream are listed — a wrong guess here is
 * exactly the bug this map exists to prevent.
 */
const MODULE_DISTRIBUTIONS = {
  pil: "pillow",
  cv2: "opencv-python",
  fitz: "PyMuPDF",
  pdfminer: "pdfminer.six",
  yaml: "PyYAML",
  bs4: "beautifulsoup4",
  skimage: "scikit-image",
  crypto: "pycryptodome",
  cryptodome: "pycryptodome",
  dateutil: "python-dateutil",
  dotenv: "python-dotenv",
  jwt: "PyJWT",
  jose: "python-jose",
  serial: "pyserial",
  psycopg2: "psycopg2-binary",
  docx: "python-docx",
  pptx: "python-pptx",
  magic: "python-magic",
  usb: "pyusb",
  xlib: "python-xlib",
  socketio: "python-socketio",
  openssl: "pyopenssl",
  nacl: "PyNaCl",
  attr: "attrs",
  gi: "PyGObject",
  cairo: "pycairo",
  wx: "wxPython",
  pkg_resources: "setuptools",
  // macOS automation — the PyObjC frameworks. `pip install Quartz` pulls an
  // unrelated project; the bridges are separate distributions.
  quartz: "pyobjc-framework-Quartz",
  applicationservices: "pyobjc-framework-ApplicationServices",
  appkit: "pyobjc-framework-Cocoa",
  foundation: "pyobjc-framework-Cocoa",
  objc: "pyobjc-core",
  // Windows
  win32com: "pywin32",
  win32api: "pywin32",
  win32con: "pywin32",
};

/**
 * The venv shape that demonstrably works on this fleet (Homebrew python refuses
 * `--user` installs, PEP 668). Kept in one place so every layer says one thing.
 * @param {string} dist pip distribution name
 * @returns {string}
 */
function _venvInstallLine(dist) {
  return (
    `\`python3 -m venv /tmp/venv && /tmp/venv/bin/pip install ${dist}\`, ` +
    "then run the script with that interpreter (`/tmp/venv/bin/python /path/script.py`)"
  );
}

/**
 * [P3-134] Turn a `No module named '<x>'` into the install that actually works:
 * the right PyPI distribution, installed where pip is allowed to write.
 * @param {string|undefined} importName module the body imported (may be dotted)
 * @returns {string}
 */
function moduleNotFoundHint(importName) {
  const raw = String(importName || "").trim();
  const root = raw.split(".")[0];
  const key = root.toLowerCase();
  if (!raw) {
    return (
      "That module is not in the interpreter you invoked. Do NOT use `-m pip install --user` here — " +
      "Homebrew python on this fleet is PEP 668 externally-managed and refuses it " +
      "(`error: externally-managed-environment`). Install into a venv instead: " +
      _venvInstallLine("<dist>") +
      ". The pip name is the DISTRIBUTION name, which is often not the import name (PIL→pillow, cv2→opencv-python, fitz→PyMuPDF, yaml→PyYAML, bs4→beautifulsoup4)."
    );
  }
  // `tkinter` is compiled into the interpreter; no pip package provides it, so
  // every `pip install tkinter` fails and the agent learns nothing.
  if (key === "tkinter" || key === "tkinter.ttk" || key === "_tkinter") {
    return (
      "`tkinter` ships WITH the interpreter — `pip install tkinter` never works and there is no such package. " +
      "Homebrew: `brew install python-tk@<version>`, where <version> must match `python3 --version` (3.15 → python-tk@3.15) or the module stays missing; then re-run. " +
      "`/usr/bin/python3` has its own copy, so `/usr/bin/python3 /path/script.py` is the other working shape."
    );
  }
  const dist = MODULE_DISTRIBUTIONS[key];
  if (dist) {
    const also = raw === root ? "" : ` (you imported \`${raw}\`, whose root module is \`${root}\`)`;
    return (
      `\`${raw}\` is an IMPORT name; the PyPI distribution is \`${dist}\`${also} — ` +
      `\`pip install ${root}\` installs something else, or nothing. ` +
      "Do NOT use `-m pip install --user` here: Homebrew python on this fleet is PEP 668 externally-managed and refuses it " +
      "(`error: externally-managed-environment`, measured 2026-10-31). Install into a venv instead: " +
      _venvInstallLine(dist) +
      "."
    );
  }
  return (
    `\`${raw}\` is not in the interpreter you invoked. Do NOT use \`-m pip install --user\` here — ` +
    "Homebrew python on this fleet is PEP 668 externally-managed and refuses it " +
    "(`error: externally-managed-environment`). Install into a venv instead: " +
    _venvInstallLine(root) +
    ". Check the name first: the PyPI DISTRIBUTION is often not the import name " +
    "(PIL→pillow, cv2→opencv-python, fitz→PyMuPDF, yaml→PyYAML, bs4→beautifulsoup4, Quartz→pyobjc-framework-Quartz)."
  );
}
/**
 * [P3-18] The generic answer for an unmatched Python traceback: point at the ONE
 * frame that matters instead of letting the model rewrite the whole script. A
 * traceback's last `File "…", line N` is where the exception was raised; the
 * lines above it are the call path the model wrote correctly.
 * @returns {string|null}
 */
function pythonTracebackHint(hay) {
  const s = String(hay || "");
  if (!/Traceback \(most recent call last\)/.test(s)) return null;
  // [T2-BC wave40 2026-11-16] security/detect-unsafe-regex false positive — provably
  // linear. `[^"]+` excludes the only delimiter that can follow it, so the class and
  // the literal `", line ` can never both consume the same character: there is no
  // ambiguous split for the engine to backtrack over. Measured (Grace, adversarial
  // shapes, 64x input 4k->256k): 12.8x (unterminated quote) and 48x (many open
  // quotes) wall time, both sub-ms at 256k. Not quadratic, not exponential.
  // eslint-disable-next-line security/detect-unsafe-regex
  const frames = [...s.matchAll(/File "([^"]+)", line (\d+)(?:, in (\S+))?/g)];
  const exc = [...s.matchAll(/^([A-Za-z_][\w.]*(?:Error|Exception|Interrupt|Exit)):\s*(.*)$/gm)].pop();
  if (!frames.length && !exc) return null;
  const last = frames[frames.length - 1];
  const where = last ? `${last[1]}:${last[2]}${last[3] ? ` (in ${last[3]})` : ""}` : "an unnamed frame";
  const what = exc ? `${exc[1]}: ${String(exc[2]).slice(0, 160)}` : "see the traceback above";
  // [P3-96 2026-10-29] `AssertionError` is the single loudest Python class in the
  // fleet (51 rows / 6 agents, 11 of them inside one 14h window: HugoDay 37,
  // Fay 7, Brian 3, Eric 2, GraceRoy 2) and the generic tail above is exactly
  // backwards for it: "fix that line (and the values it was given)" points at the
  // assert statement, so the cheapest compliant move is to edit the expected
  // number until it passes. Real rows show that move being taken:
  //   10:10:37 and 10:13:14  c438-knife.py:23 identical assert, count=2 (expect 1)
  //   11:19:53→11:20:56       c442-repin-r74.py A2→A4→P1→A3, one guess per turn
  // A failed assert is a MEASUREMENT of the target (the message carries the real
  // count), not a defect in the assert; a guard edited to green is invisible
  // forever, which is the failure mode this fleet must never learn.
  if (/^AssertionError\b/m.test(s)) {
    const measured = /^AssertionError:\s*(.+)$/m.exec(s);
    const body = measured ? what : "AssertionError";
    return (
      `Python raised at ${where} — ${body}. This is YOUR OWN check firing, and it did its job: ` +
      "the numbers in that message MEASURE the target, they are not a claim about the assert line. " +
      "Three legal moves: (1) the target really is wrong → fix the source and re-run the SAME script; " +
      "(2) you measured the wrong slice/regex → fix the expression that produced the count, then re-run; " +
      "(3) the old number was a guess and the new one is the correct truth → re-pin it DELIBERATELY and say in one line " +
      "what upstream changed. NOT a fix: loosening the expectation (`==`→`>=`, wider bounds), deleting the assert, " +
      "wrapping it in try/except, or skipping it — that turns a guard into decoration and ships the next regression silently. " +
      "If neither the target nor the measurement changed, re-running prints the same number."
    );
  }
  // [P3-97 2026-10-29] `KeyError` whose key is a POSITION proves the container is
  // a dict. Python raises KeyError for a missing key and TypeError/IndexError for
  // a bad list index (measured on this box: `{'a':1}[:2]` → KeyError(slice(…)),
  // `{'a':1}[0]` → KeyError(0), `[1][5]` → IndexError, `[1]['a']` → TypeError),
  // so `d[0]`/`d[:5]` failing with KeyError can only mean d is an object where the
  // code expects an array. The generic tail "fix that line (and the values it was
  // given)" is useless here — there is no index that works on an unordered dict —
  // so the model tries the next position, or the next accessor, one turn each.
  // Fleet rows (mirrored logs, 6 agents): 2026-10-29T11:23:52Z Brian curl'd the
  // Supabase API to /tmp/pat_check.json then did `for p in d[:5]` — the body was
  // an object (an auth/help envelope), not a list of projects; Fay 2026-10-28 hit
  // the same class twice on `outputs[:4]` and on `s[0]` of a dict, 20 seconds apart.
  if (/^KeyError: (slice\(|[-+]?\d+\s*$)/m.test(s)) {
    return (
      `Python raised at ${where} — ${what}. That key is not a name you typed, it is the POSITION you subscripted with: ` +
      "a dict raises KeyError for a missing key, while a list raises TypeError/IndexError for a bad index — so this value is " +
      "a JSON OBJECT where the code expects an ARRAY. An object has no order, so `d[0]` and `d[:5]` can NEVER work, and a " +
      "different position or a different index type will not fix it either. " +
      "Print it once, keys only, then read what the payload actually is: " +
      '`python3 -c "import json;d=json.load(open(FILE));print(list(d)[:12] if isinstance(d,dict) else repr(d)[:800])"`. ' +
      "If the top-level keys are `message`/`error`/`errors`/`status`/`detail`, the request FAILED and the body says why " +
      "(bad or expired token, missing scope, wrong endpoint) — fix the request, do not retry the accessor. " +
      "If it is a dict of records, iterate `d.values()` / `d.items()` instead of slicing."
    );
  }
  return (
    `Python raised at ${where} — ${what}. Fix that line (and the values it was given); ` +
    "the frames above it are just the call path, so do not rewrite the whole script."
  );
}

/**
 * [P3-36] Python source fed to a shell. 4h of Eric records show two shapes:
 *   `printf 'import sys…' | ssh host 'wsl bash -s'`   → bash executes Python as sh
 *   `ssh host 'wsl bash -s' < cluster_beat185.py`    → same, from a file
 *   `python3 -c "import json; lines=[…]"`            → the shell re-parses the
 *     nested quotes and reports `syntax error near unexpected token ')'`
 * All three read as generic bash errors, so the model rewrites the quoting
 * instead of changing the transport. Name it, and give the shape that works.
 * @returns {string|null}
 */
function pythonInShellHint(hay) {
  const s = String(hay || "");
  const shellErr = /bash: (?:-c: )?line \d+: [^\n]*(?:command not found|unexpected token|unexpected EOF)/i.test(s);
  if (!shellErr) return null;

  // [P3-106 2026-10-30] …but NOT when the shell line itself carries a Python
  // STATEMENT at top level. GraceRoy 2026-10-30T03:29:21Z sent
  //   `python3 -c "…"; [print('---') ] && tail -4 …`
  // and bash choked on the `[print('---') ]` segment; this function answered
  // "Bash is executing Python source … `bash -s`/`bash -c` take SHELL code",
  // yet nothing was piped into any shell — the transport was fine, the line was
  // not. Same rows as P3-106 in shell-preflight, which now diagnoses the segment.
  const echoed = (s.match(/line \d+: `([^\n]*)'\s*$/m) || [])[1];
  if (echoed) {
    const stripped = echoed.replace(/(['"])(?:\\.|(?!\1).)*\1/g, " ").replace(/\s+/g, " ");
    if (
      /(?:^|;|&&|\|\||\|)\s*(?:\[\s*[A-Za-z_][^()]*\(|(?:print|len|str|int|list|dict|isinstance)\s*\(|(?:json|re|os|sys|subprocess)\.\w+\s*\(|(?:import|from|def|class)\s+[A-Za-z_])/.test(
        stripped,
      )
    ) {
      return null;
    }
  }

  const pyish =
    /\bimport [A-Za-z_][\w.]*|\bfrom [A-Za-z_.]+ import\b|\bdef [A-Za-z_]\w*\s*\(|\bclass [A-Za-z_]\w*\s*[:(]|\bsys\.path\.insert|\bprint\(|line \d+: (?:import|def|class|try|except|elif|return|self|base):/.test(
      s,
    );
  if (!pyish) return null;
  return (
    "Bash is executing Python source — the interpreter that received this is a shell, not python. " +
    "`bash -s` / `bash -c` take SHELL code; piping a `.py` file or a `printf` of `import …` into them " +
    "runs each Python line as a command (`import`, `def`, `base` → command not found). Two fixes, both " +
    "without inline quoting: (1) run the file as python — `ssh <host> wsl -d <distro> -- python3 - < " +
    "/tmp/step.py`, or `scp` it and `python3 /path/step.py`; (2) for a real shell script keep `bash -s` " +
    'but send a `.sh` file. For `python3 -c "…"`, do not nest quotes — write /tmp/step.py with ' +
    "save_file and run `python3 /tmp/step.py`."
  );
}

module.exports = {
  pythonInShellHint,
  moduleNotFoundHint,
  pythonTracebackHint,
  MODULE_DISTRIBUTIONS,
};
