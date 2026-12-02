# One-time setup: installs the app's packages. Needs Node 24 or newer (https://nodejs.org).
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node.js is not installed. Get version 24 or newer from https://nodejs.org and run this again." }
$major = [int]((node --version).TrimStart("v").Split(".")[0])
if ($major -lt 24) { throw "Node.js $major is too old. Install version 24 or newer." }
Push-Location $root
try { npm ci; if ($LASTEXITCODE -ne 0) { throw "npm ci failed" } } finally { Pop-Location }
Write-Host "Ready. Start the app with scripts\dev.ps1"
