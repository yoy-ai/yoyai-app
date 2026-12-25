/**
 * DOC family — create_document
 * Byte-verbatim extracted from creative-tools.js - AME Cycle 118
 * Methods: _createDocument
 * Module deps: capabilityProbe/_safeStem lazy+warn with fallback semantics identical to
 * the original creative-tools.js head (W50 idiom); ERROR_SOURCE derived verbatim.
 * All other requires (os/path/fs/image-enrichment) inline in zone; state via this.*
 * (_appCtrl/_downloadsDir/_getMimeType/_notifyFileSaved live on the prototype in
 * creative-io-infra.js — C113 lineage, runtime resolution, wiring order irrelevant).
 */
let capabilityProbe = null;
try {
  capabilityProbe = require("../capability-probe");
} catch (e) {
  console.warn("[tool-handlers:creative-doc-family]", e);
} // lazy load — verbatim fallback from head L11
const ERROR_SOURCE = (capabilityProbe && capabilityProbe.ERROR_SOURCE) || {
  ASSISTANT_REASONING: "assistant_reasoning",
  TOOL_RUNTIME: "tool_runtime",
  LOCAL_ENVIRONMENT: "local_environment",
  EXTERNAL_WEB: "external_web",
  PERMISSION_SECURITY: "permission_security",
  USER_INPUT: "user_input",
  EXTERNAL_API: "external_api",
};
let _safeStem;
try {
  ({ safeStem: _safeStem } = require("../runtime/filename-safe"));
} catch (e) {
  /* optional module — non-fatal, keep string fallback */ _safeStem = (n, f) => String(n || f || "file");
} // verbatim fallback from head L31

function applyDocFamily(ToolExecutor) {
  ToolExecutor.prototype._createDocument = async function (args) {
    // [2026-10-14 review] content is reassigned below (resolveDocImages / IMAGE_QUERY strip)
    // — was `const` destructured → TypeError on every docx containing IMAGE_QUERY[ →
    // image-document generation crashed. Declared as let now.
    const { title, output_path, template } = args || {};
    let content = args?.content;
    const _dsc = require("./doc-disclaimer").makeDocDisclaimer(this);
    const theFmt = args?.format || "docx";
    if (!content) return { success: false, error: "format and content are required." };

    // ── Preflight: check theFmt support BEFORE promising anything (Issue #7) ──
    const preflight = capabilityProbe.documentFormatPreflight(theFmt);
    if (!preflight.ok) {
      return {
        success: false,
        error: `Cannot create ${theFmt.toUpperCase()} file: ${preflight.reason}`,
        suggestion:
          theFmt === "pdf"
            ? 'Try format "docx" instead — same content, opens in Word/Pages/Preview.'
            : 'Try format "odt" as an alternative.',
        failCode: preflight.failCode || capabilityProbe.FAIL.UNAVAILABLE,
        errorSource: ERROR_SOURCE.LOCAL_ENVIRONMENT,
      };
    }

    const os = require("os");
    const p = require("path");
    const boundary = require("../runtime/util/boundary-fs");
    const ca = this._appCtrl();
    const outDir = this._downloadsDir();

    // ── P1: Inline document images (IMAGE_QUERY placeholders → local embeds) ──
    // Only DOCX generator understands markdown image embeds; PDF/PPTX get P2.
    if (theFmt === "docx" && content && content.includes("IMAGE_QUERY[")) {
      try {
        const { resolveDocImages } = require("../ai/image-enrichment.js");
        content = await resolveDocImages(content);
      } catch (_imgErr) {
        // enrichment unavailable — best-effort strip instead
        try {
          content = content.replace(/IMAGE_QUERY\[[^\]]*\]/g, "");
        } catch {
          /* strip failed — keep raw content, non-fatal */
        }
      }
    }
    const _cleanTitle =
      title && title.length > 2 && !/^(created?|document|untitled|new?|file|pdf|report|output)$/i.test(title.trim())
        ? title.trim()
        : "YOY-Report-" + Date.now();
    const safeName = _safeStem(_cleanTitle, "YOY-Report-" + Date.now());
    // Normalise output_path: expand ~, resolve to absolute, ensure parent dir exists.
    // AI models often pass ~ paths or relative paths that would cause ENOENT in Python.
    const rawOutPath = output_path ? p.resolve(output_path.replace(/^~(?=$|[/\\])/, os.homedir())) : null;
    if (rawOutPath) boundary.mkdirp(p.dirname(rawOutPath));
    let outFile = rawOutPath || p.join(outDir, `${safeName}.${theFmt}`);
    // FIX: Always enforce correct file extension so Telegram/MIME detection works
    if (outFile && !outFile.toLowerCase().endsWith("." + theFmt)) {
      outFile = outFile + "." + theFmt;
    }

    try {
      // DOCX / ODT — use python-docx inline (YOY-branded professional template)
      // ── Design System: 5 Template Presets ──
      const DOCX_TEMPLATES = {
        professional: {
          accentHex: "1B3A5C",
          bodyColor: [0x33, 0x33, 0x33],
          titleColor: [0x1b, 0x3a, 0x5c],
          subtitleColor: [0x99, 0x99, 0x99],
          tableBg: "1B3A5C",
          tableHeaderText: [0xff, 0xff, 0xff],
          bodyFont: "Calibri",
          titleSize: 18,
          bodySize: 11,
          margins: [2.0, 2.0, 2.5, 2.5],
          lineSpacing: 1.4,
          hColors: [
            [0x1b, 0x3a, 0x5c],
            [0x1b, 0x3a, 0x5c],
            [0x37, 0x41, 0x51],
          ],
          hSizes: [18, 14, 12],
        },
        modern: {
          accentHex: "6366F1",
          bodyColor: [0x1f, 0x29, 0x37],
          titleColor: [0x4f, 0x46, 0xe5],
          subtitleColor: [0x6b, 0x72, 0x80],
          tableBg: "6366F1",
          tableHeaderText: [0xff, 0xff, 0xff],
          bodyFont: "Segoe UI",
          titleSize: 20,
          bodySize: 10.5,
          margins: [1.8, 1.8, 2.2, 2.2],
          lineSpacing: 1.35,
          hColors: [
            [0x4f, 0x46, 0xe5],
            [0x63, 0x66, 0xf1],
            [0x1f, 0x29, 0x37],
          ],
          hSizes: [20, 15, 12],
        },
        executive: {
          accentHex: "1B3A5C",
          bodyColor: [0x21, 0x21, 0x21],
          titleColor: [0x1b, 0x3a, 0x5c],
          subtitleColor: [0x75, 0x75, 0x75],
          tableBg: "1B3A5C",
          tableHeaderText: [0xff, 0xff, 0xff],
          bodyFont: "Georgia",
          titleSize: 22,
          bodySize: 11,
          margins: [2.5, 2.5, 3.0, 3.0],
          lineSpacing: 1.5,
          hColors: [
            [0x1b, 0x3a, 0x5c],
            [0x37, 0x41, 0x51],
            [0x55, 0x55, 0x55],
          ],
          hSizes: [22, 16, 13],
        },
        minimal: {
          accentHex: "374151",
          bodyColor: [0x37, 0x41, 0x51],
          titleColor: [0x11, 0x18, 0x27],
          subtitleColor: [0x9c, 0xa3, 0xaf],
          tableBg: "F3F4F6",
          tableHeaderText: [0x37, 0x41, 0x51],
          bodyFont: "Helvetica",
          titleSize: 16,
          bodySize: 11,
          margins: [1.5, 1.5, 2.0, 2.0],
          lineSpacing: 1.3,
          hColors: [
            [0x11, 0x18, 0x27],
            [0x37, 0x41, 0x51],
            [0x55, 0x55, 0x55],
          ],
          hSizes: [16, 13, 11],
        },
        creative: {
          accentHex: "7C3AED",
          bodyColor: [0x1f, 0x29, 0x37],
          titleColor: [0x7c, 0x3a, 0xed],
          subtitleColor: [0x8b, 0x5c, 0xf6],
          tableBg: "7C3AED",
          tableHeaderText: [0xff, 0xff, 0xff],
          bodyFont: "Trebuchet MS",
          titleSize: 20,
          bodySize: 10.5,
          margins: [2.0, 2.0, 2.5, 2.5],
          lineSpacing: 1.35,
          hColors: [
            [0x7c, 0x3a, 0xed],
            [0x8b, 0x5c, 0xf6],
            [0x1f, 0x29, 0x37],
          ],
          hSizes: [20, 15, 12],
        },
      };
      const _tpl = args?.template || "professional";
      const _t = DOCX_TEMPLATES[_tpl] || DOCX_TEMPLATES.professional;
      // Logo path — shared across DOCX, PPTX, and PDF (was inside DOCX block, caused PDF crash)
      const _logoPath = require("path").join(
        require("path").dirname(require.resolve("../renderer/index.html")),
        "yoy-logo-title.png",
      );
      const _logoExists = require("fs").existsSync(_logoPath);

      // [win-sync w1134b] Real OpenDocument output. These formats used to be aliases of the OOXML path — a DOCX
      // container with an .odt extension, which strict consumers reject. writeOdf emits genuine ODF via odfpy
      // and fails honestly when odfpy is absent instead of writing a mislabeled file.
      if (theFmt === "odt" || theFmt === "ods" || theFmt === "odp") {
        const { writeOdf } = require("./creative-odf-writer");
        const odf = await writeOdf({ ctx: this, format: theFmt, outFile, content: String(content), theme: _t });
        if (!odf.ok) {
          return {
            success: false,
            error: odf.error,
            suggestion:
              "Install the OpenDocument writer (pip install odfpy) or request docx, xlsx or pptx instead — same content, no extra dependency.",
            failCode: capabilityProbe.FAIL.UNAVAILABLE,
            errorSource: ERROR_SOURCE.LOCAL_ENVIRONMENT,
          };
        }
        // [fix] `_succeed` was folded into _docGenRun's tail long before this branch existed — calling it threw
        // ReferenceError and made every ODT/ODS/ODP request fail after the file was already written.
        return await _verifiedSave.call(this, outFile, "\u{1F4C4}");
      }
      if (theFmt === "docx") {
        const script = `
import sys, re, os, datetime
try:
    from docx import Document
    from docx.shared import Pt, Inches, Cm, RGBColor
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.oxml.ns import nsdecls
    from docx.oxml import parse_xml

    doc = Document()

    # Page margins
    for section in doc.sections:
        section.top_margin = Cm(${_t.margins[0]})
        section.bottom_margin = Cm(${_t.margins[1]})
        section.left_margin = Cm(${_t.margins[2]})
        section.right_margin = Cm(${_t.margins[3]})

    # Default style
    style = doc.styles['Normal']
    style.font.name = 'Calibri'
    style.font.size = Pt(${_t.bodySize})
    style.font.color.rgb = RGBColor(${_t.bodyColor.join(",")})
    style.paragraph_format.space_after = Pt(6)
    style.paragraph_format.line_spacing = ${_t.lineSpacing}

    # Heading styles — YOY blue accent
    h_colors = [${_t.hColors.map((c) => "RGBColor(0x" + c.map((x) => x.toString(16).padStart(2, "0")).join(",0x") + ")").join(", ")}]
    h_sizes = [${_t.hSizes.join(", ")}]
    for lvl, (sz, clr) in enumerate(zip(h_sizes, h_colors), 1):
        hs = doc.styles[f'Heading {lvl}']
        hs.font.name = 'Calibri'
        hs.font.size = Pt(sz)
        hs.font.color.rgb = clr
        hs.font.bold = True
        hs.paragraph_format.space_before = Pt(18 if lvl == 1 else 14)
        hs.paragraph_format.space_after = Pt(8)

    # YOY Logo
    logo_path = ${JSON.stringify(_logoExists ? _logoPath : "")}
    if logo_path and os.path.exists(logo_path):
        lp = doc.add_paragraph()
        lp.alignment = WD_ALIGN_PARAGRAPH.LEFT
        lr = lp.add_run()
        lr.add_picture(logo_path, height=Cm(1.8))
        lp.paragraph_format.space_after = Pt(4)

    # Document title
    title_text = ${JSON.stringify(title || "Document")}
    tp = doc.add_paragraph()
    tp.alignment = WD_ALIGN_PARAGRAPH.LEFT
    tr = tp.add_run(title_text)
    tr.font.size = Pt(${_t.titleSize})
    tr.font.color.rgb = RGBColor(${_t.titleColor.join(",")})
    tr.font.bold = True
    tr.font.name = ${JSON.stringify(_t.bodyFont)}
    tp.paragraph_format.space_after = Pt(2)

    # Subtitle — date + YOY AI
    sp = doc.add_paragraph()
    sr = sp.add_run("Generated by YOY AI  \\u2022  " + datetime.datetime.now().strftime('%d %B %Y'))
    sr.font.size = Pt(10)
    sr.font.color.rgb = RGBColor(${_t.subtitleColor.join(",")})
    sr.font.name = 'Calibri'
    sp.paragraph_format.space_after = Pt(6)

    # Accent line under title
    bp = doc.add_paragraph()
    pPr = bp._p.get_or_add_pPr()
    pBdr = parse_xml('<w:pBdr ' + nsdecls("w") + '><w:bottom w:val="single" w:sz="8" w:space="1" w:color="${_t.accentHex}"/></w:pBdr>')
    pPr.append(pBdr)
    bp.paragraph_format.space_after = Pt(12)

    _BODY_PT = Pt(${_t.bodySize})
    _BODY_CLR = RGBColor(${_t.bodyColor.join(",")})
    _BODY_FONT = ${JSON.stringify(_t.bodyFont)}
    _SUB_CLR = RGBColor(${_t.subtitleColor.join(",")})
    _ACCENT_HEX = '${_t.accentHex}'
    _CODE_BG = 'F0F0F5'
    _QUOTE_CLR = RGBColor(${_t.subtitleColor.join(",")})
    _ALT_ROW_BG = 'F8F9FA'

    def _add_fmt(para, text):
        parts = re.split(r'(\\*\\*.*?\\*\\*|\\*[^*]+?\\*|\\[[^\\]]+\\]\\([^)]+\\))', text)
        for part in parts:
            if not part:
                continue
            if part.startswith('**') and part.endswith('**'):
                r = para.add_run(part[2:-2]); r.font.bold = True
                r.font.size = _BODY_PT; r.font.name = _BODY_FONT; r.font.color.rgb = _BODY_CLR
            elif part.startswith('*') and part.endswith('*') and not part.startswith('**'):
                r = para.add_run(part[1:-1]); r.font.italic = True
                r.font.size = _BODY_PT; r.font.name = _BODY_FONT; r.font.color.rgb = _BODY_CLR
            elif part.startswith('[') and '](' in part:
                m = re.match(r'\\[(.+?)\\]\\((.+?)\\)', part)
                if m:
                    r = para.add_run(m.group(1)); r.font.color.rgb = RGBColor(0x25, 0x63, 0xeb)
                    r.font.size = _BODY_PT; r.font.name = _BODY_FONT; r.font.underline = True
                else:
                    r = para.add_run(part); r.font.size = _BODY_PT; r.font.name = _BODY_FONT; r.font.color.rgb = _BODY_CLR
            else:
                r = para.add_run(part); r.font.size = _BODY_PT; r.font.name = _BODY_FONT; r.font.color.rgb = _BODY_CLR

    content_text = ${JSON.stringify(content)}
    lines = content_text.split(chr(10))
    # Sanitize Unicode chars that crash fpdf2 Helvetica font
    import unicodedata
    content_text = content_text.replace("\u2022", "-").replace("\u2014", "-").replace("\u2013", "-").replace("\u2018", "'").replace("\u2019", "'").replace("\u201c", """).replace("\u201d", """).replace("\u2026", "...")
    title_text = title_text.replace("\u2022", "-").replace("\u2014", "-").replace("\u2013", "-").replace("\u2018", "'").replace("\u2019", "'").replace("\u201c", """).replace("\u201d", """).replace("\u2026", "...")
    # NOTE: python-docx is fully Unicode-native, so unlike the PDF path there is
    # nothing to strip here. (The old ASCII coercion only ever existed to work
    # around fpdf2's Latin-1 core font.)
    idx = 0
    while idx < len(lines):
        line = lines[idx]
        s = line.strip()
        if not s:
            idx += 1; continue

        # Headings
        if s.startswith('#### '):
            doc.add_heading(s[5:], level=4); idx += 1; continue
        if s.startswith('### '):
            doc.add_heading(s[4:], level=3); idx += 1; continue
        if s.startswith('## '):
            doc.add_heading(s[3:], level=2); idx += 1; continue
        if s.startswith('# '):
            doc.add_heading(s[2:], level=1); idx += 1; continue

        # Code block (triple backtick)
        if s.startswith('\u0060\u0060\u0060'):
            if idx + 1 < len(lines):
                code_lines = []
                idx += 1
                while idx < len(lines) and not lines[idx].strip().startswith('\u0060\u0060\u0060'):
                    code_lines.append(lines[idx].strip())
                    idx += 1
                idx += 1
                cp = doc.add_paragraph()
                for cli, cline in enumerate(code_lines):
                    cr = cp.add_run(cline)
                    cr.font.name = 'Courier New'; cr.font.size = Pt(9); cr.font.color.rgb = RGBColor(0x33, 0x33, 0x33)
                    if cli < len(code_lines) - 1:
                        cr.add_break()
                cp.paragraph_format.space_before = Pt(6); cp.paragraph_format.space_after = Pt(6)
                cpPr = cp._p.get_or_add_pPr()
                cshd = parse_xml('<w:shd ' + nsdecls("w") + ' w:fill="' + _CODE_BG + '"/>')
                cpPr.append(cshd)
                continue

        # Blockquote (> text)
        if s.startswith('> '):
            qp = doc.add_paragraph()
            _add_fmt(qp, s[2:])
            qp.paragraph_format.left_indent = Inches(0.4)
            qp.paragraph_format.space_before = Pt(4); qp.paragraph_format.space_after = Pt(4)
            for run in qp.runs:
                run.font.italic = True; run.font.color.rgb = _QUOTE_CLR
            qpPr = qp._p.get_or_add_pPr()
            qpBdr = parse_xml('<w:pBdr ' + nsdecls("w") + '><w:left w:val="single" w:sz="12" w:space="4" w:color="' + _ACCENT_HEX + '"/></w:pBdr>')
            qpPr.append(qpBdr)
            idx += 1; continue

        # Bullet list (- or * item, but not ** bold)
        if s.startswith('- ') or (s.startswith('* ') and not s.startswith('** ')):
            bp = doc.add_paragraph(style='List Bullet')
            _add_fmt(bp, s[2:])
            idx += 1; continue


        # Numbered list (1. item)
        if re.match(r'^\\d+\\.\\s', s):
            np_ = doc.add_paragraph(style='List Number')
            _add_fmt(np_, re.sub(r'^\\d+\\.\\s', '', s))
            idx += 1; continue

        # Horizontal rule
        if s == '---' or s == '***':
            hp = doc.add_paragraph()
            hpPr = hp._p.get_or_add_pPr()
            hpBdr = parse_xml('<w:pBdr ' + nsdecls("w") + '><w:bottom w:val="single" w:sz="4" w:space="1" w:color="CCCCCC"/></w:pBdr>')
            hpPr.append(hpBdr)
            idx += 1; continue

        # Image: ![caption](path) — pure string parsing (NO regex = NO escaping issues)
        s_stripped = s.strip()
        _img_caption = None
        _img_path = None
        if s_stripped.startswith('![') and '](' in s_stripped and s_stripped.endswith(')'):
            _bracket_close = s_stripped.index('](')
            _paren_open = _bracket_close + 1
            _paren_close = s_stripped.rindex(')')
            if _paren_open < _paren_close:
                _img_caption = s_stripped[2:_bracket_close].strip()
                _img_path = os.path.expanduser(s_stripped[_paren_open+1:_paren_close].strip())
        if _img_caption is not None and _img_path:
            if not os.path.isabs(_img_path):
                _cand = os.path.join(os.getcwd(), _img_path)
                if os.path.exists(_cand):
                    _img_path = _cand
                else:
                    try:
                        _out_dir = os.path.dirname(os.path.abspath(__file__ or ''))
                    except Exception:
                        _out_dir = ''
                    if _out_dir and os.path.exists(os.path.join(_out_dir, _img_path)):
                        _img_path = os.path.join(_out_dir, _img_path)
            if os.path.exists(_img_path):
                try:
                    doc.add_picture(_img_path, width=Cm(15))
                    _cap_p = doc.add_paragraph()
                    _cap_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    _cap_r = _cap_p.add_run(_img_caption)
                    _cap_r.font.size = Pt(9)
                    _cap_r.font.italic = True
                    _cap_r.font.color.rgb = _SUB_CLR
                    _cap_p.paragraph_format.space_after = Pt(10)
                except Exception as _img_e:
                    _p = doc.add_paragraph()
                    _r = _p.add_run("[Image error: " + str(_img_e) + "]")
                    _r.font.color.rgb = RGBColor(0xcc, 0x00, 0x00)
                    _r.font.size = Pt(9)
            else:
                _p = doc.add_paragraph()
                _r = _p.add_run("[Image not found: " + _img_caption + "]")
                _r.font.color.rgb = RGBColor(0xcc, 0x00, 0x00)
                _r.font.size = Pt(9)
            idx += 1; continue
        # Table
        if s.startswith('|') and s.endswith('|') and idx + 1 < len(lines):
            nxt = lines[idx + 1].strip()
            if re.match(r'^\\|[\\s:|-]+\\|$', nxt):
                # Parse markdown table
                hdr = [c.strip() for c in s.strip('|').split('|')]
                rows_data = []
                j = idx + 2  # skip separator line
                while j < len(lines) and lines[j].strip().startswith('|') and lines[j].strip().endswith('|'):
                    row_cells = [c.strip() for c in lines[j].strip().strip('|').split('|')]
                    rows_data.append(row_cells)
                    j += 1
                ncols = max(len(hdr), max((len(r) for r in rows_data), default=0))
                tbl = doc.add_table(rows=1 + len(rows_data), cols=ncols)
                tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
                tbl.style = 'Table Grid'
                # Header row (blue background, white text)
                for ci, ct in enumerate(hdr[:ncols]):
                    cell = tbl.rows[0].cells[ci]
                    cell.text = ""
                    cp = cell.paragraphs[0]
                    cr = cp.add_run(re.sub(r"[*_]+", "", ct))
                    cr.font.bold = True; cr.font.size = Pt(10); cr.font.color.rgb = RGBColor(${_t.tableHeaderText.join(",")}); cr.font.name = "Calibri"
                    shd = parse_xml('<w:shd ' + nsdecls("w") + ' w:fill="${_t.tableBg}"/>')
                    cell._tc.get_or_add_tcPr().append(shd)
                # Data rows (alternating colors)
                for ri, rd in enumerate(rows_data):
                    for ci, cd in enumerate(rd[:ncols]):
                        cell = tbl.rows[ri + 1].cells[ci]
                        _add_fmt(cell.paragraphs[0], re.sub(r"[*_]+", "", cd))
                        for p in cell.paragraphs:
                            for run in p.runs:
                                run.font.size = Pt(10); run.font.name = _BODY_FONT
                        if ri % 2 == 1:
                            alt_shd = parse_xml('<w:shd ' + nsdecls("w") + ' w:fill="' + _ALT_ROW_BG + '"/>')
                            cell._tc.get_or_add_tcPr().append(alt_shd)
                idx = j; continue
            else:
                # Not a table — treat as paragraph
                para = doc.add_paragraph()
                _add_fmt(para, s)
                idx += 1; continue
        else:
            para = doc.add_paragraph()
            _add_fmt(para, s)
            idx += 1; continue

        # Default paragraph
        para = doc.add_paragraph()
        _add_fmt(para, s)
        idx += 1

    # Post-generation validation — fix any runs missing explicit font sizes
    _issues = 0
    for p in doc.paragraphs:
        for run in p.runs:
            if run.font.size is None:
                run.font.size = _BODY_PT
                run.font.name = _BODY_FONT
                _issues += 1
    for tbl_ in doc.tables:
        for row_ in tbl_.rows:
            for cell_ in row_.cells:
                for p in cell_.paragraphs:
                    for run in p.runs:
                        if run.font.size is None:
                            run.font.size = Pt(10)
                            _issues += 1
${_dsc.docx}
    doc.save(${JSON.stringify(outFile)})
    print('ok:' + ${JSON.stringify(outFile)})
except ImportError:
    print('err:python-docx not installed. Run: pip install python-docx')
except Exception as e:
    print('err:' + str(e))
`;
        return await _docGenRun.call(this, ca, script, outFile, "\u{1F4C4}", "", undefined, ["docx"]);
      }
      // XLSX / ODS — use openpyxl inline
      if (theFmt === "xlsx") {
        let rows;
        try {
          rows = JSON.parse(content);
        } catch {
          /* not JSON — wrap as single cell, expected */
          rows = [[content]];
        }
        const rowsJson = JSON.stringify(rows);
        const script = `
import sys, json
try:
    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = ${JSON.stringify(title || "Sheet1")}
    rows = json.loads(${JSON.stringify(rowsJson)})
    for row in rows:
        ws.append(row)
    wb.save(${JSON.stringify(outFile)})
    print('ok:' + ${JSON.stringify(outFile)})
except ImportError:
    print('err:openpyxl not installed. Run: pip install openpyxl')
except Exception as e:
    print('err:' + str(e))
`;
        return await _docGenRun.call(this, ca, script, outFile, "📊", "", undefined, ["openpyxl"]);
      }
      // PPTX / ODP — use python-pptx inline
      if (theFmt === "pptx") {
        const slides = content
          .split("\n---\n")
          .map((s) => s.trim())
          .filter(Boolean);
        const slidesJson = JSON.stringify(slides);
        const script = `
import sys, json
try:
    from pptx import Presentation
    from pptx.util import Inches, Pt, Emu
    from pptx.dml.color import RGBColor
    from pptx.enum.text import PP_ALIGN
    import datetime, os
    prs = Presentation()

    def _add_yoy_footer(slide):
        left = prs.slide_width - Inches(3.5)
        top = prs.slide_height - Inches(0.35)
        txBox = slide.shapes.add_textbox(left, top, Inches(3.3), Inches(0.3))
        tf = txBox.text_frame
        p = tf.paragraphs[0]
        p.alignment = PP_ALIGN.RIGHT
        r = p.add_run()
        r.text = 'Generated by YOY AI'
        r.font.size = Pt(8)
        r.font.color.rgb = RGBColor(153, 153, 153)
        ${_dsc.pptx}

    _logo_pptx = ${JSON.stringify(_logoExists ? _logoPath : "")}
    _has_logo = _logo_pptx and os.path.exists(_logo_pptx)
    slides = json.loads(${JSON.stringify(slidesJson)})
    for i, text in enumerate(slides):
        slide_layout = prs.slide_layouts[1]
        slide = prs.slides.add_slide(slide_layout)
        lines = text.split(chr(10))
        if slide.shapes.title:
            slide.shapes.title.text = lines[0]
            for para in slide.shapes.title.text_frame.paragraphs:
                for run in para.runs:
                    run.font.color.rgb = RGBColor(13, 71, 161)
                    run.font.bold = True
        if len(slide.placeholders) > 1:
            slide.placeholders[1].text = '\\n'.join(lines[1:])
        _add_yoy_footer(slide)
        if i == 0 and _has_logo:
            slide.shapes.add_picture(_logo_pptx, Inches(0.3), Inches(0.2), height=Inches(0.5))
    prs.save(${JSON.stringify(outFile)})
    print('ok:' + ${JSON.stringify(outFile)})
except ImportError:
    print('err:python-pptx not installed. Run: pip install python-pptx')
except Exception as e:
    print('err:' + str(e))
`;
        return await _docGenRun.call(this, ca, script, outFile, "📊", "", undefined, ["pptx"]);
      }
      // PDF — fpdf2 (pure Python, no LibreOffice needed)
      if (theFmt === "pdf") {
        const script = `
import sys, re
try:
    from fpdf import FPDF
    from fpdf.enums import XPos, YPos
    import datetime, os

    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.add_page()
    pdf.set_margins(20, 20, 20)

    title_text = ${JSON.stringify(title || "Document")}
    content_text = ${JSON.stringify(content)}

    # Sanitize Unicode chars that crash fpdf2 Helvetica font
    import unicodedata
    content_text = content_text.replace("\u2022", "-").replace("\u2014", "-").replace("\u2013", "-").replace("\u2018", "'").replace("\u2019", "'").replace("\u201c", """).replace("\u201d", """).replace("\u2026", "...")
    title_text = title_text.replace("\u2022", "-").replace("\u2014", "-").replace("\u2013", "-").replace("\u2018", "'").replace("\u2019", "'").replace("\u201c", """).replace("\u201d", """).replace("\u2026", "...")
    # Unicode-capable font. fpdf2's built-in Helvetica core font is Latin-1 only,
    # so non-Latin content (CJK, emoji, ...) used to be SILENTLY DELETED before it
    # ever reached the page -> the exported PDF looked empty / "corrupted".
    # Embed a real Unicode TTF instead; fall back to Helvetica only if none ships.
    _FONT_CANDIDATES = [
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "C:/Windows/Fonts/Deng.ttf",
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
    ]
    _FONT = "Helvetica"
    for _cand in _FONT_CANDIDATES:
        if os.path.exists(_cand):
            try:
                pdf.add_font("YoyUni", "", _cand)
                pdf.add_font("YoyUni", "B", _cand)
                _FONT = "YoyUni"
                break
            except Exception:
                continue

    # YOY Logo
    _logo_fp = ${JSON.stringify(_logoExists ? _logoPath : "")}
    if _logo_fp and os.path.exists(_logo_fp):
        pdf.image(_logo_fp, x=20, y=15, w=28)
        pdf.set_y(15 + 12)

    # Title
    pdf.set_font(_FONT, 'B', 18)
    pdf.set_text_color(13, 71, 161)
    pdf.multi_cell(0, 10, title_text, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(2)

    # Subtitle
    pdf.set_font(_FONT, '', 9)
    pdf.set_text_color(153, 153, 153)
    pdf.multi_cell(0, 5, 'Generated by YOY AI  -  ' + datetime.datetime.now().strftime('%d %B %Y'), new_x=XPos.LMARGIN, new_y=YPos.NEXT)
    pdf.ln(4)
    ${_dsc.pdf}

    # Horizontal rule
    pdf.set_draw_color(180, 180, 180)
    pdf.line(20, pdf.get_y(), pdf.w - 20, pdf.get_y())
    pdf.ln(6)

    # Content — parse markdown-like headings and paragraphs
    lines = content_text.split(chr(10))
    for line in lines:
        stripped = line.strip()
        if not stripped:
            pdf.ln(4)
        elif stripped.startswith('### '):
            pdf.set_font(_FONT, 'B', 12)
            pdf.set_text_color(50, 80, 120)
            pdf.multi_cell(0, 7, stripped[4:], new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            pdf.ln(2)
            pdf.set_text_color(30, 30, 30)
        elif stripped.startswith('## '):
            pdf.set_font(_FONT, 'B', 14)
            pdf.set_text_color(30, 60, 100)
            pdf.multi_cell(0, 8, stripped[3:], new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            pdf.ln(3)
            pdf.set_text_color(30, 30, 30)
        elif stripped.startswith('# '):
            pdf.set_font(_FONT, 'B', 16)
            pdf.set_text_color(20, 40, 80)
            pdf.multi_cell(0, 9, stripped[2:], new_x=XPos.LMARGIN, new_y=YPos.NEXT)
            pdf.ln(4)
            pdf.set_text_color(30, 30, 30)
        elif stripped.startswith('- ') or stripped.startswith('* '):
            pdf.set_font(_FONT, '', 11)
            pdf.multi_cell(0, 6, '  - ' + stripped[2:], new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        elif re.match(r'^\\d+\\.\\s', stripped):
            pdf.set_font(_FONT, '', 11)
            pdf.multi_cell(0, 6, '  ' + stripped, new_x=XPos.LMARGIN, new_y=YPos.NEXT)
        elif stripped.startswith('---') or stripped.startswith('==='):
            pdf.set_draw_color(200, 200, 200)
            pdf.line(20, pdf.get_y(), pdf.w - 20, pdf.get_y())
            pdf.ln(4)
        else:
            pdf.set_font(_FONT, '', 11)
            pdf.set_text_color(30, 30, 30)
            pdf.multi_cell(0, 6, stripped, new_x=XPos.LMARGIN, new_y=YPos.NEXT)

    pdf.output(${JSON.stringify(outFile)})
    print('ok:' + ${JSON.stringify(outFile)})
except ImportError as e:
    print('err:fpdf2 not installed — ' + str(e))
except Exception as e:
    print('err:' + str(e))
`;
        return await _docGenRun.call(this, ca, script, outFile, "📄", "PDF: ", ERROR_SOURCE.TOOL_RUNTIME, ["fpdf"]);
      }
      return {
        success: false,
        error: `Format '${theFmt}' not supported. Supported: docx, odt, xlsx, ods, pptx, odp, pdf`,
      };
    } catch (e) {
      return { success: false, error: "create_document error: " + e.message };
    }
  };
}

/**
 * Single owner of the doc-generator run tail — was 4 verbatim-copied blocks
 * (docx/xlsx/pptx/pdf) plus the _succeed closure, the CC38 driver in
 * _createDocument. Runs the inline python, translates a failed run into the
 * family error shape (errPrefix/errorSource reproduce the PDF variant), then
 * returns the verified-save result. Behaviour byte-equivalent to the 5 sites
 * it replaces. INSTRUMENTATION: no behaviour change
 */
async function _docGenRun(ca, script, outFile, icon, errPrefix, errorSource, requiredModules) {
  // [fix] `theFmt` is NOT in scope here (this is a module-level helper) — reading it threw ReferenceError on every
  // document format. The caller now passes the module list it already knows.
  const res = await ca.executePython(script, 120000, Array.isArray(requiredModules) ? requiredModules : []);
  if (!res.ok || !res.output.startsWith("ok:"))
    return {
      success: false,
      error: (errPrefix || "") + (res.output.replace("err:", "") || res.error),
      ...(errorSource ? { errorSource } : {}),
    };
  const p = require("path");
  const boundary = require("../runtime/util/boundary-fs");
  if (!boundary.exists(outFile))
    return {
      success: false,
      error: `File was not created at expected path: ${outFile}`,
      failCode: capabilityProbe.FAIL.VERIFICATION_FAILED,
      errorSource: ERROR_SOURCE.TOOL_RUNTIME,
    };
  return await _verifiedSave.call(this, outFile, icon);
}

/**
 * [fix] Single owner of the verified-save result (existence check + notify + attachment shape). _docGenRun used to
 * inline this; the ODF branch needs the identical tail, and duplicating it is how the two drift apart.
 */
async function _verifiedSave(outFile, icon) {
  if (!boundaryExists(outFile)) {
    return {
      success: false,
      error: `File was not created at expected path: ${outFile}`,
      failCode: capabilityProbe.FAIL.VERIFICATION_FAILED,
      errorSource: ERROR_SOURCE.TOOL_RUNTIME,
    };
  }
  const p = require("path");
  await this._notifyFileSaved(outFile, p.basename(outFile));
  return {
    success: true,
    path: outFile,
    verified: true,
    outcome: "saved",
    message: `${icon} ${p.basename(outFile)} saved → ${outFile}`,
    attachments: [{ type: "file", path: outFile, name: p.basename(outFile), mimeType: this._getMimeType(outFile) }],
  };
}

function boundaryExists(p) {
  try {
    return require("../runtime/util/boundary-fs").exists(p);
  } catch (e) {
    // expected: boundary module is always present in the app; a unit-test tree may lack it and the fs check is
    // equivalent there (this helper only answers "does the file exist").
    return require("fs").existsSync(p);
  }
}

module.exports = { applyDocFamily };
