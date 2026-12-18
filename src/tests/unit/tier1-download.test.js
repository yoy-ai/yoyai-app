/**
 * tier1-download.test.js — INSTAL-01 review regression tests
 * Extracts the SHIPPED downloadFile() from installer/tier1.js via vm and tests
 * redirect following (gyan.dev 303), non-2xx rejection, and redirect-loop guard,
 * plus the ffmpeg detection-path fix (F-1, win32 only).
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const EventEmitter = require("events");

const TIER1 = path.join(__dirname, "..", "..", "installer", "tier1.js");

function extractFn(name) {
  const src = fs.readFileSync(TIER1, "utf8");
  const start = src.indexOf(`function ${name}`);
  if (start === -1) throw new Error(`${name} not found in tier1.js`);
  let depth = 0, i = start;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

function makeSandbox(httpsImpl, fsImpl) {
  const sandbox = { https: httpsImpl, fs: fsImpl, boundary: fsImpl, URL, console, Promise, Error, parseInt, Math };
  vm.createContext(sandbox);
  vm.runInContext(extractFn("downloadFile") + "\ndownloadFile;", sandbox);
  return sandbox;
}

function fakeRes(statusCode, headers) {
  const r = new EventEmitter();
  r.statusCode = statusCode;
  r.headers = headers || {};
  r.resume = () => {};
  return r;
}

describe("tier1 downloadFile (INSTAL-01 fixes)", () => {
  it("follows a 303 redirect to the final URL and completes", async () => {
    const calls = [];
    const optsSeen = [];
    const https = {
      get(url, opts, cb) {
        if (typeof opts === "function") { cb = opts; opts = {}; }
        optsSeen.push(opts);
        calls.push(url);
        if (url.includes("ffmpeg-release-essentials")) {
          const r = fakeRes(303, { location: "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.0.2-essentials_build.zip" });
          cb(r);
        } else {
          const r = fakeRes(200, { "content-length": "10" });
          cb(r);
          r.emit("data", Buffer.from("0123456789"));
          r.emit("end");
        }
        return { on() {} };
      },
    };
    let closed = false;
    const fakeFs = { createWriteStream: () => ({ write() {}, close(cb) { closed = true; cb && cb(); } }) };
    const sb = makeSandbox(https, fakeFs);
    const lines = [];
    await sb.downloadFile("https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip", "C:\\tmp\\f.zip", (l) => lines.push(l));
    expect(calls.length).toBe(2);
    expect(calls[1]).toContain("ffmpeg-9.0.2-essentials_build.zip");
    expect(closed).toBe(true);
    expect(lines.some((l) => l.includes("100%"))).toBe(true);
    // W53: the download must carry an inactivity timeout, else a stalled CDN
    // hangs the install forever at whatever % it reached.
    expect(optsSeen[0]).toMatchObject({ timeout: 60000 });
  });

  it("rejects on non-2xx (404) instead of silently resolving", async () => {
    const https = { get(url, opts, cb) { if (typeof opts === "function") cb = opts; cb(fakeRes(404, {})); return { on() {}, setTimeout() {} }; } };
    const fakeFs = { createWriteStream: () => ({ write() {}, close(cb) { cb && cb(); } }) };
    const sb = makeSandbox(https, fakeFs);
    await expect(sb.downloadFile("https://example.com/missing.zip", "x.zip", () => {})).rejects.toThrow(/HTTP 404/);
  });

  it("stops after 5 redirects (loop guard)", async () => {
    const https = { get(url, opts, cb) { if (typeof opts === "function") cb = opts; cb(fakeRes(302, { location: url + "/loop" })); return { on() {}, setTimeout() {} }; } };
    const fakeFs = { createWriteStream: () => ({ write() {}, close(cb) { cb && cb(); } }) };
    const sb = makeSandbox(https, fakeFs);
    await expect(sb.downloadFile("https://example.com/a", "a.zip", () => {})).rejects.toThrow(/Too many redirects/);
  });

  it("F-1 (win32): ffmpeg detection includes installer's own %APPDATA% destination", () => {
    if (process.platform !== "win32") return; // mac path list differs by design
    const { TOOLS } = require("../../installer/tier1");
    const ffmpeg = TOOLS.find((t) => t.id === "ffmpeg");
    const first = (ffmpeg.paths || [])[0] || "";
    expect(first.toLowerCase()).toContain(path.join("yoyai", "system", "bin"));
    expect(first.toLowerCase()).toContain("ffmpeg.exe");
  });
});
