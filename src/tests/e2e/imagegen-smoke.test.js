#!/usr/bin/env node
/**
 * LAUNCH READINESS — IMAGE GENERATION PATH (queue row 17.0)
 *
 * Two things are asserted, and nothing else:
 *
 *   A. REGISTRY AGREEMENT — every imagegen model the product OFFERS must exist
 *      in src/ai-model-registry.json and be alive for imagegen there
 *      (uiPlacement.imageGenSelectable === true, hidden !== true). A picker that
 *      offers a model the registry does not contain is a launch bug: the user
 *      selects it and the request 404s at the provider.
 *      The picker/registry *listing* agreement for the openai bucket is already
 *      locked by src/tests/unit/w1110-a135-imagegen-picker-registry-agreement
 *      .test.js — this file does NOT duplicate that; it checks the ALIVE-AND-
 *      EXISTS property on every provider the three static imagegen surfaces
 *      offer, and it fails on any registry-DEAD id.
 *
 *   B. REAL GENERATION — run ONE generation with the cheapest configured
 *      provider and assert a file lands with (1) non-zero bytes and (2) a valid
 *      image header (PNG / JPEG / WEBP / GIF magic). The path and byte size are
 *      printed. When no provider key is configured the leg SKIPs WITH THE
 *      REASON instead of passing silently.
 *
 * Run: node --test src/tests/e2e/imagegen-smoke.test.js
 * (node:test on purpose — vitest.config.js includes only src/tests/unit/** and
 *  src/runtime/**, same convention as src/tests/e2e/tts-routes.test.js.)
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("https");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const REGISTRY = JSON.parse(read("src/ai-model-registry.json"));
const PROVIDERS = REGISTRY.providers || {};

// ── single owner: registry model map for one provider ────────────────────────
// models is a DICT for most providers and a LIST for a few; one accessor so no
// call site has to care (a .keys() on the list form is what broke the census).
function registryModels(providerId) {
  const m = (PROVIDERS[providerId] || {}).models;
  if (m && !Array.isArray(m) && typeof m === "object") return m;
  if (Array.isArray(m)) {
    const out = {};
    for (const x of m) {
      if (!x || typeof x !== "object") continue;
      const id = x.id || x.name;
      if (id) out[id] = x;
    }
    return out;
  }
  return {};
}

// ── single owner: "is this id alive for imagegen in the registry?" ───────────
function aliveForImagegen(providerId, modelId) {
  const rec = registryModels(providerId)[modelId];
  if (!rec) return false; // not in registry at all
  if (rec.hidden === true) return false;
  return (rec.uiPlacement || {}).imageGenSelectable === true;
}

function existsInRegistry(providerId, modelId) {
  return Object.prototype.hasOwnProperty.call(registryModels(providerId), modelId);
}

// ── single owner: registry ids explicitly retired (not merely not-imagegen) ──
// Distinct from hidden/imageGenSelectable=false: a vision model (e.g. imageIn)
// legitimately sits on an imagegen picker, but a RETIRED id may not.
// Only STRUCTURED lifecycle fields are scanned. Prose fields (note/noteOn) are
// deliberately excluded: they routinely describe the retirement of a DIFFERENT,
// older id ("scribe_v1 removed Jul 9" inside the note for the current
// scribe_v2), which made a free-text scan report live models as retired.
const RETIRED_RE = /remov|shut ?down|retired|discontinu|no longer (served|available)|not available/i;
function retiredReason(providerId, modelId) {
  const rec = registryModels(providerId)[modelId];
  if (!rec) return null;
  for (const field of ["status", "removed", "deprecated", "retired"]) {
    const v = rec[field];
    if (typeof v === "string" && RETIRED_RE.test(v)) return `${field}: ${v}`;
    if (v === true) return `${field}: true`;
  }
  return null;
}

// ── surface readers (strict bucket bounds; a leaked bound silently reads the
//    neighbouring stt/vision buckets, so each slice is closed at its own end) ─
function surfaceEnhancedCapabilities() {
  const src = read("src/renderer/js/enhanced-capabilities.js");
  const start = src.indexOf("const SKILL_PROVIDER_MODELS = {");
  assert.ok(start >= 0, "SKILL_PROVIDER_MODELS literal not found in enhanced-capabilities.js");
  const i0 = src.indexOf("imagegen: {", start);
  assert.ok(i0 >= 0, "imagegen bucket not found in SKILL_PROVIDER_MODELS");
  const end = src.indexOf("\n  },", i0); // closes the imagegen bucket only
  assert.ok(end > i0, "imagegen bucket end not found");
  const blk = src.slice(i0, end);
  const out = {};
  const re = /\n {4}(\w+): \[/g;
  let m;
  while ((m = re.exec(blk))) {
    const seg = blk.slice(m.index + m[0].length);
    const nxt = /\n {4}\w+: \[/.exec(seg);
    const body = nxt ? seg.slice(0, nxt.index) : seg;
    out[m[1]] = [...body.matchAll(/value:\s*"([^"]+)"/g)].map((x) => x[1]);
  }
  return out;
}

function surfaceSttData() {
  const src = read("src/renderer/js/enhancement-stt-data.js");
  const a = src.indexOf("imagegen: [");
  assert.ok(a >= 0, "imagegen bucket not found in enhancement-stt-data.js");
  // Close on the bucket's OWN terminator (8-space "],"), never on the next
  // sibling key: "imageedit: [" lives ~400 lines later, past the vision/stt
  // buckets, so slicing to it silently swallowed gpt-4o/gpt-4o-mini from the
  // VISION bucket and reported them as imagegen offerings.
  const b = src.indexOf("\n        ],", a);
  assert.ok(b > a, "imagegen bucket terminator not found in enhancement-stt-data.js");
  const sec = src.slice(a, b);
  const out = {};
  const re = /\n {12}value: "(\w+)",/g;
  let m;
  while ((m = re.exec(sec))) {
    const seg = sec.slice(m.index + m[0].length);
    const nxt = /\n {12}value: "\w+",/.exec(seg);
    const body = nxt ? seg.slice(0, nxt.index) : seg;
    const mm = /models:\s*\[([\s\S]*?)\]/.exec(body);
    out[m[1]] = mm ? [...mm[1].matchAll(/value:\s*"([^"]+)"/g)].map((x) => x[1]) : [];
  }
  return out;
}

function surfaceConnectTab() {
  const src = read("src/renderer/js/connect-tab.js");
  const a = src.indexOf("imagegen: {");
  assert.ok(a >= 0, "imagegen registry not found in connect-tab.js");
  const b = src.indexOf("videogen: {", a);
  assert.ok(b > a, "videogen sentinel not found in connect-tab.js");
  const out = {};
  for (const m of src.slice(a, b).matchAll(/\n {6}(\w+): \[([^\]]*)\]/g)) {
    out[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  }
  return out;
}

const SURFACES = [
  ["enhanced-capabilities.js", surfaceEnhancedCapabilities],
  ["enhancement-stt-data.js", surfaceSttData],
  ["connect-tab.js", surfaceConnectTab],
];

// ── A1: the openai imagegen bucket is registry-alive on every surface ───────
test("A1 openai imagegen bucket exists in the registry and is alive on all 3 surfaces", () => {
  const alive = Object.keys(registryModels("openai")).filter((id) => aliveForImagegen("openai", id));
  assert.ok(alive.length > 0, "registry exposes no alive openai imagegen model");
  for (const [name, fn] of SURFACES) {
    const ids = (fn() || {}).openai || [];
    assert.ok(ids.length > 0, `${name}: openai imagegen bucket is empty`);
    for (const id of ids) {
      assert.ok(existsInRegistry("openai", id), `${name}: offers openai "${id}" which is NOT in the registry`);
      assert.ok(
        aliveForImagegen("openai", id),
        `${name}: offers openai "${id}" which the registry does not mark imageGenSelectable/alive`,
      );
    }
  }
});

// ── A2: no surface may offer a RETIRED model id ────────────────────────────
test("A2 no imagegen surface offers a registry-retired model id", () => {
  const offences = [];
  for (const [name, fn] of SURFACES) {
    for (const [provider, ids] of Object.entries(fn() || {})) {
      for (const id of ids) {
        const why = retiredReason(provider, id);
        if (why) offences.push(`${name} :: ${provider} :: ${id} (${why})`);
      }
    }
  }
  assert.deepEqual(offences, [], `imagegen surfaces offer retired registry ids:\n  ${offences.join("\n  ")}`);
});

// ── A3: drift report — ids offered that the registry does not contain ──────
// Not a failure: several providers use vendor-native ids the registry does not
// enumerate, and asserting equality there is w1110-a135's job for openai only.
// Printed so drift is visible instead of silent.
test("A3 report: imagegen ids offered that the registry does not contain", () => {
  const rows = [];
  for (const [name, fn] of SURFACES) {
    for (const [provider, ids] of Object.entries(fn() || {})) {
      const unknown = ids.filter((id) => !existsInRegistry(provider, id));
      if (unknown.length) rows.push(`${name} :: ${provider}: ${unknown.length}/${ids.length} — ${unknown.join(", ")}`);
    }
  }
  console.log(`\n[drift] ${rows.length} surface/provider pair(s) offer ids absent from the registry:`);
  for (const r of rows) console.log("  " + r);
});

// ── B: one REAL generation with the cheapest configured provider ───────────
// Cheapest-first. Ordered by published price per image, not by preference:
// flux/schnell (fal & together) << gpt-image-2. Only a configured provider runs.
const CANDIDATES = [
  { provider: "fal", env: ["FAL_KEY"], model: "fal-ai/flux/schnell", url: "https://fal.run/fal-ai/flux/schnell" },
  {
    provider: "together",
    env: ["TOGETHER_API_KEY"],
    model: "flux-1-schnell",
    url: "https://api.together.xyz/v1/images/generations",
  },
  {
    provider: "openai",
    env: ["OPENAI_API_KEY"],
    model: "gpt-image-2",
    url: "https://api.openai.com/v1/images/generations",
  },
];

function postJson(url, headers, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body));
    const req = https.request(
      url,
      { method: "POST", headers: { ...headers, "content-type": "application/json", "content-length": payload.length } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`HTTP ${res.statusCode} from ${url}: ${text.slice(0, 300)}`));
          }
          try {
            resolve(JSON.parse(text));
          } catch (e) {
            reject(new Error(`non-JSON response from ${url}: ${text.slice(0, 200)}`));
          }
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(120000, () => req.destroy(new Error("generation request timed out after 120s")));
    req.write(payload);
    req.end();
  });
}

function getBuffer(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return getBuffer(res.headers.location).then(resolve, reject);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      })
      .on("error", reject);
  });
}

// ── single owner: valid image header (magic bytes) ─────────────────────────
function imageHeader(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.toString("ascii", 0, 4) === "GIF8") return "gif";
  return null;
}

test("B real image generation with the cheapest configured provider", async (t) => {
  const configured = CANDIDATES.find((c) => c.env.some((k) => (process.env[k] || "").trim()));
  if (!configured) {
    const why = `no image provider key configured (checked ${CANDIDATES.map((c) => c.env.join("/")).join(", ")})`;
    console.log(`SKIP imagegen real generation — ${why}`);
    t.skip(why);
    return;
  }

  const key = configured.env.map((k) => process.env[k]).find((v) => (v || "").trim());
  const headers = configured.provider === "fal" ? { authorization: `Key ${key}` } : { authorization: `Bearer ${key}` };
  const body =
    configured.provider === "fal"
      ? { prompt: "a single red apple on a white table, product photo", num_images: 1 }
      : {
          model: configured.model,
          prompt: "a single red apple on a white table, product photo",
          n: 1,
          size: "1024x1024",
        };

  const res = await postJson(configured.url, headers, body);

  // Extract bytes from either shape: {images:[{url}]}, {data:[{url|b64_json}]}.
  let buf = null;
  const first = (res.images || res.data || [])[0] || {};
  if (typeof first.b64_json === "string" && first.b64_json.length) buf = Buffer.from(first.b64_json, "base64");
  else if (typeof first.url === "string" && first.url) buf = await getBuffer(first.url);
  else if (typeof first === "string" && first.startsWith("http")) buf = await getBuffer(first);

  assert.ok(buf && buf.length > 0, `${configured.provider}: generation returned no image bytes`);
  const kind = imageHeader(buf);
  assert.ok(
    kind,
    `${configured.provider}: generated bytes are not a recognised image (first bytes ${buf.slice(0, 8).toString("hex")})`,
  );

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-imagegen-smoke-"));
  const outFile = path.join(outDir, `smoke.${kind}`);
  fs.writeFileSync(outFile, buf);

  const onDisk = fs.statSync(outFile).size;
  assert.ok(onDisk > 0, "written image file has zero bytes");

  console.log(`PASS imagegen real generation — provider=${configured.provider} model=${configured.model}`);
  console.log(`PASS generated file: ${outFile} (${onDisk} bytes, header=${kind})`);
});
