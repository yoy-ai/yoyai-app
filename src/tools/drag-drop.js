// G13 φ2 — Drag & Drop via CDP trusted Input.dispatchDragEvent + JS fallback
// L1 never-throw; L2 args validation; L3 structured result; L4 trusted-first w/ dataTransfer parity; L5 runner-agnostic DI

// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
const fs = require("fs");

// [2026-12-25 GAP-C] real files carried in a drag (file drop zones)
const MAX_DRAG_FILES = 20;

function clampMs(v, d) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 2000 ? n : d;
}

// payloadEntries + interpolate are the ONLY owners of the two contracts both drag
// lanes share (mime mapping, interpolation rounding). Each lane used to re-implement
// both, so a mime type or a rounding fix could land in one lane and drift unseen.
function payloadEntries(data) {
  const d = data || {};
  const items = [];
  if (d.text) items.push({ mimeType: "text/plain", data: d.text });
  if (d.html) items.push({ mimeType: "text/html", data: d.html });
  if (d.custom) for (const [mimeType, v] of Object.entries(d.custom)) items.push({ mimeType, data: v });
  return items;
}
function interpolate(fx, fy, tx, ty, step) {
  const pts = [];
  for (let i = 1; i < step; i++)
    pts.push({ x: Math.round(fx + ((tx - fx) / step) * i), y: Math.round(fy + ((ty - fy) / step) * i) });
  return pts;
}

// ── Single owner for swallowed errors (bounded) ───────────────────────────────
// The trusted CDP lane is best-effort: on failure we fall back to JS-synthesised
// events. That fallback used to discard the caught error entirely, so a *dead*
// CDP drag path was indistinguishable from a healthy one that never needed the
// fallback — the exact silent-degradation class this ratchet exists to stop.
// Discipline (same as src/tools/browser-privacy-filter.js `swallowed`):
//   unconditional (never debug-gated), per-scope counter, capped, never throws.
const DRAG_SWALLOW_CAP = 5;
const dragSwallowCounts = new Map();

function swallowed(scope, err, fallback) {
  const n = (dragSwallowCounts.get(scope) || 0) + 1;
  dragSwallowCounts.set(scope, n);
  if (n <= DRAG_SWALLOW_CAP) {
    process.stderr.write(`[drag-drop] ${scope}: ${(err && err.message) || err}\n`);
  } else if (n === DRAG_SWALLOW_CAP + 1) {
    process.stderr.write(`[drag-drop] ${scope}: further errors suppressed\n`);
  }
  return fallback;
}

async function dragDrop(send, spec) {
  try {
    if (typeof send !== "function") return { ok: false, code: "BAD_RUNNER", reason: "send is not a function" };
    if (!spec || typeof spec !== "object") return { ok: false, code: "BAD_ARGS", reason: "spec required" };
    const { fromX, fromY, toX, toY } = spec;
    for (const [k, v] of Object.entries({ fromX, fromY, toX, toY })) {
      if (!Number.isFinite(v)) return { ok: false, code: "BAD_COORDS", reason: `${k} not finite` };
    }
    const step = clampMs(spec.step, 8); // drag-interpolation steps
    const dwell = clampMs(spec.dwell, 80); // hover dwell before drop
    const entries = payloadEntries(spec.data);
    const points = interpolate(fromX, fromY, toX, toY, step);
    // [2026-12-25 GAP-C] dragData.files was hard-coded to [] so a real file could
    // never be dropped on a file drop zone (CDP Input.dispatchDragEvent carries
    // file paths in dragData.files). Vetted like the upload lane: absolute + on disk.
    let dragFiles = [];
    if (spec.filePaths !== undefined && spec.filePaths !== null) {
      if (!Array.isArray(spec.filePaths)) {
        return { ok: false, code: "BAD_ARGS", reason: "filePaths must be an array of absolute paths" };
      }
      for (const fp of spec.filePaths) {
        if (typeof fp !== "string" || !/^\//.test(fp)) {
          return { ok: false, code: "NOT_ABSOLUTE", reason: `path must be absolute: ${fp}` };
        }
        if (!fs.existsSync(fp)) return { ok: false, code: "FILE_NOT_FOUND", reason: fp };
      }
      dragFiles = spec.filePaths.slice(0, MAX_DRAG_FILES);
    }
    let lane = "trusted";
    let trustedError = null;
    try {
      const dtParam = { dragData: { items: entries, files: dragFiles }, dragOperationsMask: 1 };
      await send("Input.dispatchDragEvent", { type: "dragStart", x: fromX, y: fromY, data: dtParam });
      for (const p of points) {
        await send("Input.dispatchDragEvent", { type: "dragOver", x: p.x, y: p.y, data: dtParam });
      }
      await send("Input.dispatchDragEvent", { type: "dragOver", x: toX, y: toY, data: dtParam });
      await new Promise((r) => setTimeout(r, dwell));
      await send("Input.dispatchDragEvent", { type: "drop", x: toX, y: toY, data: dtParam });
    } catch (e) {
      // L4 fallback — JS-synthesised sequence on the same page context.
      // The trusted lane failing used to be invisible: `e` was discarded, so a
      // broken CDP drag silently degraded to synthesised events and no caller
      // could tell why. Record a bounded reason (never throw — L1 contract).
      lane = "js";
      trustedError = String((e && e.message) || e || "unknown").slice(0, 160);
      swallowed("trusted-lane", e, null);
      await withEvaluateTimeout(
        async () =>
          send("Runtime.evaluate", {
            expression: `(() => {
        const el = document.elementFromPoint(${fromX}, ${fromY}), tgt = document.elementFromPoint(${toX}, ${toY});
        if (!el || !tgt) return "NO_TARGET";
        const dt = new DataTransfer(), rect = tgt.getBoundingClientRect();
        for (const it of ${JSON.stringify(entries)}) dt.setData(it.mimeType, it.data);
        el.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt, clientX: ${fromX}, clientY: ${fromY} }));
        for (const p of ${JSON.stringify(points)}) {
          const mid = document.elementFromPoint(p.x, p.y) || tgt;
          mid.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: p.x, clientY: p.y }));
        }
        tgt.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.x + 1, clientY: rect.y + 1 }));
        tgt.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.x + 1, clientY: rect.y + 1 }));
        el.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
        return "OK";
      })()`,
            returnByValue: true,
          }),
        { label: "drag-drop:79" },
      );
    }
    // Surface the degradation reason only when the trusted lane was actually lost,
    // so the happy path keeps its exact prior shape (no new keys on success).
    return {
      ok: true,
      code: "DRAGGED",
      lane,
      ...(trustedError ? { trustedError } : {}),
      // filesCarried=false when the JS-synthesis fallback ran: page JS cannot put
      // real disk files into a DataTransfer, so the drop carried no files.
      ...(dragFiles.length ? { files: dragFiles.length, filesCarried: lane === "trusted" } : {}),
      from: { x: fromX, y: fromY },
      to: { x: toX, y: toY },
    };
  } catch (e) {
    return { ok: false, code: "EXCEPTION", reason: String((e && e.message) || e) };
  }
}

module.exports = { dragDrop };
