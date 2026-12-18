/**
 * creative-odf-writer — real OpenDocument output for create_document
 *
 * Why this file exists (Boss 2026-11-30): the odt/ods/odp "formats" used to be
 * aliases of the OOXML path — python-docx / openpyxl / python-pptx wrote the
 * file and the .odt/.ods/.odp extension was simply appended, so the product
 * shipped a DOCX container named .odt. Strict consumers reject that; it is a
 * lie in the extension, not format support.
 *
 * This writer produces genuine ODF (mimetype application/vnd.oasis.
 * opendocument.*, content.xml + styles.xml) via odfpy — in-process, no
 * LibreOffice binary required.
 *
 * Honest failure contract: if odfpy is missing the tool returns a capability
 * error naming the module. It never writes a mislabeled file again.
 */
const ODF_KIND = { odt: "text", ods: "spreadsheet", odp: "presentation" };

/** Normalise the DOCX template theme into ODF style inputs. */
function themeFor(theme) {
  const t = theme || {};
  return {
    accent: String(t.accentHex || "1B3A5C").replace("#", ""),
    body: t.bodyFont || "Calibri",
    titleSize: Number(t.titleSize) || 18,
    bodySize: Number(t.bodySize) || 11,
    tableBg: String(t.tableBg || "1B3A5C").replace("#", ""),
  };
}

function pyStr(v) {
  return JSON.stringify(String(v));
}

/** Shared python helper block: style factory + markdown inline runs. */
const PY_COMMON = `
def _st(doc, name, family, **props):
    s = Style(name=name, family=family)
    tp, pp = {}, {}
    for k, v in props.items():
        if k in ('fontsize', 'fontfamily', 'color', 'fontweight', 'fontstyle'):
            tp[k] = v
        else:
            pp[k] = v
    if tp:
        s.addElement(TextProperties(**tp))
    if pp:
        s.addElement(ParagraphProperties(**pp))
    doc.automaticstyles.addElement(s)
    return name

def _cell(doc, name, bg=None, padding='0.06in', border='0.5pt solid #cccccc'):
    s = Style(name=name, family='table-cell')
    kw = {'padding': padding, 'border': border}
    if bg:
        kw['backgroundcolor'] = bg
    s.addElement(TableCellProperties(**kw))
    doc.automaticstyles.addElement(s)
    return name
`;

// ── ODT ──────────────────────────────────────────────────────────────────────
function odtScript(outFile, content, th) {
  return `
import sys, re
try:
    from odf.opendocument import OpenDocumentText
    from odf.text import P, Span
    from odf.style import (Style, TextProperties, ParagraphProperties, TableCellProperties)
    from odf.table import Table, TableRow, TableCell, TableColumn
except ImportError:
    print('err:odfpy not installed. Run: pip install odfpy')
    sys.exit(0)

OUT = ${pyStr(outFile)}
ACCENT = '#${th.accent}'
BODY_FONT = ${pyStr(th.body)}
TABLE_BG = '#${th.tableBg}'
TITLE_PT = ${th.titleSize}
BODY_PT = ${th.bodySize}
CONTENT = ${pyStr(content)}

doc = OpenDocumentText()
${PY_COMMON}
_st(doc, 'TitleStyle', 'paragraph', fontsize='%dpt' % (TITLE_PT * 1.6), fontfamily=BODY_FONT, fontweight='bold', color=ACCENT, margintop='0.2in', marginbottom='0.15in')
_st(doc, 'H1Style', 'paragraph', fontsize='%dpt' % TITLE_PT, fontfamily=BODY_FONT, fontweight='bold', color=ACCENT, margintop='0.18in', marginbottom='0.1in')
_st(doc, 'H2Style', 'paragraph', fontsize='%dpt' % max(12, TITLE_PT - 4), fontfamily=BODY_FONT, fontweight='bold', color=ACCENT, margintop='0.14in', marginbottom='0.08in')
_st(doc, 'H3Style', 'paragraph', fontsize='%dpt' % max(11, TITLE_PT - 6), fontfamily=BODY_FONT, fontweight='bold', color='#374151', margintop='0.1in', marginbottom='0.06in')
_st(doc, 'BodyStyle', 'paragraph', fontsize='%dpt' % BODY_PT, fontfamily=BODY_FONT, lineheight='140%', marginbottom='0.08in')
_st(doc, 'BulletStyle', 'paragraph', fontsize='%dpt' % BODY_PT, fontfamily=BODY_FONT, marginleft='0.3in', marginbottom='0.04in')
_st(doc, 'CellPara', 'paragraph', fontsize='10pt', fontfamily=BODY_FONT)
_st(doc, 'CellHeadPara', 'paragraph', fontsize='10pt', fontfamily=BODY_FONT, fontweight='bold', color='#ffffff')
_cell(doc, 'HeadCell', bg=TABLE_BG)
_cell(doc, 'DataCell')
_cell(doc, 'AltCell', bg='#F5F7FA')
_st(doc, 'BoldRun', 'text', fontweight='bold')
_st(doc, 'ItalRun', 'text', fontstyle='italic')

def runs(par, text):
    for piece in re.split(r'(\\*\\*[^*]+\\*\\*|\\*[^*]+\\*)', text):
        if not piece:
            continue
        if piece.startswith('**') and piece.endswith('**') and len(piece) > 4:
            par.addElement(Span(text=piece[2:-2], stylename='BoldRun'))
        elif piece.startswith('*') and piece.endswith('*') and len(piece) > 2:
            par.addElement(Span(text=piece[1:-1], stylename='ItalRun'))
        else:
            par.addElement(Span(text=piece))

def para(text, style='BodyStyle', prefix=None):
    p = P(stylename=style)
    if prefix:
        p.addElement(Span(text=prefix))
    runs(p, text)
    doc.text.addElement(p)

lines = [l.rstrip() for l in CONTENT.splitlines()]
i = 0
if lines and lines[0].strip():
    p = P(stylename='TitleStyle')
    p.addElement(Span(text=lines[0].lstrip('# ').strip()))
    doc.text.addElement(p)
    i = 1

while i < len(lines):
    s = lines[i].strip()
    if not s:
        i += 1
        continue
    m = re.match(r'^(#{1,6})\\s+(.*)$', s)
    if m:
        lvl = len(m.group(1))
        style = 'H1Style' if lvl <= 2 else ('H2Style' if lvl == 3 else 'H3Style')
        p = P(stylename=style)
        p.addElement(Span(text=m.group(2).strip()))
        doc.text.addElement(p)
        i += 1
        continue
    if s.startswith('|') and i + 1 < len(lines) and re.match(r'^\\|?[\\s:|-]+\\|?$', lines[i + 1].strip()):
        hdr = [c.strip() for c in s.strip('|').split('|')]
        i += 2
        rows = []
        while i < len(lines) and lines[i].strip().startswith('|'):
            rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
            i += 1
        ncols = max([len(hdr)] + [len(r) for r in rows])
        tbl = Table(name='T%d' % (abs(hash(s)) % 99999))
        for _ in range(ncols):
            tbl.addElement(TableColumn())
        r0 = TableRow()
        for ci in range(ncols):
            cell = TableCell(stylename='HeadCell')
            cp = P(stylename='CellHeadPara')
            cp.addElement(Span(text=hdr[ci] if ci < len(hdr) else ''))
            cell.addElement(cp)
            r0.addElement(cell)
        tbl.addElement(r0)
        for ri, rd in enumerate(rows):
            r = TableRow()
            for ci in range(ncols):
                cell = TableCell(stylename=('AltCell' if ri % 2 == 1 else 'DataCell'))
                cp = P(stylename='CellPara')
                cp.addElement(Span(text=rd[ci] if ci < len(rd) else ''))
                cell.addElement(cp)
                r.addElement(cell)
            tbl.addElement(r)
        doc.text.addElement(tbl)
        doc.text.addElement(P())
        continue
    if re.match(r'^[-*\u2022]\\s+', s):
        para(re.sub(r'^[-*\u2022]\\s+', '', s), 'BulletStyle', prefix='\u2022  ')
        i += 1
        continue
    para(s)
    i += 1

doc.save(OUT)
print('ok:' + OUT)
`;
}

// ── ODS ──────────────────────────────────────────────────────────────────────
function odsScript(outFile, content, th) {
  return `
import sys, re, json
try:
    from odf.opendocument import OpenDocumentSpreadsheet
    from odf.table import Table, TableRow, TableCell, TableColumn
    from odf.text import P, Span
    from odf.style import Style, TableCellProperties, ParagraphProperties, TextProperties
except ImportError:
    print('err:odfpy not installed. Run: pip install odfpy')
    sys.exit(0)

OUT = ${pyStr(outFile)}
TABLE_BG = '#${th.tableBg}'
BODY_FONT = ${pyStr(th.body)}
RAW = ${pyStr(content)}

rows = None
try:
    parsed = json.loads(RAW)
    if isinstance(parsed, dict) and isinstance(parsed.get('rows'), list):
        hdr = list(map(str, parsed.get('headers') or []))
        body = [[('' if v is None else str(v)) for v in r] for r in parsed['rows']]
        rows = ([hdr] if hdr else []) + body
    elif isinstance(parsed, list):
        rows = [[('' if v is None else str(v)) for v in r] if isinstance(r, list) else [str(r)] for r in parsed]
except Exception:
    rows = None

if not rows:
    md = [l.strip() for l in RAW.splitlines() if l.strip().startswith('|')]
    md = [l for l in md if not re.match(r'^[\\s:|-]+$', l.strip('|'))]
    if len(md) >= 1:
        rows = [[c.strip() for c in l.strip().strip('|').split('|')] for l in md]
    else:
        rows = [[c.strip() for c in l.split(',')] for l in RAW.splitlines() if l.strip()]
if not rows:
    rows = [['']]

doc = OpenDocumentSpreadsheet()
head = Style(name='HeadCell', family='table-cell')
head.addElement(TableCellProperties(backgroundcolor=TABLE_BG, padding='0.04in', border='0.5pt solid #cccccc'))
headp = Style(name='HeadPara', family='paragraph')
headp.addElement(ParagraphProperties(textalign='center'))
headp.addElement(TextProperties(fontweight='bold', color='#ffffff', fontsize='10pt', fontfamily=BODY_FONT))
data = Style(name='DataCell', family='table-cell')
data.addElement(TableCellProperties(padding='0.04in', border='0.5pt solid #cccccc'))
datap = Style(name='DataPara', family='paragraph')
datap.addElement(TextProperties(fontsize='10pt', fontfamily=BODY_FONT))
for s in (head, headp, data, datap):
    doc.automaticstyles.addElement(s)

tbl = Table(name='Sheet1')
ncols = max(len(r) for r in rows)
for _ in range(ncols):
    tbl.addElement(TableColumn())
for ri, r in enumerate(rows):
    tr = TableRow()
    for ci in range(ncols):
        val = r[ci] if ci < len(r) else ''
        numeric = bool(re.match(r'^-?\\d+([.,]\\d+)?$', val))
        cell = TableCell(stylename=('HeadCell' if ri == 0 else 'DataCell'))
        if numeric:
            cell.setAttribute('valuetype', 'float')
            cell.setAttribute('value', val.replace(',', ''))
        else:
            cell.setAttribute('valuetype', 'string')
        p = P(stylename=('HeadPara' if ri == 0 else 'DataPara'))
        p.addElement(Span(text=val))
        cell.addElement(p)
        tr.addElement(cell)
    tbl.addElement(tr)

doc.spreadsheet.addElement(tbl)
doc.save(OUT)
print('ok:' + OUT)
`;
}

// ── ODP ──────────────────────────────────────────────────────────────────────
function odpScript(outFile, content, th) {
  return `
import sys, re
try:
    from odf.opendocument import OpenDocumentPresentation
    from odf.draw import Page, Frame, TextBox
    from odf.text import P, Span
    from odf.style import (Style, TextProperties, ParagraphProperties, DrawingPageProperties,
                           PageLayout, PageLayoutProperties, MasterPage, GraphicProperties)
except ImportError:
    print('err:odfpy not installed. Run: pip install odfpy')
    sys.exit(0)

OUT = ${pyStr(outFile)}
ACCENT = '#${th.accent}'
BODY_FONT = ${pyStr(th.body)}
TITLE_PT = ${th.titleSize}
BODY_PT = ${th.bodySize}
CONTENT = ${pyStr(content)}

doc = OpenDocumentPresentation()

# A draw:page needs a master page; LibreOffice refuses a presentation without one.
_layout = PageLayout(name='YOYLayout')
_layout.addElement(PageLayoutProperties(pagewidth='11in', pageheight='8.5in'))
doc.automaticstyles.addElement(_layout)
_master = MasterPage(name='Default', pagelayoutname=_layout)
doc.masterstyles.addElement(_master)

def _pstyle(name, size, color, bold=False, mb='0.08in'):
    s = Style(name=name, family='paragraph')
    tp = {'fontsize': '%dpt' % size, 'fontfamily': BODY_FONT, 'color': color}
    if bold:
        tp['fontweight'] = 'bold'
    s.addElement(TextProperties(**tp))
    s.addElement(ParagraphProperties(marginbottom=mb))
    doc.automaticstyles.addElement(s)
    return name

_pstyle('SlideTitle', TITLE_PT, ACCENT, bold=True, mb='0.25in')
_pstyle('SlideBody', BODY_PT, '#333333', mb='0.14in')
_pstyle('CoverTitle', TITLE_PT + 12, ACCENT, bold=True, mb='0.3in')
_pstyle('CoverSub', max(11, BODY_PT), '#666666')

# Text frames must not inherit LibreOffice's default object fill (it renders as
# a green box); an explicit no-fill graphic style keeps slides clean.
_gr = Style(name='NoFill', family='graphic')
_gr.addElement(GraphicProperties(fill='none', stroke='none'))
doc.automaticstyles.addElement(_gr)

pages = []
cur = None
for raw in CONTENT.splitlines():
    s = raw.strip()
    if not s:
        continue
    m = re.match(r'^#{1,2}\\s+(.*)$', s)
    if m:
        if cur is not None:
            pages.append(cur)
        cur = {'title': m.group(1).strip(), 'bullets': []}
        continue
    if s == '---':
        if cur is not None:
            pages.append(cur)
        cur = None
        continue
    if cur is None:
        cur = {'title': None, 'bullets': []}
    cur['bullets'].append(re.sub(r'^[-*\u2022]\\s+', '', s))
if cur is not None:
    pages.append(cur)
if not pages:
    pages = [{'title': 'Presentation', 'bullets': [CONTENT.strip()[:400]]}]

for idx, spec in enumerate(pages, start=1):
    pg = Page(name='page%d' % idx, masterpagename='Default')
    tbox = TextBox()
    tframe = Frame(stylename=_gr, width='9.2in', height='1.3in', x='0.6in', y='0.5in')
    tframe.addElement(tbox)
    tp = P(stylename=('CoverTitle' if len(pages) == 1 else 'SlideTitle'))
    tp.addElement(Span(text=(spec['title'] or 'Slide %d' % idx)))
    tbox.addElement(tp)
    pg.addElement(tframe)
    if spec['bullets']:
        bbox = TextBox()
        bframe = Frame(stylename=_gr, width='9.2in', height='4.8in', x='0.6in', y='1.9in')
        bframe.addElement(bbox)
        for text in spec['bullets'][:18]:
            bp = P(stylename='SlideBody')
            bp.addElement(Span(text='\u2022  ' + text))
            bbox.addElement(bp)
        pg.addElement(bframe)
    doc.presentation.addElement(pg)

doc.save(OUT)
print('ok:' + OUT)
`;
}

/**
 * Write a real ODF file.
 * @param {object} opts
 * @param {object} opts.ctx      ToolExecutor instance (needs _appCtrl)
 * @param {string} opts.format   odt | ods | odp
 * @param {string} opts.outFile  absolute target path
 * @param {string} opts.content  markdown / json payload
 * @param {object} opts.theme    DOCX template theme hop
 */
async function writeOdf({ ctx, format, outFile, content, theme }) {
  if (!ODF_KIND[format]) return { ok: false, error: `odf-writer: unsupported format ${format}` };
  const th = themeFor(theme);
  const script =
    format === "odt" ? odtScript(outFile, content, th) : format === "ods" ? odsScript(outFile, content, th) : odpScript(outFile, content, th);
  const ca = ctx._appCtrl();
  const res = await ca.executePython(script, 120000, ["odf"]);
  const out = String((res && res.output) || "");
  return {
    ok: !!(res && res.ok && out.startsWith("ok:")),
    output: out,
    error: out.replace(/^err:/, "") || (res && res.error) || "unknown python failure",
  };
}

module.exports = { writeOdf, ODF_KIND, themeFor };
