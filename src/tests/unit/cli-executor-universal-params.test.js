/**
 * Regression lock: "use_app CLI executor silently drops universal params"
 * Bug (2026-09-27): _buildCLIExecutor destructured ONLY {action, args, command}
 * while the use_app schema advertises path/filename/url/content/name.
 * Universal params were silently dropped -> CLI actions failed worldwide.
 * (win32 quoting branch is code-reviewed; these tests exercise the posix path)
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_SRC = path.join(__dirname, "..", "..", "app-control", "index.js");
const execAsyncReal = promisify(execFile);

// Fake CLI = a shell script that JSON-echoes its argv. Avoids nested-quote
// explosions that broke the first version of this test.
const FAKE = path.join(os.tmpdir(), "yoy-fake-cli.sh");

function getBuildCLIExecutor() {
  const src = fs.readFileSync(ENGINE_SRC, "utf8");
  const m = src.match(/function _buildCLIExecutor[\s\S]*?\n\}/);
  if (!m) throw new Error("_buildCLIExecutor not found in engine source");
  // require shim: new Function scope has no module require; the patched
  // production code calls require("os") inline, so we inject a resolver.
  const requireShim = (name) => {
    if (name === "os") return os;
    if (name === "fs") return fs;
    throw new Error("test shim: unexpected require: " + name);
  };
  const factory = new Function("execAsync", "fs", "require", m[0] + "\nreturn _buildCLIExecutor;");
  const shellExecAsync = async (cmd, opts) => execAsyncReal("/bin/sh", ["-c", cmd], opts);
  return factory(shellExecAsync, fs, requireShim);
}

describe.skipIf(process.platform === "win32")("[prod-fix] _buildCLIExecutor universal params (2026-09-27)", () => {
  beforeAll(() => {
    fs.writeFileSync(
      FAKE,
      "#!/bin/sh\nnode -e 'const a=process.argv.slice(1);console.log(JSON.stringify(a))' \"$@\"\n",
    );
    fs.chmodSync(FAKE, 0o755);
  });

  it("forwards path to the CLI (the LibreOffice bug)", async () => {
    const build = getBuildCLIExecutor();
    const exec = build("libreoffice", FAKE);
    const out = await exec({ action: "document open", path: "/tmp/file.txt" });
    const argv = JSON.parse(out.replace(/^✅ libreoffice: /, ""));
    expect(argv).toContain("/tmp/file.txt");
    expect(argv[0]).toBe("document");
    expect(argv[1]).toBe("open");
  });

  it("forwards filename, url and name in stable order", async () => {
    const build = getBuildCLIExecutor();
    const exec = build("vlc", FAKE);
    const out = await exec({ action: "play", filename: "/tmp/a.mp4", url: "https://example.com", name: "movie" });
    const argv = JSON.parse(out.replace(/^✅ vlc: /, ""));
    expect(argv).toEqual(["play", "/tmp/a.mp4", "https://example.com", "movie"]);
  });

  it("writes content to a temp file and passes the path", async () => {
    const build = getBuildCLIExecutor();
    const exec = build("joplin", FAKE);
    const out = await exec({ action: "note add", content: "hello world" });
    const argv = JSON.parse(out.replace(/^✅ joplin: /, ""));
    const tmpPath = argv.find((a) => String(a).includes("yoy-cli-content-"));
    expect(tmpPath).toBeTruthy();
    expect(fs.readFileSync(tmpPath, "utf8")).toBe("hello world");
    fs.unlinkSync(tmpPath);
  });

  it("shell-quotes paths with spaces", async () => {
    const build = getBuildCLIExecutor();
    const exec = build("blender", FAKE);
    const out = await exec({ action: "open", path: "/tmp/my file.blend" });
    const argv = JSON.parse(out.replace(/^✅ blender: /, ""));
    expect(argv).toContain("/tmp/my file.blend");
  });

  it("keeps legacy behaviour when only action/args passed (no regression)", async () => {
    const build = getBuildCLIExecutor();
    const exec = build("ollama", FAKE);
    const out = await exec({ action: "list", args: "--quiet" });
    const argv = JSON.parse(out.replace(/^✅ ollama: /, ""));
    expect(argv).toEqual(["list", "--quiet"]);
  });
});
