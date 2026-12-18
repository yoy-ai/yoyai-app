/**
 * bbon-prejudge.js — BBon (pre-judge) prototype for the YOY vision rung (AM-021).
 *
 * Purpose: BEFORE dispatching a click via the action ladder, draw the planned
 * click point on a screenshot and (optionally) ask a VLM to verify the marker
 * lands on the intended target. Script-level first; app integration later.
 *
 * Pipeline (see internal-docs reports/2026-10-23_Vision_Rung_GLM-4.6V_Design.md):
 *   /screenshot (uia-helper, AM-013)  ->  annotatePng (this file, pure pngjs)
 *   ->  buildVerifyQuestion (strict-JSON prompt)
 *   ->  verifyWithVlm (GLM-4.6V via YOY_VISION_KEY, LOG-ONLY — never acts)
 *
 * Marker design (deterministic, VLM-friendly):
 *   - crosshair (arm 22px, thickness 3) + circle (r 10) centered on the point
 *   - magenta core (#FF00FF) with 1px white halo -> visible on light AND dark
 *   - optional 2px box outline (lime #00FF00) for a known target rect
 *
 * Usage:
 *   node scripts/vision/bbon-prejudge.js --shot out.png --x 512 --y 300 \
 *        [--label "Send"] [--box x,y,w,h] [--out annotated.png] [--verify]
 *
 * Output: annotated PNG (default <shot>.bbon.png) + JSON plan on stdout.
 * --verify without YOY_VISION_KEY = overlay-only mode (exit 0).
 * Verdicts are LOGGED ONLY. This script never moves the mouse.
 */

"use strict";

const fs = require("fs");
const { PNG } = require("pngjs");

// ---------- pixel primitives ----------

function setPixel(png, x, y, color) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return; // clamp
  const i = (png.width * y + x) << 2;
  png.data[i] = color[0];
  png.data[i + 1] = color[1];
  png.data[i + 2] = color[2];
  png.data[i + 3] = color[3] === undefined ? 255 : color[3];
}

function pixelAt(png, x, y) {
  const i = (png.width * y + x) << 2;
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
}

const MAGENTA = [255, 0, 255, 255];
const WHITE = [255, 255, 255, 255];
const LIME = [0, 255, 0, 255];

function luma(px) {
  return (0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2]) / 255;
}

/** Thick axis-aligned line, solid color, no halo. Overlap-idempotent. */
function drawThickLine(png, x0, y0, x1, y1, thickness, color) {
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const steps = Math.max(dx, dy);
  const half = thickness >> 1;
  for (let s = 0; s <= steps; s++) {
    const x = Math.round(x0 + (dx === 0 ? 0 : ((x1 - x0) * s) / steps));
    const y = Math.round(y0 + (dy === 0 ? 0 : ((y1 - y0) * s) / steps));
    for (let oy = -half; oy <= half; oy++) {
      for (let ox = -half; ox <= half; ox++) {
        setPixel(png, x + ox, y + oy, color);
      }
    }
  }
}

/**
 * Crosshair + circle marker. Mutates png in place.
 * Layered strokes (halo UNDER core) => order-independent, idempotent:
 *   white arms thickness+2 -> magenta arms thickness -> white ring r..r+1
 *   -> magenta ring r. Visible on any background by construction.
 */
function drawMarker(png, x, y, opts) {
  const o = opts || {};
  const arm = o.arm === undefined ? 22 : o.arm;
  const thickness = o.thickness === undefined ? 3 : o.thickness;
  // halo layer (white, 2px wider), then core (magenta)
  drawThickLine(png, x - arm, y, x + arm, y, thickness + 2, WHITE);
  drawThickLine(png, x, y - arm, x, y + arm, thickness + 2, WHITE);
  drawThickLine(png, x - arm, y, x + arm, y, thickness, MAGENTA);
  drawThickLine(png, x, y - arm, x, y + arm, thickness, MAGENTA);
  // circle: white ring first, magenta ring on top
  const r = o.radius === undefined ? 10 : o.radius;
  for (let a = 0; a < 360; a += 2) {
    const cos = Math.cos((a * Math.PI) / 180);
    const sin = Math.sin((a * Math.PI) / 180);
    for (const rr of [r, r + 1]) {
      setPixel(png, Math.round(x + rr * cos), Math.round(y + rr * sin), WHITE);
    }
  }
  for (let a = 0; a < 360; a += 2) {
    const cx = Math.round(x + r * Math.cos((a * Math.PI) / 180));
    const cy = Math.round(y + r * Math.sin((a * Math.PI) / 180));
    setPixel(png, cx, cy, MAGENTA);
  }
}

/** 2px box outline with corner ticks. Mutates png in place. */
function drawBoxOutline(png, rect, opts) {
  const o = opts || {};
  const [bx, by, bw, bh] = rect;
  const t = o.thickness === undefined ? 2 : o.thickness;
  const drawH = (x0, x1, yy) => drawThickLine(png, x0, yy, x1, yy, t, LIME);
  const drawV = (yy0, yy1, xx) => drawThickLine(png, xx, yy0, xx, yy1, t, LIME);
  drawH(bx, bx + bw - 1, by);
  drawH(bx, bx + bw - 1, by + bh - 1);
  drawV(by, by + bh - 1, bx);
  drawV(by, by + bh - 1, bx + bw - 1);
}

// ---------- annotate ----------

/**
 * Annotate a PNG buffer with the planned-click marker (+ optional box).
 * @param {Buffer} pngBuffer raw PNG bytes
 * @param {{x:number,y:number,box?:number[]}} plan
 * @returns {{buffer:Buffer,width:number,height:number}}
 */
function annotatePng(pngBuffer, plan) {
  if (!Buffer.isBuffer(pngBuffer)) throw new Error("shot must be a PNG Buffer");
  const x = Math.round(plan.x);
  const y = Math.round(plan.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("x/y must be finite numbers");
  }
  const png = PNG.sync.read(pngBuffer);
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) {
    throw new Error(
      `point (${x},${y}) outside ${png.width}x${png.height} shot`
    );
  }
  drawMarker(png, x, y);
  if (plan.box) {
    if (!Array.isArray(plan.box) || plan.box.length !== 4) {
      throw new Error("box must be [x,y,w,h]");
    }
    drawBoxOutline(png, plan.box);
  }
  return { buffer: PNG.sync.write(png), width: png.width, height: png.height };
}

// ---------- verify question ----------

function buildVerifyQuestion(plan) {
  const label = plan.label || "the intended control";
  const box = plan.box
    ? ` The target region is outlined with a green box [${plan.box.join(",")}].`
    : "";
  return (
    "Look at the screenshot with a magenta crosshair marker" + box + " " +
    `The plan is to click exactly at pixel (${Math.round(plan.x)},${Math.round(plan.y)}) ` +
    `on "${label}". ` +
    "Is the marker precisely on that element (not merely near it)? " +
    'Answer with JSON only: {"onTarget": true|false, "nearestLabel": "<text of nearest element>", ' +
    '"confidence": <0.0-1.0>}'
  );
}

/** Pure decision helper for the VLM call (testable without network). */
function planVerifyCall(plan, env) {
  const key = (env && env.YOY_VISION_KEY) || null;
  if (!key) return { call: false, reason: "no YOY_VISION_KEY (overlay-only mode)" };
  return {
    call: true,
    url: "https://api.z.ai/api/paas/v4/chat/completions",
    model: "glm-4.6v",
    question: buildVerifyQuestion(plan),
  };
}

/** LOG-ONLY VLM verify. Never throws; returns {skipped|verdict|error}. */
async function verifyWithVlm(pngBuffer, plan, env, fetchImpl) {
  const call = planVerifyCall(plan, env);
  if (!call.call) return { skipped: true, reason: call.reason };
  const doFetch = fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!doFetch) return { skipped: true, reason: "no fetch available" };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    const res = await doFetch(call.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.YOY_VISION_KEY}`,
      },
      body: JSON.stringify({
        model: call.model,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image_url",
                image_url: {
                  url: `data:image/png;base64,${pngBuffer.toString("base64")}`,
                },
              },
              { type: "text", text: call.question },
            ],
          },
        ],
      }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const data = await res.json();
    const text = data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : "";
    let verdict = null;
    try {
      const m = text.match(/\{[\s\S]*\}/);
      verdict = m ? JSON.parse(m[0]) : null;
    } catch (_) {
      verdict = null;
    }
    return { verdict, raw: text.slice(0, 500) };
  } catch (e) {
    return { error: String(e && e.message ? e.message : e) };
  }
}

// ---------- CLI ----------

function parseArgs(argv) {
  const out = { verify: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--shot": out.shot = argv[++i]; break;
      case "--x": out.x = Number(argv[++i]); break;
      case "--y": out.y = Number(argv[++i]); break;
      case "--label": out.label = argv[++i]; break;
      case "--out": out.out = argv[++i]; break;
      case "--box": out.box = String(argv[++i]).split(",").map(Number); break;
      case "--verify": out.verify = true; break;
      default: throw new Error(`unknown arg: ${a}`);
    }
  }
  if (!out.shot || !Number.isFinite(out.x) || !Number.isFinite(out.y)) {
    throw new Error("required: --shot <png> --x <n> --y <n>");
  }
  if (!out.out) out.out = out.shot.replace(/\.png$/i, "") + ".bbon.png";
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const shotBuf = fs.readFileSync(args.shot);
  const annotated = annotatePng(shotBuf, args);
  fs.writeFileSync(args.out, annotated.buffer);
  const plan = { x: args.x, y: args.y, label: args.label, box: args.box };
  const summary = {
    ok: true,
    shot: args.shot,
    out: args.out,
    width: annotated.width,
    height: annotated.height,
    point: { x: Math.round(args.x), y: Math.round(args.y) },
    verifyQuestion: buildVerifyQuestion(plan),
  };
  if (args.verify) {
    summary.vlm = await verifyWithVlm(annotated.buffer, plan, process.env);
  } else {
    const gate = planVerifyCall(plan, process.env);
    summary.vlm = gate.call
      ? { note: "not requested (pass --verify)" }
      : { note: gate.reason };
  }
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
}

if (require.main === module) {
  main().catch((e) => {
    process.stderr.write(`bbon-prejudge: ${e.message}\n`);
    process.exit(1);
  });
}

module.exports = {
  annotatePng,
  drawMarker,
  drawBoxOutline,
  buildVerifyQuestion,
  planVerifyCall,
  verifyWithVlm,
  parseArgs,
  pixelAt,
  luma,
  MAGENTA,
  LIME,
  WHITE,
};
