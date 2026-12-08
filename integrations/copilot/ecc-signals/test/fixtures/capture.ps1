# Captures real tool output fixtures for signals.test.js into this folder.
# Uses %TEMP%\es-fx as scratch; `cmd /c ... 2>&1` merges stdout/stderr like the agent's shell sees them.
$ErrorActionPreference = 'Stop'
$w = Join-Path $env:TEMP 'es-fx'
Remove-Item $w -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory $w | Out-Null

function Save($name, $dir, $command) {
    Push-Location (Join-Path $w $dir)
    try { $out = cmd /c "$command 2>&1" | Out-String; $code = $LASTEXITCODE }
    finally { Pop-Location }
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot "$name.txt"), $out)
    '{0,-20} exit {1}' -f $name, $code
}

# dotnet console app
cmd /c "dotnet new console -o $w\Fx --force >nul 2>&1"
Save 'dotnet-build-ok' '.' 'dotnet build Fx'
Set-Content "$w\Fx\Program.cs" "int unused;`nConsole.WriteLine(`"Hello`");"
Save 'dotnet-build-warn' '.' 'dotnet build Fx'
Set-Content "$w\Fx\Program.cs" "int x = `"a`";`nConsole.WriteLine(x);"
Save 'dotnet-build-error' '.' 'dotnet build Fx'

# dotnet xunit (needs NuGet)
cmd /c "dotnet new xunit -o $w\FxTests --force >nul 2>&1"
Save 'dotnet-test-pass' '.' 'dotnet test FxTests'
$cs = Get-ChildItem "$w\FxTests" -Filter 'UnitTest1.cs' | Select-Object -First 1
(Get-Content $cs.FullName -Raw) -replace '(?s)(public void Test1\(\)\s*\{\s*\})', "`$1`n`n    [Fact]`n    public void Test2() { Assert.Equal(1, 2); }" | Set-Content $cs.FullName
Save 'dotnet-test-fail' '.' 'dotnet test FxTests'

# cargo binary with a type error
cmd /c "cargo new $w\fxr --vcs none >nul 2>&1"
Set-Content "$w\fxr\src\main.rs" "fn main() {`n    let x: i32 = `"a`";`n    println!(`"{x}`");`n}"
Save 'cargo-build-error' 'fxr' 'cargo build'

# cargo lib tests
cmd /c "cargo new $w\fxl --lib --vcs none >nul 2>&1"
Set-Content "$w\fxl\src\lib.rs" "#[cfg(test)]`nmod tests {`n    #[test]`n    fn one() { assert_eq!(1, 1); }`n    #[test]`n    fn two() { assert_eq!(2, 2); }`n}"
Save 'cargo-test-ok' 'fxl' 'cargo test'
Set-Content "$w\fxl\src\lib.rs" "#[cfg(test)]`nmod tests {`n    #[test]`n    fn one() { assert_eq!(1, 1); }`n    #[test]`n    fn two() { assert_eq!(2, 3); }`n}"
Save 'cargo-test-fail' 'fxl' 'cargo test'

# bun test
New-Item -ItemType Directory "$w\bt" | Out-Null
Set-Content "$w\bt\a.test.js" "const { test, expect } = require('bun:test');`ntest('ok', () => expect(1).toBe(1));`ntest('bad', () => expect(1).toBe(2));"
Save 'bun-test-fail' 'bt' 'bun test'

Remove-Item $w -Recurse -Force
