<#
.SYNOPSIS
  Runs Finance Tracker in the background whenever the PC is on, using Windows Task Scheduler.

.DESCRIPTION
  install    Register a "Finance Tracker" task that starts the built app at boot (before anyone
             logs in), restarts it if it crashes, and start it now.
  restart    Restart the app, e.g. after `npm run build`.
  stop       Stop the app until the next restart or boot.
  status     Show whether the task and the app are running.
  uninstall  Stop the app and remove the task.

  The task runs as you (no password is stored: Windows "S4U" logon) with normal, non-admin
  rights. Output goes to data\logs\server.log. Installing, restarting, stopping and uninstalling
  need administrator rights; the script asks Windows for them (a UAC prompt).

.EXAMPLE
  npm run service:install
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\service\service.ps1 status
#>
param(
  [Parameter(Position = 0)]
  [ValidateSet('install', 'restart', 'stop', 'status', 'uninstall')]
  [string]$Command = 'status',
  # Show what install would do without changing anything.
  [switch]$DryRun,
  # Internal: the account to run as, passed through when the script relaunches itself as admin.
  [string]$RunAs = "$env:USERDOMAIN\$env:USERNAME",
  # Internal: where the elevated copy writes its output for the original window to show.
  [string]$OutFile = ''
)

$ErrorActionPreference = 'Stop'
$TaskName = 'Finance Tracker'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Runner = Join-Path $PSScriptRoot 'run-server.cmd'
$LogFile = Join-Path $Root 'data\logs\server.log'
$ServerEntry = Join-Path $Root 'apps\server\dist\index.js'

function Say([string]$Text = '', [string]$Color = '') {
  if ($Color) { Write-Host $Text -ForegroundColor $Color } else { Write-Host $Text }
  if ($OutFile) { Add-Content -Path $OutFile -Value $Text -Encoding UTF8 }
}

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Relaunch this script as administrator, wait for it, and show its output here.
function Invoke-Elevated {
  $tmp = [IO.Path]::GetTempFileName()
  $argList = @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", $Command,
    '-RunAs', "`"$RunAs`"", '-OutFile', "`"$tmp`""
  )
  if ($DryRun) { $argList += '-DryRun' }
  Write-Host 'Asking Windows for administrator rights (approve the prompt)...'
  try {
    $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $argList -Wait -PassThru -WindowStyle Hidden
  } catch {
    Write-Host 'Cancelled: administrator rights are needed for this.' -ForegroundColor Yellow
    exit 1
  }
  if (Test-Path $tmp) {
    Get-Content $tmp -Encoding UTF8 | ForEach-Object { Write-Host $_ }
    Remove-Item $tmp -Force
  }
  exit $p.ExitCode
}

# Settings from .env that matter here (defaults match apps/server/src/config.ts).
function Read-DotEnv {
  $values = @{ PORT = '3000'; HOST = '127.0.0.1'; SESSION_SECRET = '' }
  $path = Join-Path $Root '.env'
  if (Test-Path $path) {
    foreach ($line in Get-Content $path) {
      if ($line -match '^\s*([A-Z_]+)\s*=\s*(.*?)\s*$') { $values[$Matches[1]] = $Matches[2] }
    }
  }
  return $values
}

# The node process started by run-server.cmd. Only it uses this backslash path; `npm start`, the
# demo and the e2e tests start the server differently, so they're never matched.
function Get-ServerProcesses {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -like '*--enable-source-maps apps\server\dist\index.js*' }
}

function Stop-Server {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task -and $task.State -eq 'Running') { Stop-ScheduledTask -TaskName $TaskName }
  # Stopping the task ends run-server.cmd; make sure node itself has gone too.
  foreach ($p in Get-ServerProcesses) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

function Test-Health([string]$url, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  do {
    try {
      $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3
      if ($r.StatusCode -eq 200) { return $true }
    } catch { }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  return $false
}

function Show-LogTail {
  if (Test-Path $LogFile) {
    Say "Last lines of $LogFile`:"
    Get-Content $LogFile -Tail 15 | ForEach-Object { Say "  $_" }
  }
}

function Start-AndCheck($envValues) {
  Start-ScheduledTask -TaskName $TaskName
  $url = "http://127.0.0.1:$($envValues.PORT)/api/health"
  if (Test-Health $url 45) {
    Say "Running: http://localhost:$($envValues.PORT)" 'Green'
    return $true
  }
  Say "The task started but the app didn't answer at $url." 'Yellow'
  Show-LogTail
  return $false
}

$needsAdmin = $Command -in @('install', 'restart', 'stop', 'uninstall') -and -not $DryRun
if ($needsAdmin -and -not (Test-Admin)) { Invoke-Elevated }

$envValues = Read-DotEnv
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue

try {
  switch ($Command) {
    'status' {
      if (-not $task) {
        Say "Not installed. Install with: npm run service:install"
      } else {
        $info = Get-ScheduledTaskInfo -TaskName $TaskName
        Say "Task '$TaskName': $($task.State) (runs as $($task.Principal.UserId), at boot)"
        Say "Last started: $($info.LastRunTime)"
      }
      $procs = @(Get-ServerProcesses)
      $url = "http://127.0.0.1:$($envValues.PORT)/api/health"
      if (Test-Health $url 2) {
        Say "App: answering at http://localhost:$($envValues.PORT) ($($procs.Count) node process(es))" 'Green'
      } else {
        Say 'App: not answering' 'Yellow'
      }
      Say "Log: $LogFile"
    }

    'install' {
      # --- Checks before changing anything ---
      $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
      if (-not $node) { throw 'node.exe was not found on PATH. Install Node.js 22+ first.' }
      if (-not (Test-Path $ServerEntry) -or -not (Test-Path (Join-Path $Root 'apps\web\dist\index.html'))) {
        throw 'The app is not built yet. Run "npm run build" first, then install again.'
      }
      if (-not (Test-Path (Join-Path $Root '.env'))) {
        throw 'No .env file. Copy .env.example to .env and fill it in first (see README).'
      }
      if ($envValues.SESSION_SECRET.Length -lt 32 -or $envValues.SESSION_SECRET -match 'x{8,}|change-me') {
        throw 'SESSION_SECRET in .env must be a random string of at least 32 characters (the app refuses to start in production without it).'
      }
      if ($envValues.HOST -ne '127.0.0.1' -and $envValues.HOST -ne 'localhost') {
        Say "Note: HOST in .env is $($envValues.HOST), so the app is reachable from your network, not just through Tailscale." 'Yellow'
      }
      $usersDb = Join-Path $Root 'data\finance-users.db'
      if (-not (Test-Path $usersDb) -and -not (Test-Path (Join-Path $Root 'data\finance.db'))) {
        Say 'Note: no one is set up yet. Run "npm run set-pin" before signing in.' 'Yellow'
      }
      # Something other than our own app already on the port (e.g. `npm start` in a terminal)?
      $listener = Get-NetTCPConnection -LocalPort ([int]$envValues.PORT) -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
      $ours = @(Get-ServerProcesses | ForEach-Object { $_.ProcessId })
      $portBusy = $listener -and ($ours -notcontains $listener.OwningProcess)

      $action = New-ScheduledTaskAction -Execute 'cmd.exe' `
        -Argument "/d /c `"`"$Runner`" `"$node`"`"" -WorkingDirectory $Root
      $trigger = New-ScheduledTaskTrigger -AtStartup
      # S4U: runs as you whether or not you're logged in, without storing your password.
      $principal = New-ScheduledTaskPrincipal -UserId $RunAs -LogonType S4U -RunLevel Limited
      $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
        -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)

      Say "Task:     $TaskName (at boot, runs as $RunAs, no password stored)"
      Say "Runs:     $Runner"
      Say "Node:     $node"
      Say "Folder:   $Root"
      Say "Log:      $LogFile"
      Say "Address:  http://localhost:$($envValues.PORT)"
      if ($DryRun) {
        Say ''
        Say 'Dry run: nothing was changed.' 'Yellow'
        if ($portBusy) { Say "Port $($envValues.PORT) is in use by another program (process $($listener.OwningProcess))." 'Yellow' }
        break
      }

      if ($task) {
        Say 'Replacing the existing task.'
        Stop-Server
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      }
      Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
        -Settings $settings -Description 'Finance Tracker server (scripts/service/service.ps1)' | Out-Null
      Say 'Installed: it will start every time the PC boots.' 'Green'

      if ($portBusy) {
        Say "Not starting it now: port $($envValues.PORT) is in use by another program (process $($listener.OwningProcess)), probably 'npm start' in a terminal." 'Yellow'
        Say 'Stop that (Ctrl+C), then run: npm run service:restart' 'Yellow'
      } elseif (-not (Start-AndCheck $envValues)) {
        exit 1
      }
      Say 'Tailscale keeps its "serve" setting across reboots, so the phone address keeps working.'
    }

    'restart' {
      if (-not $task) { throw 'Not installed. Run: npm run service:install' }
      Stop-Server
      if (-not (Start-AndCheck $envValues)) { exit 1 }
    }

    'stop' {
      if (-not $task) { throw 'Not installed.' }
      Stop-Server
      Say 'Stopped. It starts again at the next boot, or with: npm run service:restart'
    }

    'uninstall' {
      if (-not $task) { Say 'Not installed; nothing to remove.'; break }
      Stop-Server
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      Say "Removed the '$TaskName' task. Your data and logs are untouched." 'Green'
    }
  }
} catch {
  Say "Error: $($_.Exception.Message)" 'Red'
  exit 1
}
