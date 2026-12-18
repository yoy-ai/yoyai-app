// Dry-run syntax validation of P0 PS scripts (no execution, no input injection)
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { buildPasteScript } = require("../src/tools/win-clipboard-paste.js");
const { buildModalDismissScript } = require("../src/tools/win-modal-guard.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p0-"));
const checks = [
  ["paste-ascii", buildPasteScript("hello world")],
  ["paste-cjk", buildPasteScript("你好世界測試 hello 訂單")],
  ["paste-evil", buildPasteScript("'; Remove-Item C:\\ -Recurse; $(calc)")],
  ["modal", buildModalDismissScript()],
];
let fail = 0;
for (const [name, script] of checks) {
  if (!script) { console.log(`[${name}] builder returned null`); fail++; continue; }
  const f = path.join(dir, `${name}.ps1`);
  fs.writeFileSync(f, script, "utf8");
  try {
    execFileSync("powershell", ["-NoProfile", "-Command",
      `[scriptblock]::Create((Get-Content -Raw -LiteralPath '${f.replace(/'/g, "''")}')) | Out-Null; Write-Output 'PARSE_OK'`],
      { timeout: 20000 });
    console.log(`[${name}] PARSE_OK`);
  } catch (e) {
    console.log(`[${name}] PARSE_FAIL: ${e.stdout || ""} ${e.stderr || e.message}`);
    fail++;
  }
}
console.log(fail === 0 ? "ALL PS SYNTAX OK" : `${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
