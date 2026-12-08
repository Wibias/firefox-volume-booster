param([string]$OutputDir)
$ErrorActionPreference = "Stop"
$builder = Join-Path $PSScriptRoot "scripts/build_xpi.py"
$python = Get-Command python -ErrorAction Stop
if ($OutputDir) {
    & $python.Source $builder --output-dir $OutputDir
} else {
    & $python.Source $builder
}
if ($LASTEXITCODE -ne 0) { throw "XPI build failed (exit $LASTEXITCODE)" }
