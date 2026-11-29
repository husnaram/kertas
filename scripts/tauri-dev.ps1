param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$TauriArgs
)

$ErrorActionPreference = "Stop"

# Stop any running Kertas instance so Windows does not lock target/debug/kertas.exe during relinking.
Stop-Process -Name "kertas" -Force -ErrorAction SilentlyContinue

$repoRoot = Split-Path -Parent $PSScriptRoot
$llvmBin = Join-Path $env:ProgramFiles "LLVM\bin"
$userBin = Join-Path $env:USERPROFILE "bin"
$xwinRoot = Join-Path $env:USERPROFILE ".xwin"

$env:CARGO_PROFILE_DEV_DEBUG = "0"
$env:CARGO_PROFILE_DEV_STRIP = "debuginfo"
$env:CARGO_INCREMENTAL = "0"
$env:CC = Join-Path $llvmBin "clang.exe"
$env:AR = Join-Path $llvmBin "llvm-ar.exe"
$extraPath = @($llvmBin, $userBin) | Where-Object { $env:PATH -notlike "*$_*" }
if ($extraPath) {
  $env:PATH = ($extraPath -join ";") + ";" + $env:PATH
}
$env:LIB = @(
  (Join-Path $xwinRoot "crt\lib\x86_64")
  (Join-Path $xwinRoot "sdk\lib\um\x86_64")
  (Join-Path $xwinRoot "sdk\lib\ucrt\x86_64")
) -join ";"
$env:INCLUDE = @(
  (Join-Path $xwinRoot "crt\include")
  (Join-Path $xwinRoot "sdk\include\ucrt")
  (Join-Path $xwinRoot "sdk\include\um")
  (Join-Path $xwinRoot "sdk\include\shared")
) -join ";"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = Join-Path $llvmBin "lld-link.exe"

if (-not $TauriArgs -or $TauriArgs.Count -eq 0) {
  $TauriArgs = @("dev")
}

Push-Location $repoRoot
try {
  & bun run tauri @TauriArgs
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
