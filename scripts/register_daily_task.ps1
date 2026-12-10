# Register local Windows Task Scheduler fallback triggers at 18:00, 19:30, and 21:00 WIB (Mon-Fri).
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TaskName = 'BandarmologyDailyUpdate'

$triggers = @(
  (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '18:00'),
  (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '19:30'),
  (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At '21:00')
)

$action = New-ScheduledTaskAction `
  -Execute 'python' `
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

Write-Host "Registered Windows scheduled task '$TaskName' at 18:00, 19:30, and 21:00 (Mon-Fri)."
