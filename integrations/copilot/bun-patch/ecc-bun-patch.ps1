<#
.SYNOPSIS
  Makes ECC's Claude-format plugin hooks work in the Copilot runtime, on Bun instead of Node.
.DESCRIPTION
  Re-run after every ECC install/update, or if bun.exe moves (hook entries use absolute paths).
  -Root must be the folder the runtime loads ECC from (its hooks see it as CLAUDE_PLUGIN_ROOT).
  For the local marketplace that's the marketplace folder itself, not ~\.copilot\installed-plugins.
  1. Copies ecc-copilot-shim.js to scripts\hooks\copilot-shim.js. It translates the runtime's hook
     input into ECC's: file_path/old_string/new_string/content, tool_output, and "PowerShell" for
     shell commands before they run (so ECC's PowerShell destructive rules apply).
  2. Rebuilds hooks\hooks.json from ECC's pristine copy (hooks.json.node-orig): each
     `node -e "<loader>" <args>` entry becomes `exec: bun, args: [shim, <entry script>, <args>]`,
     so no PowerShell process starts per hook.
  Then smoke-tests hooks exactly as the runtime runs them (exec, Copilot-shaped input).
.EXAMPLE
  pwsh -File ecc-bun-patch.ps1            # patch + smoke test
  pwsh -File ecc-bun-patch.ps1 -Revert    # ECC's original Node hooks: without Node they deny every tool call
#>
param(
    [string]$Root = (Join-Path $env:USERPROFILE '.copilot\local-marketplaces\ecc'),
    [switch]$Revert
)
$ErrorActionPreference = 'Stop'
$hooks = Join-Path $Root 'hooks\hooks.json'
$pristine = "$hooks.node-orig"
$shim = Join-Path $Root 'scripts\hooks\copilot-shim.js'
$boot = Join-Path $Root 'scripts\hooks\plugin-hook-bootstrap.js'

# Earlier versions patched the bootstrap for the `bun -e` loader; direct script entries don't need it.
if (Test-Path "$boot.node-orig") { Move-Item "$boot.node-orig" $boot -Force; 'bootstrap: restored original' }

if ($Revert) {
    if (Test-Path $pristine) { Move-Item $pristine $hooks -Force; "restored $hooks" }
    Remove-Item $shim -ErrorAction SilentlyContinue
    return
}

# A fresh ECC install/update ships the Node-based hooks.json: refresh the pristine copy from it.
if ((Get-Content $hooks -Raw) -match '"command":\s*"node -e ') { Copy-Item $hooks $pristine -Force }
if (-not (Test-Path $pristine)) { throw "No pristine ECC hooks.json at $pristine." }

$bun = (Get-Command bun -ErrorAction Stop).Source -replace '\\', '/'
Copy-Item (Join-Path $PSScriptRoot 'ecc-copilot-shim.js') $shim -Force
$shimArg = $shim -replace '\\', '/'

$loader = [regex]'^node -e ".*?p\.join\(\w+,''(scripts/hooks/[^'']+\.js)''\).*" (.+)$'
$cfg = Get-Content $pristine -Raw | ConvertFrom-Json
$count = 0
foreach ($event in $cfg.hooks.PSObject.Properties) {
    foreach ($group in $event.Value) {
        $group.hooks = @(foreach ($h in $group.hooks) {
            $m = $loader.Match([string]$h.command)
            if (-not $m.Success) { throw "Unrecognised ECC hook command in $($event.Name); ECC changed, review manually." }
            $entry = [ordered]@{ type = 'command'; exec = $bun; args = @($shimArg, $m.Groups[1].Value) + ($m.Groups[2].Value -split '\s+') }
            foreach ($p in $h.PSObject.Properties) { if ($p.Name -notin 'type', 'command') { $entry[$p.Name] = $p.Value } }
            [pscustomobject]$entry
            $count++
        })
    }
}
[IO.File]::WriteAllText($hooks, ($cfg | ConvertTo-Json -Depth 10))
"hooks.json: $count entries -> exec $bun via copilot-shim.js"

# Smoke test in a throwaway home so ECC's session/learning state isn't polluted.
$tmpHome = Join-Path ([IO.Path]::GetTempPath()) "ecc-bun-check-$PID"
$work = Join-Path $tmpHome 'work'
New-Item -ItemType Directory -Force $work | Out-Null
Set-Content (Join-Path $work 'app.js') 'const a = 1;'
$saved = @{}; foreach ($k in 'USERPROFILE', 'HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_PLUGIN_ROOT') { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
$env:USERPROFILE = $tmpHome; $env:HOME = $tmpHome; $env:CLAUDE_CONFIG_DIR = Join-Path $tmpHome '.claude'; $env:CLAUDE_PLUGIN_ROOT = $Root
$new = (Get-Content $hooks -Raw | ConvertFrom-Json).hooks
function Find-Hook($event, $needle) {
    foreach ($g in $new.$event) { foreach ($h in $g.hooks) { if ($h.args -contains $needle) { return $h } } }
    throw "No $event hook with '$needle'."
}
$failed = 0
function Test-Hook($name, $hook, $payload, [scriptblock]$expect) {
    Push-Location $Root
    try { $out = (($payload | ConvertTo-Json -Compress -Depth 5) | & $hook.exec @($hook.args) 2>$null | Out-String).Trim(); $code = $LASTEXITCODE }
    finally { Pop-Location }
    $ok = ($code -eq 0) -and (& $expect $out)
    if (-not $ok) { $script:failed++ }
    '{0} {1} (exit {2})' -f ($(if ($ok) { 'PASS' } else { 'FAIL' })), $name, $code
}
$destructive = { param($o) $o -match '"permissionDecision":"deny"' -and $o -match 'Destructive' }
try {
    $shell = Find-Hook PreToolUse 'scripts/hooks/pre-bash-dispatcher.js'
    $edit = Find-Hook PreToolUse 'pre:edit-write:gateguard-fact-force'
    $pre = @{ hook_event_name = 'PreToolUse'; session_id = 'ecc-bun-check'; cwd = $work; tool_name = 'Bash' }
    Test-Hook 'shell: Remove-Item -Recurse -Force gated' $shell ($pre + @{ tool_input = @{ command = "Remove-Item $work\sub -Recurse -Force"; description = 'x' } }) $destructive
    Test-Hook 'shell: git push --force gated' $shell ($pre + @{ tool_input = @{ command = 'git push --force origin main'; description = 'x' } }) $destructive
    $null = Test-Hook 'shell: warm-up (first-command gate)' $shell ($pre + @{ tool_input = @{ command = 'Get-Date'; description = 'x' } }) { $true }
    Test-Hook 'shell: git status allowed' $shell ($pre + @{ tool_input = @{ command = 'git status'; description = 'x' } }) { param($o) $o -notmatch '"permissionDecision":"deny"' }
    $pre.tool_name = 'Edit'
    Test-Hook 'edit (Copilot args): first-touch gate' $edit ($pre + @{ tool_input = @{ path = "$work\app.js"; old_str = '1'; new_str = '2' } }) { param($o) $o -match '"permissionDecision":"deny"' }
    Test-Hook 'SessionStart returns context' $new.SessionStart[0].hooks[0] @{ hook_event_name = 'SessionStart'; session_id = 'ecc-bun-check'; source = 'startup'; cwd = $work } { param($o) $o -match 'additionalContext' }
}
finally {
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
    Remove-Item $tmpHome -Recurse -Force -ErrorAction SilentlyContinue
}
if ($failed) { Write-Warning "$failed smoke test(s) failed. Check new chats; rename hooks\hooks.json to disable ECC hooks."; exit 1 }
