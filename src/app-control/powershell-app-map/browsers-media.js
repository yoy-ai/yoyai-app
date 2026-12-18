// [AME monster-clearance fire 0709] extracted verbatim from powershell-app-map.js
// browsers & media: Firefox / Brave / VLC / Netflix - byte-verbatim move, no logic edits
module.exports = {
  Firefox: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-Command firefox -ErrorAction SilentlyContinue) -or (Test-Path "C:/Program Files/Mozilla Firefox/firefox.exe") -or (Test-Path "C:/Program Files (x86)/Mozilla Firefox/firefox.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name firefox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => "Start-Process firefox",
      navigate: ({ url = "https://google.com" }) => 'Start-Process firefox "' + url + '"',
      new_tab: ({ url = "https://google.com" }) => 'Start-Process firefox "' + url + '"',
      private: ({ url = "" }) => 'Start-Process firefox -ArgumentList @("-private-window", "' + url + '")',
      search: ({ query = "" }) => 'Start-Process firefox -ArgumentList @("-search", "' + query + '")',
      focus: () =>
        '$p = Get-Process -Name firefox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name firefox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name firefox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if Firefox is installed", params: [] },
      is_running: { description: "Check if Firefox is running with a visible window", params: [] },
      open: { description: "Open Firefox", params: [] },
      navigate: {
        description: "Open a URL (new tab or window)",
        params: [{ name: "url", description: "Full URL", optional: true }],
      },
      new_tab: {
        description: "Open a URL in a new tab",
        params: [{ name: "url", description: "Full URL", optional: true }],
      },
      private: {
        description: "Open a URL in a private window",
        params: [{ name: "url", description: "Full URL (blank for blank private window)", optional: true }],
      },
      search: {
        description: "Search with Firefox default search engine",
        params: [{ name: "query", description: "Search terms", optional: true }],
      },
      focus: { description: "Bring Firefox to the foreground", params: [] },
      read: { description: "Read Firefox window title(s)", params: [] },
      close: { description: "Gracefully close the Firefox window", params: [] },
    },
    description: "Control Firefox - navigate, new tab, private window, search, focus, close",
  },
  Brave: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-Command brave -ErrorAction SilentlyContinue) -or (Test-Path "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe") -or (Test-Path "$env:LOCALAPPDATA/BraveSoftware/Brave-Browser/Application/brave.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name brave -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => "Start-Process brave",
      navigate: ({ url = "https://google.com" }) => 'Start-Process brave "' + url + '"',
      new_tab: ({ url = "https://google.com" }) => 'Start-Process brave "' + url + '"',
      private: ({ url = "" }) => 'Start-Process brave -ArgumentList @("--incognito", "' + url + '")',
      search: ({ query = "" }) =>
        'Start-Process brave "https://www.google.com/search?q=' + String(query || "").replace(/ /g, "+") + '"',
      focus: () =>
        '$p = Get-Process -Name brave -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name brave -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name brave -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if Brave Browser is installed", params: [] },
      is_running: { description: "Check if Brave is running with a visible window", params: [] },
      open: { description: "Open Brave", params: [] },
      navigate: {
        description: "Open a URL (new tab)",
        params: [{ name: "url", description: "Full URL", optional: true }],
      },
      new_tab: {
        description: "Open a URL in a new tab",
        params: [{ name: "url", description: "Full URL", optional: true }],
      },
      private: {
        description: "Open a URL in an incognito window",
        params: [{ name: "url", description: "Full URL (blank for blank incognito window)", optional: true }],
      },
      search: {
        description: "Search Google in Brave",
        params: [{ name: "query", description: "Search terms", optional: true }],
      },
      focus: { description: "Bring Brave to the foreground", params: [] },
      read: { description: "Read Brave window title(s)", params: [] },
      close: { description: "Gracefully close the Brave window", params: [] },
    },
    description: "Control Brave Browser - navigate, new tab, incognito, search, focus, close",
  },
  VLC: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if ((Get-Command vlc -ErrorAction SilentlyContinue) -or (Test-Path "C:/Program Files/VideoLAN/VLC/vlc.exe")) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process -Name vlc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => "Start-Process vlc",
      play_file: ({ file = "" }) => 'Start-Process vlc "' + file + '"',
      play_url: ({ url = "" }) => 'Start-Process vlc "' + url + '"',
      enqueue: ({ file = "" }) => 'Start-Process vlc -ArgumentList @("--enqueue", "' + file + '")',
      fullscreen_play: ({ file = "" }) => 'Start-Process vlc -ArgumentList @("--fullscreen", "' + file + '")',
      focus: () =>
        '$p = Get-Process -Name vlc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process -Name vlc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process -Name vlc -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      close_force: () => 'Stop-Process -Name vlc -Force -ErrorAction SilentlyContinue; "FORCE_CLOSED"',
    },
    actionMeta: {
      check_installed: { description: "Check if VLC Media Player is installed", params: [] },
      is_running: { description: "Check if VLC is running with a visible window", params: [] },
      open: { description: "Open VLC", params: [] },
      play_file: {
        description: "Play a local media file in VLC",
        params: [{ name: "file", description: "Path to media file", optional: true }],
      },
      play_url: {
        description: "Play a stream URL in VLC",
        params: [{ name: "url", description: "Stream URL (http/rtsp/etc)", optional: true }],
      },
      enqueue: {
        description: "Add a media file to the VLC playlist without interrupting playback",
        params: [{ name: "file", description: "Path to media file", optional: true }],
      },
      fullscreen_play: {
        description: "Play a media file fullscreen",
        params: [{ name: "file", description: "Path to media file", optional: true }],
      },
      focus: { description: "Bring VLC to the foreground", params: [] },
      read: { description: "Read VLC window title (shows current media)", params: [] },
      close: { description: "Gracefully close VLC", params: [] },
      close_force: { description: "Force kill all VLC processes", params: [] },
    },
    description: "Control VLC Media Player via CLI - play file/stream, enqueue, fullscreen, close",
  },
  Netflix: {
    method: "powershell",
    actions: {
      check_installed: () =>
        'if (Get-AppxPackage -Name "*Netflix*" -ErrorAction SilentlyContinue) { "INSTALLED" } else { "NOT_INSTALLED" }',
      is_running: () =>
        'if ($p = Get-Process | Where-Object { $_.Name -like "*Netflix*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1) { "RUNNING:" + $p.ProcessName + ":PID" + $p.Id + ":" + $p.MainWindowTitle } else { "NOT_RUNNING" }',
      open: () => 'Start-Process "netflix:"',
      focus: () =>
        '$p = Get-Process | Where-Object { $_.Name -like "*Netflix*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { $ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate($p.Id); "FOCUSED:" + $p.ProcessName } else { "NOT_RUNNING" }',
      read: () =>
        'Get-Process | Where-Object { $_.Name -like "*Netflix*" -and $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + " | " + $_.MainWindowTitle }',
      close: () =>
        '$p = Get-Process | Where-Object { $_.Name -like "*Netflix*" -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { [void]$p.CloseMainWindow(); "CLOSE_REQUESTED:" + $p.ProcessName } else { "NOT_RUNNING" }',
    },
    actionMeta: {
      check_installed: { description: "Check if the Netflix app (Microsoft Store) is installed", params: [] },
      is_running: { description: "Check if Netflix app is running", params: [] },
      open: { description: "Open the Netflix app", params: [] },
      focus: { description: "Bring Netflix to the foreground", params: [] },
      read: { description: "Read Netflix window title(s)", params: [] },
      close: { description: "Gracefully close the Netflix app", params: [] },
    },
    description: "Control the Netflix Windows app - open, focus, close, status",
  },
};
