/**
 * [P3-194 2026-11-02] `create_pdf` produced NO FILE AT ALL on every machine that
 * has a Unicode TTF — two stacked faults, the first one hiding the second.
 *
 * Fleet evidence (DavidParker system/failure-log.jsonl, 2026-11-02T04:23:31Z,
 * verbatim): a self-test PDF request came back as
 *
 *   PDF creation failed: Traceback …
 *     File "…/yoy_mm_….py", line 86, in <module>  pdf.add_page()
 *     …
 *     fpdf.errors.FPDFException: Undefined font: yoyuniI — Use built-in fonts
 *     or FPDF.add_font() beforehand
 *
 * FAULT 1 — styles. The generated script registers only `""` (regular) and
 * `"B"` (bold) for the embedded `YoyUni` TTF, but `header()` and `footer()` call
 * `set_font(_FONT_NAME, "I", 8)`. fpdf2 raises for a face that was never
 * registered, and the footer runs on EVERY page break — the script calls
 * `add_page()` twice unconditionally (title page + content page), so 100 % of
 * PDFs died on the fleet's macOS box (Arial Unicode is present) and on Windows
 * (Deng/msyh/SimHei present). The Helvetica path was the only one that worked,
 * i.e. the tool was broken exactly where the Unicode fix was needed.
 *
 * FAULT 2 — `_render_table`. It was monkey-patched onto the class at the BOTTOM
 * of the script, but the parse loop calls `pdf._render_table(table_rows)` the
 * moment a markdown table ends. Fault 1 masked it; with fault 1 fixed every
 * PDF containing a table raised
 *   AttributeError: 'YOYPdf' object has no attribute '_render_table'
 * and again never wrote a file. (Proven live in this commit's development —
 * the traceback named line 110, before the attach at the bottom.)
 *
 * The fix: register all four faces and degrade an unavailable STYLE (never the
 * document), and attach the table renderer before the loop that calls it.
 *
 * NOTE: vitest globals (describe/it/expect) come from the repo vitest config —
 * do NOT require("vitest").
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const REPO = path.resolve(__dirname, "../../..");
// [C638] create_pdf extracted to creative-python-office-family.js (verbatim) — read the real home.
const SRC = path.join(REPO, "src/tool-handlers/creative-python-office-family.js");
const { applyCreativePythonOfficeFamily } = require(SRC);

/**
 * [2026-11-20 debt longfn 8.2] The fpdf template moved out of a source-text
 * heredoc into module-level consts composed at runtime. Scraping the source
 * text would now pin the SHAPE of the source, not the script python runs.
 * Capture the script the RUNTIME actually emits (the recorded-stub technique
 * w1117 already uses) — every assertion below is unchanged.
 */
async function capturePdfScript() {
  let captured = null;
  function TE() {}
  applyCreativePythonOfficeFamily(TE);
  const ex = new TE();
  ex._downloadsDir = () => os.tmpdir();
  ex._notifyFileSaved = async () => {};
  ex._runPythonFile = async (script) => {
    captured = script;
    return { ok: false, output: "", error: "capture-only" };
  };
  await ex._createPdf({
    title: "Restart Self-Test Report 2026-11-02",
    content:
      "# Head\n\n重啟後自我測試 — 2026-11-02\n\n- Shell: PASS\n- 檔案讀寫: PASS\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nEnd paragraph.",
  });
  expect(typeof captured).toBe("string");
  expect(captured).toContain("from fpdf import FPDF");
  expect(captured).not.toContain("${");
  return captured;
}

/** Fill the three `${JSON.stringify(...)}` slots the template expects. */
function render(script, { title, content, outFile }) {
  const out = script
    .split("${JSON.stringify(title)}")
    .join(JSON.stringify(title))
    .split("${JSON.stringify(content)}")
    .join(JSON.stringify(content))
    .split("${JSON.stringify(outFile)}")
    .join(JSON.stringify(outFile));
  expect(out).not.toContain("${");
  return out;
}

function pythonWithFpdf() {
  const candidates = [
    "/opt/homebrew/bin/python3",
    path.join(os.homedir(), "YOY/DavidParker/system/venv/bin/python"),
    "/usr/local/bin/python3",
    "/usr/bin/python3",
  ];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ["-c", "import fpdf"], { stdio: "ignore", timeout: 15000 });
      return bin;
    } catch (_) {
      /* try next */
    }
  }
  return null;
}

const PY = pythonWithFpdf();
const live = PY ? it : it.skip;

function runScript(script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-194-"));
  const py = path.join(dir, "gen.py");
  const outFile = path.join(dir, "out.pdf");
  // [2026-11-20] captured scripts arrive fully rendered — point out_file at this
  // run's sandbox (render() below is a harmless no-op on them).
  script = script.replace(/^out_file = .*$/m, "out_file = " + JSON.stringify(outFile));
  fs.writeFileSync(
    py,
    render(script, {
      title: "Restart Self-Test Report 2026-11-02",
      content:
        "# Head\n\n重啟後自我測試 — 2026-11-02\n\n- Shell: PASS\n- 檔案讀寫: PASS\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nEnd paragraph.",
      outFile,
    }),
  );
  let stdout = "";
  let failed = null;
  try {
    stdout = execFileSync(PY, [py], { timeout: 60000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    failed = e;
    stdout = String((e.stdout || "") + (e.stderr || ""));
  }
  const exists = fs.existsSync(outFile);
  const size = exists ? fs.statSync(outFile).size : 0;
  return { stdout, failed, exists, size, outFile };
}

describe("P3-194 create_pdf — every font face it asks for must exist", () => {
  it("S1: the embedded TTF is registered for all four faces, not just regular+bold", async () => {
    const script = await capturePdfScript();
    expect(script).toMatch(/for _st in \("", "B", "I", "BI"\):/);
    // A registered face set must be tracked so the header/footer can degrade.
    expect(script).toMatch(/_FONT_STYLES = \{"", "B", "I", "BI"\}/);
    expect(script).toMatch(/if "" in _faces:/);
  });

  it("S2: header()/footer() never call set_font with a raw style — they go through the guard", async () => {
    const script = await capturePdfScript();
    // The guard itself may call set_font; nothing else may pass a style directly.
    expect(script).toMatch(/def _safe_font\(self, style, size\):/);
    expect(script).toMatch(/if style and style not in _FONT_STYLES:\n(\s+)style = ""/);
    const directStyled = script.match(/set_font\(_FONT_NAME, "I"/g) || [];
    expect(directStyled).toHaveLength(0);
    expect((script.match(/self\._safe_font\("I", 8\)/g) || []).length).toBe(2);
  });

  it("S3: the table renderer is attached BEFORE the loop that calls it", async () => {
    const script = await capturePdfScript();
    const attach = script.indexOf("YOYPdf._render_table = _render_table");
    const firstCall = script.indexOf("pdf._render_table(table_rows)");
    const loop = script.indexOf("lines = content_text.split(chr(10))");
    expect(attach).toBeGreaterThan(-1);
    expect(firstCall).toBeGreaterThan(-1);
    expect(loop).toBeGreaterThan(-1);
    expect(attach).toBeLessThan(loop);
    expect(attach).toBeLessThan(firstCall);
    // The old bottom-of-file monkey patch must be gone (it was the bug).
    expect(script).not.toMatch(/# Monkey-patch render_table/);
  });

  live("L1: a real run writes a real PDF (CJK + table) instead of raising FPDFException", async () => {
    const r = runScript(await capturePdfScript());
    expect(r.stdout.trim().startsWith("OK:")).toBe(true);
    expect(r.stdout).not.toContain("Traceback");
    expect(r.exists).toBe(true);
    expect(r.size).toBeGreaterThan(2000);
    // More than one page => header()/footer() really ran on a page break.
    const bytes = fs.readFileSync(r.outFile);
    expect((bytes.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length).toBeGreaterThanOrEqual(2);
  });

  live("L2: TEETH — the pre-fix shape (only regular+bold registered) still dies", async () => {
    const broken = (await capturePdfScript())
      .split('for _st in ("", "B", "I", "BI"):')
      .join('for _st in ("", "B"):')
      .split('_FONT_STYLES = {"", "B", "I", "BI"}')
      .join('_FONT_STYLES = {"", "B", "I", "BI"}')
      .split("if style and style not in _FONT_STYLES:")
      .join("if False:")
      .split('self._safe_font("I", 8)')
      .join('self.set_font(_FONT_NAME, "I", 8)');
    const r = runScript(broken);
    expect(r.exists).toBe(false);
    expect(r.stdout).toMatch(/Undefined font: yoyuniI/);
  });

  live("L3: TEETH — without the early attach, a table still blows up (fault 2 is real)", async () => {
    const broken = (await capturePdfScript()).split("YOYPdf._render_table = _render_table").join("pass");
    const r = runScript(broken);
    expect(r.exists).toBe(false);
    expect(r.stdout).toMatch(/_render_table/);
    expect(r.stdout).toMatch(/AttributeError/);
  });
});
