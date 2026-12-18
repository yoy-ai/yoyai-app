/** ui-gaps tests — file-upload (FU1-FU11) + drag-drop (DD1-DD9) L1-L5 contracts */
// [C945 2026-11-12] converted from node-style runner to vitest suite:
// assertion bodies are identical to the node version (which ran green 20/20);
// the trailing process.exit tally is now a strict assert (fails === 0) plus a
// pinned total (20 checks: 11 FU + 9 DD) so the suite cannot silently lose
// coverage. The byte-identical twin g13-ui-gaps.test.js (added in the same
// commit 5f07d4066, zero other repo references) was removed in this slice —
// it duplicated every check and double-counted the same false red in CI.
import { describe, it } from "vitest";
const assert = require("assert");
const { uploadFiles, MAX_FILES } = require('../../tools/file-upload');
const { dragDrop } = require('../../tools/drag-drop');
const fs = require('fs');
const os = require('os');
const path = require('path');

describe("ui-gaps — file-upload + drag-drop L1-L5 contracts", () => {
  it("FU1-FU11 + DD1-DD9 contract suite (20 checks, verbatim from node-style runner)", async () => {
    const checks = [];
    const t = (name, cond) => checks.push([name, !!cond]);

    // ===== FILE UPLOAD =====
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fu-'));
    const f1 = path.join(tmp, 'a.txt'); const f2 = path.join(tmp, 'b.csv');
    fs.writeFileSync(f1, 'x'); fs.writeFileSync(f2, 'y,z');

    const okSend = async (m, p) => {
      if (m === 'Runtime.evaluate') {
        if (String(p.expression).includes("el.files.length")) return { result: { value: { count: 2, names: ['a.txt','b.csv'] } } };
        if (String(p.expression).includes('tagName')) return { result: { objectId: 'oid-1' } };
        return { result: { value: 'OK' } };
      }
      if (m === 'DOM.requestNode') return { nodeId: 42 };
      if (m === 'DOM.setFileInputFiles') return {};
      throw new Error('unexpected ' + m);
    };

    let r = await uploadFiles(okSend, '#file', [f1, f2]);
    t('FU1 happy path ok', r.ok === true && r.code === 'UPLOADED' && r.files.length === 2);
    r = await uploadFiles('nope', '#file', [f1]);
    t('FU2 bad runner', r.ok === false && r.code === 'BAD_RUNNER');
    r = await uploadFiles(okSend, '', [f1]);
    t('FU3 missing selector', r.code === 'BAD_ARGS');
    r = await uploadFiles(okSend, '#file', []);
    t('FU4 empty files', r.code === 'BAD_ARGS');
    r = await uploadFiles(okSend, '#file', ['rel/path.txt']);
    t('FU5 relative path rejected', r.code === 'NOT_ABSOLUTE');
    r = await uploadFiles(okSend, '#file', ['/nonexistent/zz.bin']);
    t('FU6 missing file fail-fast', r.code === 'FILE_NOT_FOUND');
    const many = Array.from({length: MAX_FILES + 1}, (_, i) => f1);
    r = await uploadFiles(okSend, '#file', many);
    t('FU7 too many', r.code === 'TOO_MANY_FILES');
    const badSend = async (m) => { if (m === 'Runtime.evaluate') return { result: { value: 'NOT_FILE_INPUT' } }; return {}; };
    r = await uploadFiles(badSend, '#notinput', [f1]);
    t('FU8 non-file input classified', r.ok === false && r.code === 'NOT_FILE_INPUT');
    const missingSend = async (m) => { if (m === 'Runtime.evaluate') return { result: { value: null } }; return {}; };
    r = await uploadFiles(missingSend, '#gone', [f1]);
    t('FU9 input not found', r.code === 'INPUT_NOT_FOUND');
    const verifyFailSend = async (m, p) => {
      if (m === 'Runtime.evaluate' && String(p.expression).includes('el.files.length')) return { result: { value: { count: 0, names: [] } } };
      if (m === 'Runtime.evaluate' && String(p.expression).includes('tagName')) return { result: { objectId: 'oid-1' } };
      if (m === 'DOM.requestNode') return { nodeId: 42 };
      return {};
    };
    r = await uploadFiles(verifyFailSend, '#file', [f1]);
    t('FU10 verify catches silent attach fail', r.ok === false && r.code === 'VERIFY_FAIL');
    const throwSend = async () => { throw new Error('cdp died'); };
    r = await uploadFiles(throwSend, '#file', [f1]);
    t('FU11 never-throw L1', r.ok === false && r.code === 'EXCEPTION');

    // ===== DRAG DROP =====
    const ddSend = async (m, p) => { if (m === 'Runtime.evaluate') return { result: { value: 'OK' } }; return {}; };
    r = await dragDrop(ddSend, { fromX: 10, fromY: 10, toX: 200, toY: 200 });
    t('DD1 trusted lane ok', r.ok === true && r.lane === 'trusted' && r.code === 'DRAGGED');
    const fallbackSend = async (m, p) => { if (m === 'Input.dispatchDragEvent') throw new Error('not enabled'); return { result: { value: 'OK' } }; };
    r = await dragDrop(fallbackSend, { fromX: 0, fromY: 0, toX: 100, toY: 100, data: { text: 'hello' } });
    t('DD2 JS fallback lane', r.ok === true && r.lane === 'js');
    r = await dragDrop('x', { fromX: 1, fromY: 1, toX: 2, toY: 2 });
    t('DD3 bad runner', r.code === 'BAD_RUNNER');
    r = await dragDrop(ddSend, null);
    t('DD4 null spec', r.code === 'BAD_ARGS');
    r = await dragDrop(ddSend, { fromX: 'a', fromY: 0, toX: 1, toY: 1 });
    t('DD5 bad coords', r.code === 'BAD_COORDS');
    r = await dragDrop(ddSend, { fromX: 0, fromY: 0, toX: 1, toY: 1, step: 99999 });
    t('DD6 step clamped (no pathological loop)', r.ok === true);
    const ddThrow = async (m) => { throw new Error('boom'); };
    r = await dragDrop(ddThrow, { fromX: 0, fromY: 0, toX: 1, toY: 1 });
    t('DD7 never-throw L1', r.ok === false && r.code === 'EXCEPTION');
    r = await dragDrop(ddSend, { fromX: 0, fromY: 0, toX: 1, toY: 1, data: { custom: { 'application/x-quiz': 'Q1' } } });
    t('DD8 custom mime type carried', r.ok === true);
    r = await dragDrop(ddSend, { fromX: 0, fromY: 0, toX: 1, toY: 1, dwell: -5 });
    t('DD9 negative dwell clamped', r.ok === true);

    const fails = checks.filter(([, c]) => !c).length;
    // pinned: exactly 20 checks (11 FU + 9 DD); any drift in coverage count is a failure
    assert.strictEqual(checks.length, 20, `expected 20 checks, got ${checks.length}`);
    assert.strictEqual(fails, 0, `failed checks: ${checks.filter(([, c]) => !c).map(([n]) => n).join("; ")}`);
  });
});
