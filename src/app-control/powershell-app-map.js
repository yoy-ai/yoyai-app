// ── Windows PowerShell app capability map ──────────────────────────────────
// [AME C317] extracted verbatim from harness-generator.js (pure data, zero module deps)
// These use PowerShell to control Windows apps. Activated when process.platform === 'win32'
// Resolve the Acrobat / Acrobat Reader executable once per action call.
// Checked in order: Acrobat DC, Acrobat Reader DC (x86), Acrobat Reader DC (x64),
// then the App Paths registry key written by the installer.
const ACRO_RESOLVE =
  '$p=@("$env:ProgramFiles\\Adobe\\Acrobat DC\\Acrobat\\Acrobat.exe","${env:ProgramFiles(x86)}\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe","$env:ProgramFiles\\Adobe\\Acrobat Reader DC\\Reader\\AcroRd32.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1; ' +
  'if (-not $p) { $k="HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\AcroRd32.exe"; if (Test-Path $k) { $p=(Get-ItemProperty $k)."(default)" } }; ';

const POWERSHELL_APP_MAP = {
  Edge: {
    method: "powershell",
    actions: {
      open: () => "Start-Process msedge",
      navigate: ({ url = "https://google.com" }) => 'Start-Process msedge "' + url + '"',
      new_tab: ({ url = "https://google.com" }) => 'Start-Process msedge "' + url + '"',
    },
    actionMeta: {
      open: { description: "Open Microsoft Edge", params: [] },
      navigate: {
        description: "Open a URL in Edge",
        params: [{ name: "url", description: "Full URL", optional: false }],
      },
      new_tab: {
        description: "Open a new tab with URL",
        params: [{ name: "url", description: "Full URL", optional: false }],
      },
    },
  },
  Chrome: {
    method: "powershell",
    actions: {
      open: () => "Start-Process chrome",
      navigate: ({ url = "https://google.com" }) => 'Start-Process chrome "' + url + '"',
      new_tab: ({ url = "https://google.com" }) => 'Start-Process chrome "' + url + '"',
      incognito: ({ url = "https://google.com" }) => "Start-Process chrome -ArgumentList '--incognito', '" + url + "'",
    },
    actionMeta: {
      open: { description: "Open Google Chrome", params: [] },
      navigate: {
        description: "Open a URL in Chrome",
        params: [{ name: "url", description: "Full URL", optional: false }],
      },
      new_tab: { description: "Open a new tab", params: [{ name: "url", description: "Full URL", optional: false }] },
      incognito: {
        description: "Open URL in incognito mode",
        params: [{ name: "url", description: "Full URL", optional: false }],
      },
    },
  },
  "VS Code": {
    method: "powershell",
    actions: {
      open: ({ path: folder = "." }) => 'code "' + folder + '"',
      open_file: ({ file = "" }) => 'code "' + file + '"',
      install_extension: ({ id = "" }) => "code --install-extension " + id,
      list_extensions: () => "code --list-extensions",
    },
    actionMeta: {
      open: {
        description: "Open VS Code with a folder",
        params: [{ name: "path", description: "Folder path", optional: true }],
      },
      open_file: {
        description: "Open a file in VS Code",
        params: [{ name: "file", description: "File path", optional: false }],
      },
      install_extension: {
        description: "Install a VS Code extension",
        params: [{ name: "id", description: "Extension ID e.g. ms-python.python", optional: false }],
      },
      list_extensions: { description: "List installed extensions", params: [] },
    },
  },
  Spotify: {
    method: "powershell",
    actions: {
      open: () => "Start-Process spotify",
      play_pause: () => "(New-Object -ComObject WScript.Shell).SendKeys(' ')",
      next: () => "(New-Object -ComObject WScript.Shell).SendKeys('^{Right}')",
      previous: () => "(New-Object -ComObject WScript.Shell).SendKeys('^{Left}')",
      volume_up: () => "(New-Object -ComObject WScript.Shell).SendKeys('^{Up}')",
      volume_down: () => "(New-Object -ComObject WScript.Shell).SendKeys('^{Down}')",
    },
    actionMeta: {
      open: { description: "Open Spotify", params: [] },
      play_pause: { description: "Toggle play/pause", params: [] },
      next: { description: "Skip to next track", params: [] },
      previous: { description: "Go to previous track", params: [] },
      volume_up: { description: "Increase volume", params: [] },
      volume_down: { description: "Decrease volume", params: [] },
    },
  },
  Notepad: {
    method: "powershell",
    actions: {
      open: ({ file = "" }) => (file ? 'Start-Process notepad "' + file + '"' : "Start-Process notepad"),
      new_file: () => "Start-Process notepad",
    },
    actionMeta: {
      open: {
        description: "Open Notepad (optionally with a file)",
        params: [{ name: "file", description: "File to open", optional: true }],
      },
      new_file: { description: "Open Notepad with a new file", params: [] },
    },
  },
  "File Explorer": {
    method: "powershell",
    actions: {
      open: ({ path: folder = "" }) => (folder ? 'explorer "' + folder + '"' : "explorer"),
      open_home: () => "explorer",
      open_downloads: () => 'explorer "$env:USERPROFILEDownloads"',
      open_documents: () => 'explorer "$env:USERPROFILEDocuments"',
    },
    actionMeta: {
      open: {
        description: "Open File Explorer at a path",
        params: [{ name: "path", description: "Folder path", optional: true }],
      },
      open_home: { description: "Open File Explorer at home", params: [] },
      open_downloads: { description: "Open Downloads folder", params: [] },
      open_documents: { description: "Open Documents folder", params: [] },
    },
  },
  Outlook: {
    method: "powershell",
    actions: {
      open: () => "Start-Process outlook",
      new_email: () => "(New-Object -ComObject Outlook.Application).CreateItem(0).Display()",
    },
    actionMeta: {
      open: { description: "Open Microsoft Outlook", params: [] },
      new_email: { description: "Create a new email (requires Outlook COM add-in)", params: [] },
    },
  },
  // Word / Excel / PowerPoint are owned SOLELY by ./powershell-app-map/office.js.
  // The three blocks that used to sit here were spread-over by the office module
  // below (same keys, later spread wins), so they were unreachable dead copies.
  // Re-adding them here would silently shadow office.js's richer action sets.
  Zoom: {
    method: "powershell",
    actions: {
      open: () => "Start-Process zoom",
      join: ({ id = "", pwd = "" }) =>
        'Start-Process "zoommtg://zoom.us/join?action=join&confno=' + id + "&pwd=" + pwd + '"',
      mute: () => "(New-Object -ComObject WScript.Shell).SendKeys('!a')",
    },
    actionMeta: {
      open: { description: "Open Zoom", params: [] },
      join: {
        description: "Join a Zoom meeting",
        params: [
          { name: "id", description: "Meeting ID", optional: false },
          { name: "pwd", description: "Meeting password", optional: true },
        ],
      },
      mute: { description: "Toggle mute (Alt+A)", params: [] },
    },
  },
  Teams: {
    method: "powershell",
    actions: {
      open: () => "Start-Process teams",
      call: ({ person = "" }) => 'Start-Process "msteams:' + person + '"',
    },
    actionMeta: {
      open: { description: "Open Microsoft Teams", params: [] },
      call: {
        description: "Call someone on Teams",
        params: [{ name: "person", description: "Email or name", optional: false }],
      },
    },
  },
  Terminal: {
    method: "powershell",
    actions: {
      open: () => "Start-Process wt",
      open_folder: ({ path: folder = "." }) => 'Start-Process wt -d "' + folder + '"',
    },
    actionMeta: {
      open: { description: "Open Windows Terminal", params: [] },
      open_folder: {
        description: "Open Terminal at a specific folder",
        params: [{ name: "path", description: "Folder path", optional: false }],
      },
    },
  },
  ...require("./powershell-app-map/office"),
  LibreOffice: {
    method: "powershell",
    actions: {
      open: () => "Start-Process soffice",
      open_file: ({ file = "" }) => 'Start-Process soffice "' + file + '"',
      convert_pdf: ({ file = "", outdir = "" }) =>
        '$so = "C:\\Program Files\\LibreOffice\\program\\soffice.exe"; if (-not (Test-Path $so)) { Write-Output "LIBREOFFICE_NOT_INSTALLED"; exit 0 }; if (-not ("' +
        file +
        '")) { Write-Output "MISSING_FILE"; exit 0 }; $od = if ("' +
        outdir +
        '") { "' +
        outdir +
        '" } else { Split-Path "' +
        file +
        '" }; & $so --headless --convert-to pdf --outdir $od "' +
        file +
        '" | Out-Null; Start-Sleep -Seconds 1; $pdf = Join-Path $od ([IO.Path]::GetFileNameWithoutExtension("' +
        file +
        '") + ".pdf"); if (Test-Path $pdf) { Write-Output ("OK " + $pdf) } else { Write-Output "CONVERT_FAILED" }',
      check_installed: () =>
        '$so = "C:\\Program Files\\LibreOffice\\program\\soffice.exe"; if (Test-Path $so) { Write-Output ("INSTALLED " + $so) } else { Write-Output "LIBREOFFICE_NOT_INSTALLED" }',
      // Deep control through the UNO bridge. `cmd` is any driver command,
      // `args` is a JSON object of that command's parameters.
      // e.g. { cmd: "cells_set", args: "{\"file\":\"C:/a.xlsx\",\"start\":\"A1\",\"values\":[[1,2]]}" }
      lo: (p = {}) => {
        const pathMod = require("path");
        const loPy =
          process.env.LIBREOFFICE_PYTHON ||
          (process.platform === "win32"
            ? "C:\\Program Files\\LibreOffice\\program\\python.exe"
            : "/Applications/LibreOffice.app/Contents/Resources/python");
        const loDrv = pathMod.join(__dirname, "libreoffice-uno-driver.py");
        const loCmd = String(p.cmd || "status");
        const loRaw = String(p.args || "{}").replace(/'/g, "''");
        return (
          "$a = '" +
          loRaw +
          "' | ConvertFrom-Json; " +
          "$h = @{}; " +
          "if ($a) { $a.PSObject.Properties | ForEach-Object { $h[$_.Name] = $_.Value } }; " +
          '$h["cmd"] = "' +
          loCmd +
          '"; ' +
          '$tmp = Join-Path $env:TEMP ("lo-" + [guid]::NewGuid().ToString() + ".json"); ' +
          "Set-Content -LiteralPath $tmp -Value ($h | ConvertTo-Json -Depth 8 -Compress) -Encoding UTF8; " +
          '& "' +
          loPy +
          '" "' +
          loDrv +
          '" $tmp; ' +
          "Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue"
        );
      },
    },
    actionMeta: {
      open: { description: "Launch LibreOffice Start Center", params: [] },
      open_file: {
        description: "Open a document in LibreOffice",
        params: [{ name: "file", description: "Document path", optional: false }],
      },
      convert_pdf: {
        description: "Headless convert any document to PDF via soffice (doc/xls/ppt/odt...)",
        params: [
          { name: "file", description: "Source file path", optional: false },
          { name: "outdir", description: "Output directory (default: source dir)", optional: true },
        ],
      },
      check_installed: { description: "Report LibreOffice install state", params: [] },
      lo: {
        description:
          "Deep LibreOffice control via UNO. cmd = status|open|create|cells_set|cells_get|sheet_list|sheet_add|sheet_delete|sheet_rename|rows|cols|format|sort|text_set|text_get|find_replace|slide_add|save_as|convert|export_pdf|close. Pass args as a JSON string of that command's parameters.",
        params: [
          { name: "cmd", description: "Driver command name", optional: false },
          { name: "args", description: "JSON object string with command parameters", optional: true },
        ],
      },
    },
    description:
      "LibreOffice - full UNO control: Calc cells/formulas/formatting/sheets/sort, Writer text/find-replace, Impress slides, save-as (xlsx/docx/pptx/ods/odt/odp/csv) and PDF export",
  },
  ...require("./powershell-app-map/messaging-whatsapp"),
  ...require("./powershell-app-map/social"),
  ...require("./powershell-app-map/browsers-media"),
  ...require("./powershell-app-map/design-ai"),
  Dropbox: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if (Test-Path "$env:LOCALAPPDATA/Dropbox/Client/Dropbox.exe") { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$e = "$env:LOCALAPPDATA/Dropbox/Client/Dropbox.exe"; if (Test-Path $e) { Start-Process $e } else { Start-Process "dropbox://" }',
      open_folder: () =>
        '$d = "$env:USERPROFILE/Dropbox"; if (Test-Path $d) { Start-Process explorer.exe $d; "OPENED" } else { "FOLDER_NOT_FOUND" }',
      is_running: () =>
        'if ($p = Get-Process -Name Dropbox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name Dropbox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name Dropbox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name Dropbox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if Dropbox is installed on this machine", params: [] },
      open: { description: "Open Dropbox", params: [] },
      open_folder: { description: "Open the local Dropbox folder in File Explorer", params: [] },
      is_running: { description: "Check if Dropbox is running with a visible window", params: [] },
      focus: { description: "Bring Dropbox window to the foreground", params: [] },
      read: { description: "Read Dropbox window titles", params: [] },
      close: { description: "Request Dropbox window close", params: [] },
    },
    description: "Control Dropbox - open app/folder, focus, close, status",
  },
  Notion: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if (Test-Path "$env:LOCALAPPDATA/Programs/Notion/Notion.exe") { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$e = "$env:LOCALAPPDATA/Programs/Notion/Notion.exe"; if (Test-Path $e) { Start-Process $e } else { Start-Process "notion://" }',
      is_running: () =>
        'if ($p = Get-Process -Name Notion -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name Notion -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name Notion -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name Notion -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if Notion is installed on this machine", params: [] },
      open: { description: "Open Notion", params: [] },
      is_running: { description: "Check if Notion is running with a visible window", params: [] },
      focus: { description: "Bring Notion window to the foreground", params: [] },
      read: { description: "Read Notion window titles", params: [] },
      close: { description: "Request Notion window close", params: [] },
    },
    description: "Control Notion desktop - open, focus, close, status",
  },
  LINE: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Test-Path "$env:ProgramFiles/LINE/LINE.exe") -or (Test-Path "${env:ProgramFiles(x86)}/LINE/LINE.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$p = "$env:ProgramFiles/LINE/LINE.exe"; if (-not (Test-Path $p)) { $p = "${env:ProgramFiles(x86)}/LINE/LINE.exe" }; if (Test-Path $p) { Start-Process $p } else { Start-Process "line://" }',
      is_running: () =>
        'if ($p = Get-Process -Name LINE -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name LINE -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name LINE -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name LINE -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if LINE is installed on this machine", params: [] },
      open: { description: "Open LINE", params: [] },
      is_running: { description: "Check if LINE is running with a visible window", params: [] },
      focus: { description: "Bring LINE window to the foreground", params: [] },
      read: { description: "Read LINE window titles", params: [] },
      close: { description: "Request LINE window close", params: [] },
    },
    description: "Control LINE desktop - open, focus, close, status",
  },
  TeamViewer: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Test-Path "$env:ProgramFiles/TeamViewer/TeamViewer.exe") -or (Test-Path "${env:ProgramFiles(x86)}/TeamViewer/TeamViewer.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$p = "$env:ProgramFiles/TeamViewer/TeamViewer.exe"; if (-not (Test-Path $p)) { $p = "${env:ProgramFiles(x86)}/TeamViewer/TeamViewer.exe" }; if (Test-Path $p) { Start-Process $p } else { Start-Process "teamviewer://" }',
      connect: ({ id }) =>
        '$tv = "$env:ProgramFiles/TeamViewer/TeamViewer.exe"; if (-not (Test-Path $tv)) { $tv = "${env:ProgramFiles(x86)}/TeamViewer/TeamViewer.exe" }; if (Test-Path $tv) { Start-Process $tv -ArgumentList ("-i", "' +
        String(id || "") +
        '"); "CONNECT_DIALOG_OPENED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name TeamViewer -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name TeamViewer -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name TeamViewer -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name TeamViewer -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if TeamViewer is installed on this machine", params: [] },
      open: { description: "Open TeamViewer", params: [] },
      connect: {
        description: "Open TeamViewer control dialog for a partner ID",
        params: [{ name: "id", description: "Partner ID digits", optional: true }],
      },
      is_running: { description: "Check if TeamViewer is running with a visible window", params: [] },
      focus: { description: "Bring TeamViewer window to the foreground", params: [] },
      read: { description: "Read TeamViewer window titles", params: [] },
      close: { description: "Request TeamViewer window close", params: [] },
    },
    description: "Control TeamViewer - open, connect to partner ID, focus, close, status",
  },
  AnyDesk: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Test-Path "$env:ProgramFiles/AnyDesk/AnyDesk.exe") -or (Test-Path "${env:ProgramFiles(x86)}/AnyDesk/AnyDesk.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      open: () =>
        '$p = "$env:ProgramFiles/AnyDesk/AnyDesk.exe"; if (-not (Test-Path $p)) { $p = "${env:ProgramFiles(x86)}/AnyDesk/AnyDesk.exe" }; if (Test-Path $p) { Start-Process $p } else { "NOT_INSTALLED" }',
      connect: ({ id }) =>
        '$ad = "$env:ProgramFiles/AnyDesk/AnyDesk.exe"; if (-not (Test-Path $ad)) { $ad = "${env:ProgramFiles(x86)}/AnyDesk/AnyDesk.exe" }; if (Test-Path $ad) { Start-Process $ad -ArgumentList "' +
        String(id || "") +
        '"; "CONNECT_STARTED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name AnyDesk -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      focus: () =>
        '$p = Get-Process -Name AnyDesk -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name AnyDesk -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name AnyDesk -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if AnyDesk is installed on this machine", params: [] },
      open: { description: "Open AnyDesk", params: [] },
      connect: {
        description: "Start AnyDesk connection to a desk ID",
        params: [{ name: "id", description: "AnyDesk ID digits", optional: true }],
      },
      is_running: { description: "Check if AnyDesk is running with a visible window", params: [] },
      focus: { description: "Bring AnyDesk window to the foreground", params: [] },
      read: { description: "Read AnyDesk window titles", params: [] },
      close: { description: "Request AnyDesk window close", params: [] },
    },
    description: "Control AnyDesk - open, connect to desk ID, focus, close, status",
  },

  "Acrobat Reader": {
    method: "powershell",
    actions: {
      check_installed: () => ACRO_RESOLVE + 'if ($p) { "FOUND " + $p } else { "NOT_FOUND" }',
      is_running: () => "((Get-Process AcroRd32,Acrobat -ErrorAction SilentlyContinue) | Measure-Object).Count",
      open: () => ACRO_RESOLVE + 'if ($p) { Start-Process -FilePath $p; "OPENED" } else { "NOT_FOUND" }',
      open_pdf: ({ file = "", page = "" }) =>
        ACRO_RESOLVE +
        'if ($p -and "' +
        file +
        '") { Start-Process -FilePath $p -ArgumentList @("' +
        file +
        '"' +
        (page ? ', "/A", "page=' + page + '"' : "") +
        '); "OPENED" } elseif (-not $p) { "NOT_FOUND" } else { "NO_FILE" }',
      print_pdf: ({ file = "", printer = "" }) =>
        ACRO_RESOLVE +
        'if ($p -and "' +
        file +
        '") { Start-Process -FilePath $p -ArgumentList @("/t","' +
        file +
        '"' +
        (printer ? ',"' + printer + '"' : "") +
        ') -WindowStyle Hidden; "PRINT_SENT" } elseif (-not $p) { "NOT_FOUND" } else { "NO_FILE" }',
      focus: () =>
        '$w=New-Object -ComObject WScript.Shell; $r=$w.AppActivate("Acrobat"); if ($r) { "FOCUSED" } else { "NO_WINDOW" }',
      read: () =>
        '$t=(Get-Process AcroRd32,Acrobat -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object -First 1 -ExpandProperty MainWindowTitle); if ($t) { $t } else { "NO_WINDOW" }',
      close: () =>
        '$r=Get-Process AcroRd32,Acrobat -ErrorAction SilentlyContinue; if ($r) { $r | ForEach-Object { $_.CloseMainWindow() | Out-Null }; "CLOSED" } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: {
        description: "Check if Adobe Acrobat Reader or Acrobat DC is installed (returns the exe path)",
        params: [],
      },
      is_running: { description: "Count running Acrobat / Acrobat Reader processes", params: [] },
      open: { description: "Open Acrobat Reader (blank start screen)", params: [] },
      open_pdf: {
        description: "Open a PDF, optionally jumping to a page",
        params: [
          { name: "file", description: "Absolute path to the PDF file", optional: false },
          { name: "page", description: "Page number to open at (1 = first page)", optional: true },
        ],
      },
      print_pdf: {
        description: "Print a PDF silently to the default or named printer",
        params: [
          { name: "file", description: "Absolute path to the PDF file", optional: false },
          { name: "printer", description: "Printer name (omit for the default printer)", optional: true },
        ],
      },
      focus: { description: "Bring Acrobat Reader to the foreground", params: [] },
      read: { description: "Read the Acrobat Reader window title (shows the open document)", params: [] },
      close: { description: "Gracefully close Acrobat Reader windows", params: [] },
    },
    description: "Control Adobe Acrobat Reader — open / print PDFs, jump to a page, focus, close",
  },
};

module.exports = { POWERSHELL_APP_MAP };
