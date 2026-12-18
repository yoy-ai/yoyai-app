// yoy-link-media-methods.js - [W290 P0] phone media persistence + delivery ack
// Extracted 2026-10-29 from yoy-link-device-methods.js: the inline W290-A block landed
// inside the r38 pinned zone and pushed that part file to 46,619B, breaching the
// 40,960B red line and breaking the byte-verbatim split guard (main was red).
// Bodies are unchanged — only the owning module moved. Prototype-wiring mixin,
// chatroom house style (cf. yoy-link-device-methods.js). WebSocket comes from deps.
//
// Why the bytes must hit disk before the ack (W289 incident, Statement.pdf):
// a phone attachment used to exist only as a relay URL handed to the LLM; when the
// relay expired the file vanished with no trace on either side. Now we write first,
// then ack {saved,bytes,path} — or ack {saved:false,error} honestly.

const _nodePath = require('path');
const logger = require('../runtime/logger.js');
const { echoGuard } = require('./echo-guard.js'); // W341b self-echo guard
const { decodeDataUri } = require('./data-uri.js'); // single owner for data: URI decode
const { getDataDir } = require('../runtime/paths');
const boundary = require("../runtime/util/boundary-fs");

// Non-literal-fs single owners (#3294/#3310 house idiom): every path reaching these
// wrappers is either built inside this module (safeDev dir + _safeMediaName dest,
// both charset-sliced) or is a phone-supplied local path that already passed the
// W341/W341b self-echo rejections and is NUL/empty-guarded by _noNul. One guarded
// owner per fs verb; call sites stay suppression-free.
const _noNul = (p) => typeof p === 'string' && p.length > 0 && !p.includes('\x00');
const _fsMkdir = async (dir) => { if (!_noNul(dir)) throw new Error('yoy-link-media-methods: unsafe dir'); return boundary.promises.mkdir(dir, { recursive: true }); };
const _fsRead = async (p) => { if (!_noNul(p)) throw new Error('yoy-link-media-methods: unsafe read path'); return boundary.promises.readFile(p); };
const _fsExists = (p) => _noNul(p) && boundary.exists(p);
const _fsWrite = async (p, buf) => { if (!_noNul(p)) throw new Error('yoy-link-media-methods: unsafe write path'); return boundary.promises.writeFile(p, buf); };
const _fsStat = async (p) => { if (!_noNul(p)) throw new Error('yoy-link-media-methods: unsafe stat path'); return boundary.promises.stat(p); };

// mime->ext lookup, order-preserving data table replacing a 9-way ternary chain
// (first substring match wins, exactly like the previous chain: jpeg/jpg share .jpg,
// sheet/excel share .xlsx).
const _MIME_EXT_TABLE = [
  ['pdf', '.pdf'], ['png', '.png'], ['webp', '.webp'],
  ['jpeg', '.jpg'], ['jpg', '.jpg'], ['heic', '.heic'],
  ['word', '.docx'], ['sheet', '.xlsx'], ['excel', '.xlsx'],
];

function _extForMime(mime) {
  const m = (mime || '').toLowerCase();
  const hit = _MIME_EXT_TABLE.find(([k]) => m.includes(k));
  return hit ? hit[1] : '';
}

function _safeMediaName(name, mime) {
  const raw = (name || 'attachment').toString();
  let stem = raw.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'attachment';
  if (!_nodePath.extname(stem)) stem += _extForMime(mime);
  return stem;
}

// Single owner: ./data-uri.js. This used to carry its own copy of
// /^data:([^;,]+)?(;base64)?,(.*)$/s; the payload is message content, so the
// nested-optional + greedy-tail shape was a ReDoS surface (T2-BC wave-15).
function _decodeDataUri(uri) {
  return decodeDataUri(uri || '');
}

/** Resolve a phone media ref (data:/http(s)/local path) to {buf} or {err} — error codes are ack-visible, keep them stable. */
async function _resolveRefBuf(ref) {
  if (ref.startsWith('data:')) {
    const dec = _decodeDataUri(ref);
    if (!dec) return { err: 'bad_data_uri' };
    return { buf: dec.buf };
  }
  if (/^https?:\/\//i.test(ref)) {
    const resp = await fetch(ref, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok) return { err: 'http_' + resp.status };
    return { buf: Buffer.from(await resp.arrayBuffer()) };
  }
  if (ref.startsWith('file://') || ref.startsWith('/')) {
    return { buf: await _fsRead(ref.replace(/^file:\/\//, '')) };
  }
  return { err: 'unsupported_ref' };
}

/** Never overwrite a previous attachment silently — suffix __<ts> on collision. */
async function _destOf(dir, name) {
  let dest = _nodePath.join(dir, name);
  if (_fsExists(dest)) {
    const ext = _nodePath.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    dest = _nodePath.join(dir, stem + '__' + Date.now() + ext);
  }
  return dest;
}

function applyYoyLinkMediaMethods(YOYLinkHandler, deps = {}) {
  const _req = (n) => () => { throw new Error('yoy-link-media-methods: deps.' + n + ' required'); };
  const WebSocket = deps.WebSocket || _req('WebSocket');
  const OPEN_RDY = (WebSocket && WebSocket.OPEN != null) ? WebSocket.OPEN : 1;

  /**
   * Persist a phone attachment to <dataDir>/workspace/input/yoy-link/<deviceId>/.
   * Returns { ok, path, bytes, name } or { ok:false, error }.
   * Never throws — the caller acks truthfully either way.
   */
  YOYLinkHandler.prototype._persistPhoneMedia = async function(deviceId, media) {
    try {
      if (!media) return { ok: false, error: 'no_media' };
      const ref = media.data || media.url || '';
      if (!ref) return { ok: false, error: 'no_payload' };
      if (echoGuard.isEchoUrl(ref) || echoGuard.isEchoDataUri(ref)) return { ok: false, error: 'self_echo' }; // W341b
      if (typeof ref === 'string' && (ref.startsWith('/Users/') || ref.startsWith('/tmp/') || ref.startsWith('file://'))) return { ok: false, error: 'self_echo' }; // W341

      const safeDev = (deviceId || 'unknown').toString().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'unknown';
      const dir = _nodePath.join(getDataDir(), 'workspace', 'input', 'yoy-link', safeDev);
      await _fsMkdir(dir);

      const r = await _resolveRefBuf(ref);
      if (r.err) return { ok: false, error: r.err };
      const buf = r.buf;

      if (!buf || !buf.length) return { ok: false, error: 'empty_body' };
      if (buf.length > 200 * 1024 * 1024) return { ok: false, error: 'too_large' };

      const dest = await _destOf(dir, _safeMediaName(media.name, media.mime || media.mimeType));
      await _fsWrite(dest, buf);
      const st = await _fsStat(dest);
      if (!st.size) return { ok: false, error: 'zero_byte_write' };
      logger.debug('[YOY Link] W290 media persisted:', dest, st.size + 'B');
      return { ok: true, path: dest, bytes: st.size, name: _nodePath.basename(dest) };
    } catch (e) {
      logger.warn('[YOY Link] W290 media persist failed:', e.message);
      return { ok: false, error: e.message };
    }
  };

  /** W290: explicit delivery ack back to the phone that sent msg.id */
  YOYLinkHandler.prototype._sendPhoneAck = function(token, refId, mediaInfo) {
    try {
      const sess = this.deviceSessions.get(token);
      if (!sess || !sess.ws || sess.ws.readyState !== OPEN_RDY) {
        logger.warn('[YOY Link] W290 ack skipped — room WS not open:', String(token).substring(0, 6));
        return false;
      }
      sess.ws.send(JSON.stringify({
        type: 'msg_ack',
        refId: refId || null,
        ok: true,
        ts: Date.now(),
        media: mediaInfo || null,
      }));
      return true;
    } catch (e) {
      logger.warn('[YOY Link] W290 ack send failed:', e.message);
      return false;
    }
  };

  /**
   * [W290] Persist a phone attachment for this message, then ack the phone.
   * Returns { savedPath, ack }. Never throws — the ack tells the truth either way.
   */
  YOYLinkHandler.prototype._ingestPhoneMedia = async function(deviceId, msg, devState, token) {
    let ack = null;
    let savedPath = null;
    if (msg && msg.media) {
      const saved = await this._persistPhoneMedia(deviceId, msg.media);
      if (saved && saved.ok) {
        savedPath = saved.path;
        devState.lastSavedMediaPath = saved.path;
        ack = { saved: true, name: saved.name, bytes: saved.bytes, path: saved.path };
      } else {
        ack = { saved: false, name: msg.media.name || "attachment", error: (saved && saved.error) || "persist_failed" };
        logger.warn("[YOY Link] W290 media NOT saved:", ack.error);
      }
    }
    this._sendPhoneAck(token, msg && msg.id, ack);
    return { savedPath, ack };
  };
}

module.exports = { applyYoyLinkMediaMethods };
