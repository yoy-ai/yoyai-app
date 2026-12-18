// G13 φ1 — File Upload via CDP DOM.setFileInputFiles
// L1 never-throw; L2 selector+files validation; L3 structured result; L4 no OS dialog dependency (headless-safe); L5 runner-agnostic DI
"use strict";
const { execFileSync } = require("child_process");
// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");

const ABS_RE = /^\//;
const MAX_FILES = 20;

/**
 * @param {Function} send CDP send method: send(method, params) -> Promise
 * @param {string} selector CSS selector of <input type=file> (or its label target)
 * @param {string[]} filePaths absolute local paths to upload
 */
async function uploadFiles(send, selector, filePaths) {
  try {
    if (typeof send !== "function") {
      return { ok: false, code: "BAD_RUNNER", reason: "send is not a function" };
    }
    if (!selector || typeof selector !== "string") {
      return { ok: false, code: "BAD_ARGS", reason: "selector required" };
    }
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      return { ok: false, code: "BAD_ARGS", reason: "filePaths must be non-empty array" };
    }
    if (filePaths.length > MAX_FILES) {
      return { ok: false, code: "TOO_MANY_FILES", reason: `max ${MAX_FILES}` };
    }
    // L2b — paths must be absolute + exist on disk (fail-fast before touching CDP)
    for (const p of filePaths) {
      if (typeof p !== "string" || !ABS_RE.test(p)) {
        return { ok: false, code: "NOT_ABSOLUTE", reason: `path must be absolute: ${p}` };
      }
      try {
        execFileSync("test", ["-f", p], { stdio: "ignore" });
      } catch {
        return { ok: false, code: "FILE_NOT_FOUND", reason: p };
      }
    }
    // Locate the file input node via Runtime.evaluate on the page
    const evalRes = await withEvaluateTimeout(
      async () =>
        send("Runtime.evaluate", {
          expression: `(function(){const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;if(el.tagName!=='INPUT'||el.type!=='file')return 'NOT_FILE_INPUT';return el;})()`,
          returnByValue: false,
        }),
      { label: "file-upload:37" },
    );
    const desc = evalRes && evalRes.result;
    if (!desc || !desc.objectId) {
      const v = desc && desc.value;
      return {
        ok: false,
        code: v === "NOT_FILE_INPUT" ? "NOT_FILE_INPUT" : "INPUT_NOT_FOUND",
        reason: `selector: ${selector}`,
      };
    }
    const objectId = desc.objectId;
    // Get backendNodeId required by DOM.setFileInputFiles
    const nodeRes = await send("DOM.requestNode", { objectId });
    const backendNodeId = nodeRes && nodeRes.nodeId;
    if (backendNodeId == null) return { ok: false, code: "NODE_FAIL", reason: "DOM.requestNode returned no nodeId" };
    await send("DOM.setFileInputFiles", { files: filePaths, nodeId: backendNodeId });
    // L3 — verify the files actually attached (value has names + change event fired)
    const ver = await withEvaluateTimeout(
      async () =>
        send("Runtime.evaluate", {
          expression: `(function(){const el=document.querySelector(${JSON.stringify(selector)});return {count:el.files.length,names:Array.from(el.files).map(f=>f.name)};})()`,
          returnByValue: true,
        }),
      { label: "file-upload:53" },
    );
    const v = ver && ver.result && ver.result.value;
    const attached = v && v.count === filePaths.length;
    // Fire change so React/Vue handlers run
    await withEvaluateTimeout(
      async () =>
        send("Runtime.evaluate", {
          expression: `(function(){const el=document.querySelector(${JSON.stringify(selector)});el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));})()`,
        }),
      { label: "file-upload:60" },
    );
    return attached
      ? { ok: true, code: "UPLOADED", files: v.names }
      : { ok: false, code: "VERIFY_FAIL", reason: `attached ${v ? v.count : 0}/${filePaths.length}` };
  } catch (e) {
    return { ok: false, code: "EXCEPTION", reason: String((e && e.message) || e) };
  }
}

module.exports = { uploadFiles, MAX_FILES };
