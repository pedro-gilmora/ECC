<#
.SYNOPSIS
  Installs the ECC signals hooks as a user-level Copilot hook file (all projects, all chats).
.EXAMPLE
  pwsh -File install.ps1              # run tests, then write %USERPROFILE%\.copilot\hooks\ecc-signals.json
  pwsh -File install.ps1 -Uninstall   # remove the hook file
#>
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$hookFile = Join-Path $env:USERPROFILE '.copilot\hooks\ecc-signals.json'

if ($Uninstall) { Remove-Item $hookFile -ErrorAction SilentlyContinue; "removed $hookFile"; return }

$bun = (Get-Command bun -ErrorAction Stop).Source
Push-Location $PSScriptRoot
try {
    bun test 2>&1 | Select-Object -Last 3
    if ($LASTEXITCODE -ne 0) { throw 'bun test failed; hooks not installed.' }
}
finally { Pop-Location }

$exec = $bun -replace '\\', '/'
$script = (Join-Path $PSScriptRoot 'ecc-signals.js') -replace '\\', '/'
function Entry($mode, $timeoutSec, $matcher) {
    $e = [ordered]@{ type = 'command'; exec = $exec; args = @($script, $mode); timeoutSec = $timeoutSec }
    if ($matcher) { $e.matcher = $matcher }
    , @([pscustomobject]$e)
}
$cfg = [ordered]@{
    version = 1
    hooks   = [ordered]@{
        sessionStart  = (Entry 'session-start' 10)
        subagentStart = (Entry 'subagent-start' 10)
        postToolUse   = (Entry 'annotate' 10 'powershell|bash')
        agentStop     = (Entry 'stop' 30)
        subagentStop  = (Entry 'subagent-stop' 30)
    }
}
New-Item -ItemType Directory -Force (Split-Path $hookFile) | Out-Null
[IO.File]::WriteAllText($hookFile, ($cfg | ConvertTo-Json -Depth 6))
"installed $hookFile"
