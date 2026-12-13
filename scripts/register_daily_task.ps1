# Register local Windows Task Scheduler triggers at 18:00, 19:30, and 21:00 WIB (Mon-Fri).
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TaskName = 'BandarmologyDailyUpdate'

$PythonExe = Get-Command python -All -ErrorAction SilentlyContinue |
  Where-Object { $_.Source -and ($_.Source -notlike '*\WindowsApps\*') } |
  Select-Object -First 1 -ExpandProperty Source

if (-not $PythonExe) {
  $PythonExe = Get-ChildItem "$env:LOCALAPPDATA\Python" -Filter 'python.exe' -Recurse -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty FullName
}
if (-not $PythonExe) {
  throw 'Tidak dapat menemukan instalasi python.exe asli (bukan WindowsApps stub).'
}

$triggers = @(
  (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '18:00'),
  (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '19:30'),
  (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '21:00')
)

$action = New-ScheduledTaskAction `
  -Execute $PythonExe `
  -Argument 'scripts/daily_update.py --allow-catchup' `
  -WorkingDirectory $RepoRoot

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $triggers `
  -Settings $settings `
  -Description 'Daily Bandarmology IDX MCP sync & engine rebuild (18:00, fallback 19:30 & 21:00 WIB)' `
  -Force | Out-Null

Write-Host "Registered Windows scheduled task '$TaskName' using $PythonExe at 18:00, 19:30, and 21:00 (Mon-Fri)."
