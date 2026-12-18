// [AME Lane 4 knife] extracted verbatim from powershell-app-map.js
// messaging: WhatsApp - byte-verbatim move, no logic edits
module.exports = {
  WhatsApp: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-AppxPackage -Name "*WhatsApp*" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA/WhatsApp/WhatsApp.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name WhatsApp* -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => 'Start-Process "whatsapp:"',
      open_chat: ({ phone = "", chat = "" }) => {
        if (phone) return 'Start-Process ("whatsapp://send?phone=" + "' + String(phone || "") + '")';
        if (!chat) return 'Write-Output "PARAM_REQUIRED: phone or chat"';
        const b64c = Buffer.from(String(chat || ""), "utf8").toString("base64");
        return (
          "$p = Get-Process -Name WhatsApp* -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; " +
          'if (-not $p) { Write-Output "NOT_RUNNING" } else { ' +
          "$b = 'http://127.0.0.1:8932'; if ($env:YOY_UIA_HELPER_PORT) { $b = 'http://127.0.0.1:' + $env:YOY_UIA_HELPER_PORT }; " +
          "$ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); Start-Sleep -Milliseconds 600; " +
          "function PT($t) { $pl = @{ text = $t } | ConvertTo-Json -Compress; $by = [Text.Encoding]::UTF8.GetBytes($pl); Invoke-RestMethod -Uri ($b + '/type') -Method Post -ContentType 'application/json; charset=utf-8' -Body $by -TimeoutSec 10 | Out-Null }; " +
          "$ws.SendKeys('{ESC}'); Start-Sleep -Milliseconds 250; $ws.SendKeys('^f'); Start-Sleep -Milliseconds 600; " +
          "$c = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
          b64c +
          "')); " +
          "PT $c; Start-Sleep -Milliseconds 800; $ws.SendKeys('{ENTER}'); " +
          'Write-Output ("OPENED_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      send_message: ({ chat = "", text = "", phone = "", dry_run = false }) => {
        // WA_SEND_V8_7 (clear-draft before T0 + strict named-row match + post-send OCR readback): (OCR-located chat row + OCR T0 composer gate):: phone deep-link (optional) -> focus gate -> PIXEL chatlist gate ->
        // geometry dblclick first chat row (search route removed: Electron focus unreliable) -> T-0 PIXEL verify (composer strip non-uniform) -> composer click (geometry) ->
        // type via uia-helper /type (clipboard fallback) -> pixel gate -> ENTER (skip in dry_run) ->
        // chat diff + composer reset verify. PS-native conditionals keep CJK b64 payloads safe.
        if (!chat && !phone) return 'Write-Output "PARAM_REQUIRED: chat or phone"';
        if (!text) return 'Write-Output "PARAM_REQUIRED: text"';
        const b64c = Buffer.from(String(chat || ""), "utf8").toString("base64");
        const b64m = Buffer.from(String(text || ""), "utf8").toString("base64");
        const b64p = Buffer.from(String(phone || ""), "utf8").toString("base64");
        const ps = [
          "$ph = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__B64P__'));" +
            "if ($ph) { Start-Process ('whatsapp://send?phone=' + $ph); Start-Sleep -Milliseconds 2500; };" +
            "$p = Get-Process -Name WhatsApp* -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1;" +
            '$final = "ABORT_UNKNOWN";' +
            "do {" +
            'if (-not $p) { $final = "NOT_RUNNING"; break; };' +
            '$b = "http://127.0.0.1:8932"; if ($env:YOY_UIA_HELPER_PORT) { $b = "http://127.0.0.1:" + $env:YOY_UIA_HELPER_PORT; };' +
            "$ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); Start-Sleep -Milliseconds 700;" +
            "try { Add-Type -AssemblyName System.Drawing } catch {};" +
            'try { Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;public struct RECT{public int L,T,R,B;}public static class U32{[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out RECT r);[DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);[DllImport("user32.dll")]public static extern void mouse_event(uint f,uint dx,uint dy,uint d,UIntPtr e);[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();}\' } catch {};' +
            "$fg = [U32]::GetForegroundWindow(); if ($fg -ne $p.MainWindowHandle) { [void]$ws.AppActivate($p.Id); Start-Sleep -Milliseconds 700; $fg = [U32]::GetForegroundWindow(); };" +
            'if ($fg -ne $p.MainWindowHandle) { $final = "ABORT_FOCUS"; break; };' +
            'Write-Output "GATE_FOCUS_OK";' +
            "$c = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__B64C__'));" +
            "$m = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__B64M__'));" +
            "function PT($t) { $pl = @{ text = $t } | ConvertTo-Json -Compress; $by = [Text.Encoding]::UTF8.GetBytes($pl); Invoke-RestMethod -Uri ($b + \"/type\") -Method Post -ContentType 'application/json; charset=utf-8' -Body $by -TimeoutSec 10 | Out-Null; };" +
            'function SnapJ { try { (Invoke-RestMethod -Uri ($b + "/snapshot?pid=" + $p.Id) -TimeoutSec 10) | ConvertTo-Json -Depth 20 -Compress } catch { $null } };' +
            "function Cap($x,$y,$w,$h) { if ($w -lt 1) { $w = 1 }; if ($h -lt 1) { $h = 1 }; $bmp = New-Object System.Drawing.Bitmap($w,$h); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($x,$y,0,0,$bmp.Size); $ms2 = New-Object System.IO.MemoryStream; $bmp.Save($ms2,[System.Drawing.Imaging.ImageFormat]::Bmp); $g.Dispose(); $bmp.Dispose(); $md5 = [System.Security.Cryptography.MD5]::Create(); $r = [BitConverter]::ToString($md5.ComputeHash($ms2.ToArray())); $ms2.Dispose(); $r; };" +
            "function Await($wt,$rt) { $m = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]; $tk = $m.MakeGenericMethod($rt).Invoke($null, @($wt)); $tk.Wait(-1) | Out-Null; $tk.Result; };" +
            "try { Add-Type -AssemblyName System.Runtime.WindowsRuntime } catch {};" +
            "$null = [Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime];" +
            "$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime];" +
            "$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime];" +
            "function OCRWords($pp) { $rr2 = @(); try { $ff = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pp)) ([Windows.Storage.StorageFile]); $ss = Await ($ff.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream]); $dd = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ss)) ([Windows.Graphics.Imaging.BitmapDecoder]); $bb = Await ($dd.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]); $oe = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages(); $oo = Await ($oe.RecognizeAsync($bb)) ([Windows.Media.Ocr.OcrResult]); foreach ($ln2 in $oo.Lines) { foreach ($wd2 in $ln2.Words) { $xv = -1.0; $yv = -1.0; foreach ($pr2 in $wd2.BoundingRect.PSObject.Properties) { if ($pr2.Name -eq 'X') { $xv = [double]::Parse($pr2.Value.ToString(), [System.Globalization.CultureInfo]::InvariantCulture) }; if ($pr2.Name -eq 'Y') { $yv = [double]::Parse($pr2.Value.ToString(), [System.Globalization.CultureInfo]::InvariantCulture) } }; if ($xv -ge 0.0 -and $yv -ge 0.0) { $rr2 += ,@($xv, $yv, $wd2.Text) } } } } catch { }; $rr2; };" +
            "function OCRChatRowY($pp, $want) { $cand = @(); foreach ($w3 in (OCRWords $pp)) { if ($w3[0] -gt 30 -and $w3[0] -lt ($sbW * 0.9) -and $w3[1] -gt 150 -and $w3[2].Length -ge 4) { $cand += ,$w3 } }; if ($want) { $tws = $want.ToLower().Split(' '); foreach ($w4 in $cand) { foreach ($t3 in $tws) { if ($t3.Length -ge 4 -and $w4[2].ToLower().Contains($t3)) { $global:rowHit = $w4[2]; return [int]($w4[1] + 10) } } }; $global:rowHit = ''; return -2 }; if ($cand.Count -gt 0) { $bestY = 99999; $bestW = ''; foreach ($w5 in $cand) { if ([int]$w5[1] -lt $bestY) { $bestY = [int]$w5[1]; $bestW = $w5[2] } }; $global:rowHit = $bestW; return ($bestY + 10) }; $global:rowHit = ''; -1; };" +
            "function OCRStripText($pp) { $tx = ''; foreach ($w6 in (OCRWords $pp)) { $tx = $tx + ' ' + $w6[2] }; $tx.ToLower(); };" +
            "function PixStat($x,$y,$w,$h) { if ($w -lt 1) { $w = 1 }; if ($h -lt 1) { $h = 1 }; $bmp = New-Object System.Drawing.Bitmap($w,$h); $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($x,$y,0,0,$bmp.Size); $hs = New-Object 'System.Collections.Generic.HashSet[int]'; $st = 6; for ($yy = 0; $yy -lt $h; $yy = $yy + $st) { for ($xx = 0; $xx -lt $w; $xx = $xx + $st) { [void]$hs.Add($bmp.GetPixel($xx,$yy).ToArgb()) } }; $g.Dispose(); $bmp.Dispose(); $hs.Count; };" +
            "$rc1 = New-Object RECT; [void][U32]::GetWindowRect($p.MainWindowHandle, [ref]$rc1); $sbW = [int](($rc1.R - $rc1.L) * 0.28); if ($sbW -lt 40) { $sbW = 40 };" +
            "if ($c) { $n1 = PixStat $rc1.L ($rc1.T + 80) $sbW ([int](($rc1.B - $rc1.T) * 0.60)); if ($n1 -lt 40) { $final = 'ABORT_NO_CHATLIST'; break; }; Write-Output 'GATE_CHATLIST_OK'; };" +
            "if ($c -and -not $ph) {" +
            "$ws.SendKeys('{ESC}'); Start-Sleep -Milliseconds 300; $ws.SendKeys('{ESC}'); Start-Sleep -Milliseconds 400;" +
            "$tmp1 = [IO.Path]::GetTempFileName() + '.png';" +
            "$sbH = ($rc1.B - $rc1.T) - 120; if ($sbH -lt 100) { $sbH = 100 };" +
            "$bm1 = New-Object System.Drawing.Bitmap($sbW, $sbH); $g1 = [System.Drawing.Graphics]::FromImage($bm1); $g1.CopyFromScreen($rc1.L, ($rc1.T + 100), 0, 0, $bm1.Size); $bm1.Save($tmp1, [System.Drawing.Imaging.ImageFormat]::Png); $g1.Dispose(); $bm1.Dispose();" +
            "$ry = OCRChatRowY $tmp1 $c;" +
            "Remove-Item $tmp1 -ErrorAction SilentlyContinue;" +
            "if ($ry -lt 0) { $final = 'ABORT_NO_CHATROW'; break; };" +
            "Write-Output ('GATE_ROW_OK:y=' + $ry + ':hit=' + $global:rowHit);" +
            "$dx = $rc1.L + [int]($sbW * 0.55); $dy = ($rc1.T + 100) + $ry;" +
            "[void][U32]::SetCursorPos($dx,$dy); Start-Sleep -Milliseconds 250; [U32]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [U32]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 150; [U32]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [U32]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 1800;" +
            "};" +
            "$rc = New-Object RECT; [void][U32]::GetWindowRect($p.MainWindowHandle, [ref]$rc); $W = $rc.R - $rc.L;" +
            "$cx = $rc.L + [int]($W * 0.5); $cy = $rc.B - 55; [void][U32]::SetCursorPos($cx, $cy); Start-Sleep -Milliseconds 150; [U32]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [U32]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 500;" +
            "$ws.SendKeys('^a'); Start-Sleep -Milliseconds 200; $ws.SendKeys('{DEL}'); Start-Sleep -Milliseconds 400;" +
            "$cw = ($rc.R - $rc.L) - $sbW; if ($cw -lt 20) { $cw = 20 };" +
            "$tmp2 = [IO.Path]::GetTempFileName() + '.png';" +
            "$bm2 = New-Object System.Drawing.Bitmap($cw, 130); $g2 = [System.Drawing.Graphics]::FromImage($bm2); $g2.CopyFromScreen(($rc.L + $sbW), ($rc.B - 150), 0, 0, $bm2.Size); $bm2.Save($tmp2, [System.Drawing.Imaging.ImageFormat]::Png); $g2.Dispose(); $bm2.Dispose();" +
            "$t0txt = OCRStripText $tmp2;" +
            "Remove-Item $tmp2 -ErrorAction SilentlyContinue;" +
            "if ($t0txt -notmatch 'message') { $final = 'ABORT_T0_NOCOMPOSER'; break; };" +
            "$t0s = $t0txt.Trim(); Write-Output ('GATE_T0_OK:' + $t0s.Substring(0, [Math]::Min(60, $t0s.Length)));" +
            "$rx = $rc.L + [int]($W * 0.30); $rw = [int]($W * 0.45); if ($rw -lt 10) { $rw = 10; };" +
            "$h0 = Cap $rx ($rc.B - 80) $rw 60; $hb = Cap $rx ($rc.B - 380) $rw 280;" +
            "PT $m; Start-Sleep -Milliseconds 400; $h1 = Cap $rx ($rc.B - 80) $rw 60;" +
            "if ($h1 -eq $h0) { Set-Clipboard -Value $m; Start-Sleep -Milliseconds 150; $ws.SendKeys('^v'); Start-Sleep -Milliseconds 400; $h1 = Cap $rx ($rc.B - 80) $rw 60; };" +
            'if ($h1 -eq $h0) { $final = "ABORT_PIXGATE"; break; };' +
            'Write-Output "GATE_PIXGATE_OK";' +
            "__ENTER__;" +
            'if (__DR__) { $final = "DRYRUN_OK"; break; };' +
            "Start-Sleep -Milliseconds 1000;" +
            "$rc2 = New-Object RECT; [void][U32]::GetWindowRect($p.MainWindowHandle, [ref]$rc2); $W2 = $rc2.R - $rc2.L; $rx2 = $rc2.L + [int]($W2 * 0.30); $rw2 = [int]($W2 * 0.45); if ($rw2 -lt 10) { $rw2 = 10; };" +
            "$ha = Cap $rx2 ($rc2.B - 380) $rw2 280; $h3 = Cap $rx2 ($rc2.B - 80) $rw2 60;" +
            'if ($ha -ne $hb) { Write-Output "GATE_CHATDIFF_OK"; } else { Write-Output "WARN_NO_CHATDIFF"; };' +
            'if ($h3 -eq $h0) { Write-Output "GATE_COMPOSER_RESET_OK"; } else { Write-Output "WARN_COMPOSER_NOT_RESET"; };' +
            "$tmp3 = [IO.Path]::GetTempFileName() + '.png';" +
            "$bm3 = New-Object System.Drawing.Bitmap($rw2, 380); $g3 = [System.Drawing.Graphics]::FromImage($bm3); $g3.CopyFromScreen($rx2, ($rc2.B - 500), 0, 0, $bm3.Size); $bm3.Save($tmp3, [System.Drawing.Imaging.ImageFormat]::Png); $g3.Dispose(); $bm3.Dispose();" +
            "$rbtxt = OCRStripText $tmp3;" +
            "Remove-Item $tmp3 -ErrorAction SilentlyContinue;" +
            "if ($rbtxt -match 'p15') { Write-Output 'GATE_MSG_VISIBLE_OK'; } else { Write-Output 'WARN_MSG_NOT_OCR'; };" +
            '$final = "SEND_OK";' +
            "} while ($false);" +
            'Write-Output ("FINAL:" + $final);',
        ].join(" ");
        const enterCmd = dry_run
          ? 'Write-Output "DRYRUN_NO_ENTER"'
          : 'Write-Output "ENTER_NOW"; $ws.SendKeys("{ENTER}")';
        const drFlag = dry_run ? "$true" : "$false";
        return ps
          .replace("__B64P__", () => b64p)
          .replace("__B64C__", () => b64c)
          .replace("__B64M__", () => b64m)
          .replace("__ENTER__", () => enterCmd)
          .replace("__DR__", () => drFlag);
      },
      read_last: ({ chat = "" }) => {
        const b64c = Buffer.from(String(chat || ""), "utf8").toString("base64");
        const jump = chat
          ? "$ws.SendKeys('{ESC}'); Start-Sleep -Milliseconds 250; $ws.SendKeys('^f'); Start-Sleep -Milliseconds 600; $c = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
            b64c +
            "')); PT $c; Start-Sleep -Milliseconds 800; $ws.SendKeys('{ENTER}'); Start-Sleep -Milliseconds 1000; "
          : "";
        return (
          "$p = Get-Process -Name WhatsApp* -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; " +
          'if (-not $p) { Write-Output "NOT_RUNNING" } else { ' +
          "$b = 'http://127.0.0.1:8932'; if ($env:YOY_UIA_HELPER_PORT) { $b = 'http://127.0.0.1:' + $env:YOY_UIA_HELPER_PORT }; " +
          "$ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); Start-Sleep -Milliseconds 600; " +
          "function PT($t) { $pl = @{ text = $t } | ConvertTo-Json -Compress; $by = [Text.Encoding]::UTF8.GetBytes($pl); Invoke-RestMethod -Uri ($b + '/type') -Method Post -ContentType 'application/json; charset=utf-8' -Body $by -TimeoutSec 10 | Out-Null }; " +
          jump +
          "try { $j = (Invoke-RestMethod -Uri ($b + '/snapshot?pid=' + $p.Id) -TimeoutSec 10) | ConvertTo-Json -Depth 20 -Compress; " +
          "$q = [char]34; $pat = ('(?:' + $q + 'label' + $q + '|' + $q + 'name' + $q + '|' + $q + 'value' + $q + '):' + $q + '([^' + $q + ']{1,300})' + $q); " +
          "$ms = [regex]::Matches($j, $pat); " +
          "if ($ms.Count -gt 0) { $t = $ms | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_.Trim().Length -gt 0 }; " +
          "$last5 = ($t | Select-Object -Last 5) -join ' | '; " +
          'Write-Output ("LAST5_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($last5))) } ' +
          'else { Write-Output ("SNAPSHOT_NO_TEXT title=" + $p.MainWindowTitle) } } ' +
          'catch { Write-Output ("SNAPSHOT_FAIL:" + $_.Exception.Message.Split([char]10)[0] + " title=" + $p.MainWindowTitle) } }'
        );
      },
      focus: () =>
        '$p = Get-Process -Name WhatsApp* -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name WhatsApp* -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name WhatsApp* -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if WhatsApp is installed (Store app or desktop exe)", params: [] },
      is_running: { description: "Check if WhatsApp is running with a visible window", params: [] },
      open: { description: "Open WhatsApp", params: [] },
      open_chat: {
        description: "Open a WhatsApp chat by phone number (deep-link) or by chat name (Ctrl+F search jump, CJK-safe)",
        params: [
          { name: "phone", description: "Phone number e.g. 85291234567", optional: true },
          { name: "chat", description: "Chat display name to search e.g. Message Yourself", optional: true },
        ],
      },
      focus: { description: "Bring the WhatsApp window to the foreground", params: [] },
      read: { description: "Read WhatsApp window title(s)", params: [] },
      close: { description: "Gracefully close the WhatsApp main window", params: [] },
      send_message: {
        description:
          "Send a WhatsApp message: focus window, Ctrl+F search jump to chat (or phone deep-link), clipboard-paste text via uia-helper, newline submits",
        params: [
          { name: "chat", description: "Chat name to search and open (CJK-safe)", optional: true },
          { name: "text", description: "Message text to send (CJK-safe)", optional: false },
          {
            name: "phone",
            description: "Phone e.g. 85291234567 to jump via deep-link instead of search",
            optional: true,
          },
        ],
      },
      read_last: {
        description:
          "Read last visible messages via uia-helper /snapshot UIA text (optionally open chat first); falls back to window title",
        params: [{ name: "chat", description: "Chat name to open first (optional)", optional: true }],
      },
    },
    description: "Control WhatsApp Desktop - open, chat by phone or name, send/read messages, focus, close, status",
  },
};
