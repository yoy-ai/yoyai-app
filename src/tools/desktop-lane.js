// P15-005: desktop-lane.js — consolidated desktop automation verification lane
// Window geometry targeting + pixel-diff verification (PRIMARY, CJK-safe) + OCR fallback (English keywords only)
"use strict";

const http = require("http");
const { exec } = require("child_process");
const { makeWarnOnce, emsg } = require("./warn-once-owner"); // single owner for bounded warn-once
const _warnOnce = makeWarnOnce("desktop-lane");

const UIA_BASE = "http://127.0.0.1:8932";
const DEFAULT_TIMEOUT = 8000;

// ---------- uia-helper HTTP call (Alex lane — CALL only, never edit source) ----------
function uiaCall(path, method, body, timeoutMs) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: "127.0.0.1",
        port: 8932,
        path,
        method: method || "GET",
        headers: data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {},
        timeout: timeoutMs || DEFAULT_TIMEOUT,
      },
      (res) => {
        let buf = "";
        res.on("data", (c) => {
          buf += c;
        });
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = buf ? JSON.parse(buf) : null;
          } catch (e) {
            _warnOnce("uia-parse", `uiaCall(${path}) non-JSON response (${buf.length}b): ${emsg(e)}`);
            parsed = null;
          }
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            data: parsed,
            raw: buf,
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "timeout" });
    });
    req.on("error", (e) => resolve({ ok: false, error: e.message }));
    if (data) req.write(data);
    req.end();
  });
}

// ---------- 1) Window geometry targeting ----------
function clampRect(rect, viewport) {
  const x = Math.max(0, Math.min(rect.x, viewport.width - 1));
  const y = Math.max(0, Math.min(rect.y, viewport.height - 1));
  const w = Math.max(1, Math.min(rect.w, viewport.width - x));
  const h = Math.max(1, Math.min(rect.h, viewport.height - y));
  return { x, y, w, h };
}

function pointInRect(px, py, rect) {
  return px >= rect.x && px < rect.x + rect.w && py >= rect.y && py < rect.y + rect.h;
}

async function windowTargeting(windowTitleOrPid, viewport) {
  // Try uia-helper /windows first (rich tree), fallback to Win32 enum via PS
  const res = await uiaCall("/windows", "GET");
  const vp = viewport || { width: 9999, height: 9999 };
  if (res.ok && res.data) {
    const list = Array.isArray(res.data) ? res.data : res.data.windows || [];
    const hit = list.find((w) => {
      const t = (w.title || w.name || "") + "";
      if (typeof windowTitleOrPid === "number") return w.pid === windowTitleOrPid;
      return t.toLowerCase().includes(String(windowTitleOrPid).toLowerCase());
    });
    if (hit) {
      const rect = clampRect(
        { x: hit.x || 0, y: hit.y || 0, w: hit.width || hit.w || 100, h: hit.height || hit.h || 100 },
        vp,
      );
      return { found: true, source: "uia-helper", title: hit.title || hit.name, pid: hit.pid, rect };
    }
  }
  return { found: false, source: res.ok ? "uia-helper-empty" : res.error || "http-" + res.status };
}

// ---------- 2) Pixel-diff verification (PRIMARY — works for any language incl. CJK) ----------
// images: raw RGBA buffers {data: Buffer|Uint8Array, width, height}
// region: {x,y,w,h} optional crop inside both images
function pixelDiff(imgA, imgB, region, opts) {
  const o = opts || {};
  const threshold = o.threshold !== undefined ? o.threshold : 24; // per-channel abs diff tolerance
  if (!imgA || !imgB || !imgA.data || !imgB.data) return { ok: false, error: "missing-buffer" };
  if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
    return { ok: false, error: "size-mismatch", a: [imgA.width, imgA.height], b: [imgB.width, imgB.height] };
  }
  const W = imgA.width,
    H = imgA.height;
  const r = region ? clampRect(region, { width: W, height: H }) : { x: 0, y: 0, w: W, h: H };
  let total = 0,
    changed = 0,
    sumDiff = 0,
    maxDiff = 0;
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = (y * W + x) * 4;
      total++;
      const dr = Math.abs(imgA.data[i] - imgB.data[i]);
      const dg = Math.abs(imgA.data[i + 1] - imgB.data[i + 1]);
      const db = Math.abs(imgA.data[i + 2] - imgB.data[i + 2]);
      const d = Math.max(dr, dg, db);
      sumDiff += d;
      if (d > maxDiff) maxDiff = d;
      if (d > threshold) changed++;
    }
  }
  const changedRatio = total ? changed / total : 0;
  const meanDiff = total ? sumDiff / total : 0;
  return {
    ok: true,
    region: r,
    totalPixels: total,
    changedPixels: changed,
    changedRatio: Number(changedRatio.toFixed(6)),
    meanDiff: Number(meanDiff.toFixed(3)),
    maxDiff,
    changed: changedRatio > (o.minChangedRatio !== undefined ? o.minChangedRatio : 0),
    identical: changed === 0 && maxDiff <= threshold,
  };
}

// ---------- 3) OCR fallback (English keywords ONLY — CJK degrades to ? in OCR output) ----------
function ocrFallback(ocrText, keywords) {
  const text = String(ocrText || "").toLowerCase();
  const kws = (Array.isArray(keywords) ? keywords : [keywords]).map((k) => String(k).toLowerCase());
  // CJK-safe: skip any keyword containing non-ASCII (OCR cannot be trusted for CJK)
  const usable = kws.filter((k) => /^[\x20-\x7e]+$/.test(k));
  const skipped = kws.length - usable.length;
  if (!usable.length) {
    return { ok: false, cjkSafe: false, matched: [], skipped, reason: "no-ascii-keywords" };
  }
  const matched = usable.filter((k) => text.includes(k));
  return {
    ok: matched.length === usable.length,
    cjkSafe: true,
    matched,
    missing: usable.filter((k) => !matched.includes(k)),
    skipped,
    note: skipped > 0 ? "CJK keywords skipped — pixel-diff is the primary verifier for CJK UI" : "",
  };
}

// ---------- 4) Region capture (uia-helper primary, PS screenshot fallback) ----------
async function captureRegion(region) {
  const res = await uiaCall(
    "/screenshot" + (region ? `?x=${region.x}&y=${region.y}&w=${region.w}&h=${region.h}` : ""),
    "GET",
    null,
    15000,
  );
  if (res.ok && res.data && res.data.pngBase64) {
    return {
      ok: true,
      source: "uia-helper",
      base64: res.data.pngBase64,
      width: res.data.width,
      height: res.data.height,
    };
  }
  // fallback: PowerShell System.Drawing capture of full screen (region crop done by caller via decode+crop)
  return new Promise((resolve) => {
    exec(
      'powershell -NoProfile -Command "Add-Type -AssemblyName System.Drawing; Add-Type -AssemblyName System.Windows.Forms; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height); $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $ms=New-Object System.IO.MemoryStream; $bmp.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($ms.ToArray())"',
      { windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) resolve({ ok: false, source: "ps-fallback", error: err ? err.message : "empty" });
        else resolve({ ok: true, source: "ps-fallback", base64: stdout.trim() });
      },
    );
  });
}

// ---------- 5) Unified verify: pixel-diff primary, OCR fallback ----------
async function verify(beforeShot, afterShot, opts) {
  const o = opts || {};
  if (!o.ocrText) {
    // pure pixel mode already have buffers
    if (beforeShot && afterShot && beforeShot.data && afterShot.data)
      return pixelDiff(beforeShot, afterShot, o.region, o);
    return { ok: false, error: "no-verifiable-input" };
  }
  return ocrFallback(o.ocrText, o.keywords || []);
}

module.exports = {
  uiaCall,
  clampRect,
  pointInRect,
  windowTargeting,
  pixelDiff,
  ocrFallback,
  captureRegion,
  verify,
  UIA_BASE,
};
