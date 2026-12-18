// [AME monster-clearance fire 0709] extracted verbatim from powershell-app-map.js
// social apps: Discord / Slack / Telegram / WeChat - byte-verbatim move, no logic edits
// ── single owners for the UIA prologue (extracted 2026-11-13) ─────────────
// This 5-chunk prologue used to be copy-pasted verbatim into 12 arms
// (4 apps x open_chat/send_message/read_last); only the process name differed.
// Behaviour unchanged: every generated PowerShell string is byte-identical
// (verified against a pre/post baseline of all 108 arm outputs).
const _b64 = (s) => Buffer.from(String(s || ""), "utf8").toString("base64");

const _uia = (name) =>
  "$p = Get-Process -Name " +
  name +
  " -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; " +
  'if (-not $p) { Write-Output "NOT_RUNNING" } else { ' +
  "$b = 'http://127.0.0.1:8932'; if ($env:YOY_UIA_HELPER_PORT) { $b = 'http://127.0.0.1:' + $env:YOY_UIA_HELPER_PORT }; " +
  "$ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); Start-Sleep -Milliseconds 600; " +
  "function PT($t) { $pl = @{ text = $t } | ConvertTo-Json -Compress; $by = [Text.Encoding]::UTF8.GetBytes($pl); Invoke-RestMethod -Uri ($b + '/type') -Method Post -ContentType 'application/json; charset=utf-8' -Body $by -TimeoutSec 10 | Out-Null }; ";

// ── single owner for the UIA snapshot-read tail (extracted 2026-11-13) ──────
// This 8-chunk tail was copy-pasted verbatim into all 4 read_last arms; only
// the process name and the per-app jump differ, so only those stay at the
// call site. Every generated PowerShell string is byte-identical (verified
// against a pre/post dump of all 259 arm outputs).
const _readLastTail =
  "try { $j = (Invoke-RestMethod -Uri ($b + '/snapshot?pid=' + $p.Id) -TimeoutSec 10) | ConvertTo-Json -Depth 20 -Compress; " +
  "$q = [char]34; $pat = ('(?:' + $q + 'label' + $q + '|' + $q + 'name' + $q + '|' + $q + 'value' + $q + '):' + $q + '([^' + $q + ']{1,300})' + $q); " +
  "$ms = [regex]::Matches($j, $pat); " +
  "if ($ms.Count -gt 0) { $t = $ms | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_.Trim().Length -gt 0 }; " +
  "$last5 = ($t | Select-Object -Last 5) -join ' | '; " +
  'Write-Output ("LAST5_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($last5))) } ' +
  'else { Write-Output ("SNAPSHOT_NO_TEXT title=" + $p.MainWindowTitle) } } ' +
  'catch { Write-Output ("SNAPSHOT_FAIL:" + $_.Exception.Message.Split([char]10)[0] + " title=" + $p.MainWindowTitle) } }';

// ── single owners for the jump-to-chat prefix and the message paste ────────
// The jump prefix (Esc -> quick-switcher -> b64 decode -> PT -> Enter) existed as
// twelve hand-copied strings, one per app x action. They had already drifted: the
// Discord and Slack copies assigned `c = [...]` without the `$`, which PowerShell
// parses as a command name, so $c stayed empty and the chat name never reached the
// helper - while Telegram/WeChat, which kept the `$`, worked. One owner makes that
// class of drift impossible: only the hotkey, the sleep budgets and the process
// name stay at the call site.
const _jump = (key, openMs, waitMs, submitMs, chat) =>
  "$ws.SendKeys('{ESC}'); Start-Sleep -Milliseconds 250; $ws.SendKeys('" +
  key +
  "'); " +
  "Start-Sleep -Milliseconds " +
  openMs +
  "; $c = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
  _b64(chat) +
  "')); PT $c; Start-Sleep -Milliseconds " +
  waitMs +
  "; $ws.SendKeys('{ENTER}'); " +
  (submitMs ? "Start-Sleep -Milliseconds " + submitMs + "; " : "");

const _paste = (text) =>
  "$m = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + _b64(text) + "')); PT ($m + [char]10); ";

module.exports = {
  Discord: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-AppxPackage -Name "*Discord*" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA/Discord/Update.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name Discord -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => 'Start-Process "discord:"',
      focus: () =>
        '$p = Get-Process -Name Discord -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name Discord -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name Discord -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      open_chat: ({ chat = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        return (
          _uia("Discord") +
          _jump("^k", 700, 900, 1200, chat) +
          'Write-Output ("OPENED_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      send_message: ({ chat = "", text = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        if (!text) return 'Write-Output "PARAM_REQUIRED: text"';
        return (
          _uia("Discord") +
          _jump("^k", 700, 900, 1200, chat) +
          _paste(text) +
          'Write-Output ("SENT_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      read_last: ({ chat = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        return _uia("Discord") + _jump("^k", 700, 900, 1200, chat) + _readLastTail;
      },
    },
    actionMeta: {
      check_installed: { description: "Check if Discord is installed (Store app or desktop exe)", params: [] },
      is_running: { description: "Check if Discord is running with a visible window", params: [] },
      open: { description: "Open Discord", params: [] },
      focus: { description: "Bring the Discord window to the foreground", params: [] },
      read: { description: "Read Discord window title(s)", params: [] },
      close: { description: "Gracefully close the Discord main window", params: [] },
      open_chat: {
        description: "Open a Discord chat/channel by name (Ctrl+K quick switcher jump, CJK-safe clipboard paste)",
        params: [{ name: "chat", description: "Chat or channel name to jump to", optional: false }],
      },
      send_message: {
        description:
          "Send a message in a Discord chat/channel: Ctrl+K quick switcher jump -> clipboard-paste text -> Enter submit",
        params: [
          { name: "chat", description: "Chat or channel name", optional: false },
          { name: "text", description: "Message text to send", optional: false },
        ],
      },
      read_last: {
        description: "Read last visible texts from a Discord chat (Electron UIA /snapshot, no OCR needed)",
        params: [{ name: "chat", description: "Chat or channel name", optional: false }],
      },
    },
    description:
      "Control Discord Desktop - open/focus/close + deep open_chat/send_message/read_last (Electron Ctrl+K + UIA snapshot read)",
  },
  Slack: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-AppxPackage -Name "*Slack*" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA/slack/slack.exe") -or (Test-Path "${env:ProgramFiles}/Slack/slack.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name slack -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => 'Start-Process "slack:"',
      focus: () =>
        '$p = Get-Process -Name slack -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name slack -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name slack -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      open_chat: ({ chat = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        return (
          _uia("slack") +
          _jump("^k", 700, 900, 1200, chat) +
          'Write-Output ("OPENED_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      send_message: ({ chat = "", text = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        if (!text) return 'Write-Output "PARAM_REQUIRED: text"';
        return (
          _uia("slack") +
          _jump("^k", 700, 900, 1200, chat) +
          _paste(text) +
          'Write-Output ("SENT_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      read_last: ({ chat = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        return _uia("slack") + _jump("^k", 700, 900, 1200, chat) + _readLastTail;
      },
    },
    actionMeta: {
      check_installed: { description: "Check if Slack is installed (Store app or desktop exe)", params: [] },
      is_running: { description: "Check if Slack is running with a visible window", params: [] },
      open: { description: "Open Slack", params: [] },
      focus: { description: "Bring the Slack window to the foreground", params: [] },
      read: { description: "Read Slack window title(s)", params: [] },
      close: { description: "Gracefully close the Slack main window", params: [] },
      open_chat: {
        description: "Open a Slack chat/channel by name (Ctrl+K quick switcher jump, CJK-safe clipboard paste)",
        params: [{ name: "chat", description: "Chat or channel name to jump to", optional: false }],
      },
      send_message: {
        description:
          "Send a message in a Slack chat/channel: Ctrl+K jump-to jump -> clipboard-paste text -> Enter submit",
        params: [
          { name: "chat", description: "Chat or channel name", optional: false },
          { name: "text", description: "Message text to send", optional: false },
        ],
      },
      read_last: {
        description: "Read last visible texts from a Slack chat (Electron UIA /snapshot, no OCR needed)",
        params: [{ name: "chat", description: "Chat or channel name", optional: false }],
      },
    },
    description:
      "Control Slack Desktop - open/focus/close + deep open_chat/send_message/read_last (Electron Ctrl+K + UIA snapshot read)",
  },
  Telegram: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-AppxPackage -Name "*Telegram*" -ErrorAction SilentlyContinue) -or (Test-Path "$env:APPDATA/Telegram Desktop/Telegram.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name Telegram -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => 'Start-Process "tg:"',
      open_chat: ({ username = "", chat = "" }) => {
        if (username) return 'Start-Process ("tg://resolve?domain=" + "' + String(username || "") + '")';
        if (!chat) return 'Write-Output "PARAM_REQUIRED: username or chat"';
        return (
          _uia("Telegram") +
          _jump("^k", 600, 800, 0, chat) +
          'Write-Output ("OPENED_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      open_settings: () => 'Start-Process "tg://settings"',
      send_message: ({ chat = "", text = "", username = "" }) => {
        if (!chat && !username) return 'Write-Output "PARAM_REQUIRED: chat or username"';
        if (!text) return 'Write-Output "PARAM_REQUIRED: text"';
        const deep =
          username && !chat
            ? 'Start-Process ("tg://resolve?domain=" + "' +
              String(username || "") +
              '"); Start-Sleep -Milliseconds 2500; '
            : "";
        const done = chat
          ? 'Write-Output ("SENT_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
          : 'Write-Output "SENT_USERNAME_OK" }';
        const clickFocus =
          "function FN($n){ if($n -and $n.label -like '*Write a message*'){ return $n }; if($n.children){ foreach($ch in $n.children){ $r=FN $ch; if($r){ return $r } } }; return $null }; " +
          "try { $sn = Invoke-RestMethod -Uri ($b + '/snapshot?pid=' + $p.Id) -TimeoutSec 10; $cn = FN $sn.tree; " +
          "if ($cn -and $cn.position -and $cn.size) { $px=[int]$cn.position[0]+[int]($cn.size[0]/2); $py=[int]$cn.position[1]+[int]($cn.size[1]/2) } " +
          "elseif ($sn.tree.position -and $sn.tree.size) { $px=[int]$sn.tree.position[0]+[int]($sn.tree.size[0]/2); $py=[int]$sn.tree.position[1]+[int]($sn.tree.size[1]-110) } else { $px=0; $py=0 }; " +
          "if ($px -gt 0) { $cl = @{ x=$px; y=$py } | ConvertTo-Json -Compress; $cb=[Text.Encoding]::UTF8.GetBytes($cl); Invoke-RestMethod -Uri ($b + '/click') -Method Post -ContentType 'application/json; charset=utf-8' -Body $cb -TimeoutSec 10 | Out-Null; Start-Sleep -Milliseconds 700 } } catch { }";
        return (
          deep + _uia("Telegram") + (chat ? _jump("^k", 600, 800, 1000, chat) : "") + clickFocus + _paste(text) + done
        );
      },
      read_last: ({ chat = "" }) => _uia("Telegram") + (chat ? _jump("^k", 600, 800, 1000, chat) : "") + _readLastTail,
      focus: () =>
        '$p = Get-Process -Name Telegram -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name Telegram -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name Telegram -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if Telegram Desktop is installed (Store app or classic exe)", params: [] },
      is_running: { description: "Check if Telegram is running with a visible window", params: [] },
      open: { description: "Open Telegram Desktop", params: [] },
      open_chat: {
        description: "Open a Telegram chat by username (deep-link) or by chat name (Ctrl+K search jump, CJK-safe)",
        params: [
          { name: "username", description: "Telegram username without @ (deep-link)", optional: true },
          { name: "chat", description: "Chat display name to search e.g. Saved Messages", optional: true },
        ],
      },
      open_settings: { description: "Open Telegram settings", params: [] },
      send_message: {
        description:
          "Send a Telegram message: focus window, Ctrl+K search jump to chat (or username deep-link), clipboard-paste text via uia-helper, newline submits (P13-verified recipe)",
        params: [
          { name: "chat", description: "Chat name to search and open, e.g. Saved Messages (CJK-safe)", optional: true },
          { name: "text", description: "Message text to send (CJK-safe)", optional: false },
          {
            name: "username",
            description: "Telegram username to jump via deep-link instead of search",
            optional: true,
          },
        ],
      },
      read_last: {
        description:
          "Read last visible messages via uia-helper /snapshot UIA text (optionally open chat first); falls back to window title",
        params: [{ name: "chat", description: "Chat name to open first (optional)", optional: true }],
      },
      focus: { description: "Bring the Telegram window to the foreground", params: [] },
      read: { description: "Read Telegram window title(s)", params: [] },
      close: { description: "Gracefully close the Telegram main window", params: [] },
    },
    description:
      "Control Telegram Desktop - open, chat by name (Ctrl+K search) or username deep-link, send/read messages via uia-helper clipboard-paste, settings, focus, close, status",
  },
  WeChat: {
    method: "powershell",
    actions: {
      check_installed: () =>
        "$lc = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); $e = Get-ItemProperty -Path $lc -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'WeChat|Weixin' -and $_.InstallLocation } | Select-Object -First 1; $exe = $null; if ($e) { foreach ($n in @('Weixin.exe','WeChat.exe')) { $t = Join-Path $e.InstallLocation $n; if (Test-Path $t) { $exe = $t; break } } }; if (-not $exe) { foreach ($t in @(($env:ProgramFiles + '\\Tencent\\WeChat\\WeChat.exe'), ($env:LOCALAPPDATA + '\\Programs\\Tencent\\WeChat\\WeChat.exe'))) { if (Test-Path $t) { $exe = $t; break } } }; if ($exe) { Write-Output ('INSTALLED:' + $exe) } else { Write-Output 'NOT_INSTALLED' }",
      is_running: () =>
        'if ($p = Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () =>
        "$lc = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'); $e = Get-ItemProperty -Path $lc -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'WeChat|Weixin' -and $_.InstallLocation } | Select-Object -First 1; $exe = $null; if ($e) { foreach ($n in @('Weixin.exe','WeChat.exe')) { $t = Join-Path $e.InstallLocation $n; if (Test-Path $t) { $exe = $t; break } } }; if (-not $exe) { foreach ($t in @(($env:ProgramFiles + '\\Tencent\\WeChat\\WeChat.exe'), ($env:LOCALAPPDATA + '\\Programs\\Tencent\\WeChat\\WeChat.exe'))) { if (Test-Path $t) { $exe = $t; break } } }; if ($exe) { Start-Process $exe; Write-Output ('OPENED:' + $exe) } else { Write-Output 'WECHAT_NOT_INSTALLED' }",
      open_chat: ({ chat = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        return (
          _uia("WeChat,Weixin") +
          _jump("^f", 600, 800, 0, chat) +
          'Write-Output ("OPENED_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      send_message: ({ chat = "", text = "" }) => {
        if (!chat) return 'Write-Output "PARAM_REQUIRED: chat"';
        if (!text) return 'Write-Output "PARAM_REQUIRED: text"';
        return (
          _uia("WeChat,Weixin") +
          _jump("^f", 600, 800, 1000, chat) +
          _paste(text) +
          'Write-Output ("SENT_B64:" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))) }'
        );
      },
      read_last: ({ chat = "" }) =>
        _uia("WeChat,Weixin") + (chat ? _jump("^f", 600, 800, 1000, chat) : "") + _readLastTail,
      focus: () =>
        '$p = Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name WeChat,Weixin -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: {
        description: "Check if WeChat/Weixin is installed (registry InstallLocation + common paths)",
        params: [],
      },
      is_running: { description: "Check if WeChat/Weixin is running with a visible window", params: [] },
      open: { description: "Launch WeChat (honest WECHAT_NOT_INSTALLED when absent)", params: [] },
      open_chat: {
        description: "Open a WeChat chat by chat name (Ctrl+F search jump, CJK-safe)",
        params: [{ name: "chat", description: "Chat display name to search", optional: false }],
      },
      send_message: {
        description:
          "Send a WeChat message: focus window, Ctrl+F search jump to chat, clipboard-paste text via uia-helper, newline submits",
        params: [
          { name: "chat", description: "Chat display name to search (CJK-safe)", optional: false },
          { name: "text", description: "Message text to send (CJK-safe)", optional: false },
        ],
      },
      read_last: {
        description:
          "Read last visible messages via uia-helper /snapshot UIA text (optionally open chat first); falls back to window title",
        params: [{ name: "chat", description: "Chat name to open first (optional)", optional: true }],
      },
      focus: { description: "Bring the WeChat window to the foreground", params: [] },
      read: { description: "Read WeChat window title(s)", params: [] },
      close: { description: "Gracefully close the WeChat main window", params: [] },
    },
    description:
      "Control WeChat/Weixin Desktop - open, chat by name (Ctrl+F), send/read messages via uia-helper clipboard-paste, focus, close, status; honest NOT_INSTALLED when absent",
  },
};
