// [AME monster-clearance fire 0709] extracted verbatim from powershell-app-map.js
// design/ai/misc: Canva / CapCut / ChatGPT / iCloud / Facebook / WinRAR - byte-verbatim move, no logic edits
module.exports = {
  Canva: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if (Get-AppxPackage -Name "*Canva*" -ErrorAction SilentlyContinue) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process | Where-Object { $_.Name -like "*Canva*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => 'Start-Process "canva:"',
      open_design: ({ url = "" }) => 'Start-Process ("canva://design?url=" + "' + String(url || "") + '")',
      focus: () =>
        '$p = Get-Process | Where-Object { $_.Name -like "*Canva*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process | Where-Object { $_.Name -like "*Canva*" -and $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process | Where-Object { $_.Name -like "*Canva*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if the Canva app (Microsoft Store) is installed", params: [] },
      is_running: { description: "Check if Canva app is running", params: [] },
      open: { description: "Open the Canva app", params: [] },
      open_design: {
        description: "Open a specific Canva design by URL",
        params: [{ name: "url", description: "Canva design URL", optional: true }],
      },
      focus: { description: "Bring Canva to the foreground", params: [] },
      read: { description: "Read Canva window title(s)", params: [] },
      close: { description: "Gracefully close the Canva app", params: [] },
    },
    description: "Control the Canva Windows app - open, open design, focus, close, status",
  },
  CapCut: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-AppxPackage -Name "*CapCut*" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA/CapCut/CapCut.exe") -or (Test-Path "$env:LOCALAPPDATA/Programs/CapCut/CapCut.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process | Where-Object { $_.Name -like "*CapCut*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => 'Start-Process "capcut:"',
      focus: () =>
        '$p = Get-Process | Where-Object { $_.Name -like "*CapCut*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process | Where-Object { $_.Name -like "*CapCut*" -and $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process | Where-Object { $_.Name -like "*CapCut*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if CapCut is installed (Store app or desktop exe)", params: [] },
      is_running: { description: "Check if CapCut is running", params: [] },
      open: { description: "Open CapCut video editor", params: [] },
      focus: { description: "Bring CapCut to the foreground", params: [] },
      read: { description: "Read CapCut window title(s)", params: [] },
      close: { description: "Gracefully close CapCut", params: [] },
    },
    description: "Control CapCut video editor - open, focus, close, status",
  },
  ChatGPT: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-AppxPackage -Name "*ChatGPT*" -ErrorAction SilentlyContinue) -or (Test-Path "$env:LOCALAPPDATA/Programs/ChatGPT/ChatGPT.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$e = "$env:LOCALAPPDATA/Programs/ChatGPT/ChatGPT.exe"; if (Test-Path $e) { Start-Process $e } else { Start-Process "chatgpt://" }',
      is_running: () =>
        'if ($p = Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if ChatGPT is installed on this machine", params: [] },
      open: { description: "Open ChatGPT", params: [] },
      is_running: { description: "Check if ChatGPT is running with a visible window", params: [] },
      focus: { description: "Bring ChatGPT window to the foreground", params: [] },
      read: { description: "Read ChatGPT window titles", params: [] },
      close: { description: "Request ChatGPT window close", params: [] },
    },
    description: "Control ChatGPT desktop app - open, focus, close, status",
  },
  iCloud: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Test-Path "${env:ProgramFiles(x86)}/iCloud/iCloud.exe") -or (Get-AppxPackage -Name "*AppleInc.iCloud*" -ErrorAction SilentlyContinue)) { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$p = "${env:ProgramFiles(x86)}/iCloud/iCloud.exe"; if (Test-Path $p) { Start-Process $p } else { Start-Process "icloud://" }',
      is_running: () =>
        'if ($p = Get-Process -Name iCloud -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name iCloud -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name iCloud -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name iCloud -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if iCloud is installed on this machine", params: [] },
      open: { description: "Open iCloud", params: [] },
      is_running: { description: "Check if iCloud is running with a visible window", params: [] },
      focus: { description: "Bring iCloud window to the foreground", params: [] },
      read: { description: "Read iCloud window titles", params: [] },
      close: { description: "Request iCloud window close", params: [] },
    },
    description: "Control iCloud for Windows - open, focus, close, status",
  },
  Facebook: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if (Get-AppxPackage -Name "*Facebook*" -ErrorAction SilentlyContinue) { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$a = Get-AppxPackage -Name "*Facebook*" -ErrorAction SilentlyContinue | Select-Object -First 1; if ($a) { Start-Process ("shell:AppsFolder/" + $a.PackageFamilyName + "!App") } else { Start-Process "https://www.facebook.com" }',
      is_running: () =>
        'if ($p = Get-Process -Name Facebook -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name Facebook -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name Facebook -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name Facebook -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if Facebook is installed on this machine", params: [] },
      open: { description: "Open Facebook", params: [] },
      is_running: { description: "Check if Facebook is running with a visible window", params: [] },
      focus: { description: "Bring Facebook window to the foreground", params: [] },
      read: { description: "Read Facebook window titles", params: [] },
      close: { description: "Request Facebook window close", params: [] },
    },
    description: "Control Facebook app - open via Store app or web, focus, close, status",
  },
  WinRAR: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Test-Path "$env:ProgramFiles/WinRAR/WinRAR.exe") -or (Test-Path "${env:ProgramFiles(x86)}/WinRAR/WinRAR.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$f = "$env:ProgramFiles/WinRAR/WinRAR.exe"; if (-not (Test-Path $f)) { $f = "${env:ProgramFiles(x86)}/WinRAR/WinRAR.exe" }; if (Test-Path $f) { Start-Process $f } else { "NOT_INSTALLED" }',
      extract: ({ archive, dest }) =>
        '$u = "${env:ProgramFiles(x86)}/WinRAR/unrar.exe"; if (-not (Test-Path $u)) { $u = "$env:ProgramFiles/WinRAR/unrar.exe" }; if (-not (Test-Path $u)) { "NOT_INSTALLED" } elseif (-not (Test-Path "' +
        String(archive || "") +
        '")) { "ARCHIVE_NOT_FOUND" } else { New-Item -ItemType Directory -Force -Path "' +
        String(dest || "") +
        '" | Out-Null; & $u x -y "' +
        String(archive || "") +
        '" "' +
        String(dest || "") +
        '" | Select-Object -Last 5 }',
      is_running: () =>
        'if ($p = Get-Process -Name WinRAR -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name WinRAR -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name WinRAR -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name WinRAR -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if WinRAR is installed on this machine", params: [] },
      open: { description: "Open WinRAR", params: [] },
      extract: {
        description: "Extract a RAR archive to a destination folder (unrar x -y)",
        params: [
          { name: "archive", description: "Archive file path", optional: true },
          { name: "dest", description: "Destination folder", optional: true },
        ],
      },
      is_running: { description: "Check if WinRAR is running with a visible window", params: [] },
      focus: { description: "Bring WinRAR window to the foreground", params: [] },
      read: { description: "Read WinRAR window titles", params: [] },
      close: { description: "Request WinRAR window close", params: [] },
    },
    description: "Control WinRAR - open manager, extract archives via unrar CLI",
  },
};
