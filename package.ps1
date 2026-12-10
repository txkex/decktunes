# Builds DeckTunes and packs it into out\DeckTunes-<version>.zip,
# ready for Decky's "Install plugin from ZIP".
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

pnpm build
if ($LASTEXITCODE -ne 0) { throw "build failed" }

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$stage = Join-Path $PSScriptRoot "out\stage\DeckTunes"
if (Test-Path (Join-Path $PSScriptRoot "out\stage")) { Remove-Item -Recurse -Force (Join-Path $PSScriptRoot "out\stage") }
New-Item -ItemType Directory -Force (Join-Path $stage "dist") | Out-Null

Copy-Item dist\index.js (Join-Path $stage "dist")
Copy-Item main.py, plugin.json, package.json, LICENSE, README.md $stage

$zip = Join-Path $PSScriptRoot "out\DeckTunes-$version.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
# tar writes forward-slash paths; Compress-Archive in Windows PowerShell 5.1
# writes backslashes, which break on the Deck (Linux).
& "$env:SystemRoot\System32\tar.exe" -a -c -f $zip -C (Join-Path $PSScriptRoot "out\stage") DeckTunes
if ($LASTEXITCODE -ne 0) { throw "zip failed" }
Remove-Item -Recurse -Force (Join-Path $PSScriptRoot "out\stage")
Write-Output "Packed $zip"
