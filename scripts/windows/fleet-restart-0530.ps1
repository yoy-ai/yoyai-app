# fleet-restart-0530.ps1 - daily clean restart window (Alex 2026-10-31, Boss-approved)
# KILL-ONLY by design: the 'YOY Agent Watchdog' scheduled task (5-min ticks) is
# the SOLE restarter (lock-clear + port-wait + BAT relaunch, rate-capped).
# This script just retires both agent trees at 05:30 so the watchdog brings
# them back on freshly-synced code within ~5 min. Guard rails from the
# 2026-10-27 incident: foreground only, exits in <2 min, never schedules kills,
# never relaunches anything itself.
# ASCII only (PS 5.1 no-BOM parse rule).
$ErrorActionPreference = "SilentlyContinue"
$stampDir = "C:\Users\mr173\YOY\watchdog-state"
$log = Join-Path $stampDir "fleet-restart.log"
function Log($m) { "$(Get-Date -Format o) $m" | Add-Content $log }

# GUARD 1: uptime grace - a machine that just rebooted (05:20-class Windows Update)
# already has fresh instances; do not churn them again.
$os = Get-CimInstance Win32_OperatingSystem
if (((Get-Date) - $os.LastBootUpTime).TotalMinutes -lt 40) { Log("SKIP uptime<40min (boot $($os.LastBootUpText))"); exit 0 }

# GUARD 2: the restarter must exist and be enabled, or killed agents stay dead.
$wd = Get-ScheduledTask -TaskName "YOY Agent Watchdog"
if (-not $wd -or $wd.State -eq "Disabled") { Log("SKIP watchdog task missing/disabled - no restarter"); exit 0 }

# GUARD 3: storm guard (same rule as watchdog)
$e = @(Get-Process electron)
if ($e.Count -gt 50) { Log("SKIP storm guard: $($e.Count) electron procs"); exit 0 }

# discover electron ROOT processes (parent is NOT electron).
# NOTE 2026-10-31: ExecutablePath/CommandLine come back EMPTY for task-launched
# mains (WMI access quirk, same class as the 2026-10-28 watchdog fix), so
# path filtering finds nothing. On this box every raw electron.exe belongs to
# the two agent families (Felix Ho's packaged install runs "YOY AI AGENT.exe",
# VS Code/Discord use branded exe names), so root-by-parent is the reliable rule.
$all = Get-CimInstance Win32_Process -Filter "Name='electron.exe'"
$epids = $all | ForEach-Object { $_.ProcessId }
$roots = $all | Where-Object { $epids -notcontains $_.ParentProcessId }
if (-not $roots -or @($roots).Count -eq 0) { Log("SKIP no electron roots found"); exit 0 }

Log("RESTART-WINDOW killing $(@($roots).Count) agent root(s): $(@($roots | ForEach-Object { $_.ProcessId }) -join ',')")

# GUARD 4: deploy-sync visibility (2026-11-04). Two nights in a row the 05:30
# relaunch ran STALE code because 'git pull' silently failed in the launcher
# (local commits + dirty files) and only echoed a warning into a minimised
# console. Record the tree state here so fleet-restart.log always answers
# "did tonight's boot actually get new code?".
try {
  $repo = "C:\Users\mr173\YOY\window"
  $dirty = @(git -C $repo status --porcelain --untracked-files=no 2>$null)
  $counts = ((git -C $repo rev-list --left-right --count origin/main...HEAD 2>$null) -join " ") -replace '\s+', ' '
  Log("SYNC-STATE dirty=$($dirty.Count) behind_ahead='$($counts.Trim())'")
  # 2026-11-04 FIX: "behind > 0" is the NORMAL 05:30 state (that is what the pull
  # is for) - the old test alerted on any non-zero pair, so it cried wolf every
  # night. Only a non-fast-forward tree (ahead > 0) or dirty tracked files make
  # the relaunch run stale code.
  $ahead = 0
  $parts = @($counts.Trim() -split '\s+')
  if ($parts.Count -ge 2) { $ahead = [int]$parts[1] }
  if ($dirty.Count -gt 0 -or $ahead -gt 0) {
    Log("ALERT tree is NOT fast-forwardable (ahead=$ahead dirty=$($dirty.Count)) - the relaunch will run STALE code until this is fixed")
  } elseif ($parts.Count -ge 2 -and [int]$parts[0] -gt 0) {
    Log("SYNC-PENDING behind=$($parts[0]) - normal, the launcher pull will fast-forward")
  }
} catch { Log("WARN sync-state probe failed: $($_.Exception.Message)") }

foreach ($r in $roots) { taskkill /PID $r.ProcessId /T /F | Out-Null }

# verify all electron gone (<=90s), force leftovers once, then leave.
$deadline = (Get-Date).AddSeconds(90)
do {
  Start-Sleep -Seconds 10
  $left = @(Get-Process electron -ErrorAction SilentlyContinue)
} while ($left.Count -gt 0 -and (Get-Date) -lt $deadline)
if ($left.Count -gt 0) {
  foreach ($l in $left) { taskkill /PID $l.Id /T /F | Out-Null }
  Log("WARN $($left.Count) leftover(s) force-killed after 90s")
}
Log("DONE trees retired - watchdog relaunches on its next tick")
exit 0
