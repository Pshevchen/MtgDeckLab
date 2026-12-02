# Builds the interface if needed and starts the app at http://127.0.0.1:8100. Ctrl+C stops it.
# -Dev runs the server and the Vite dev server with live reload instead (http://127.0.0.1:5180).
param([switch]$Dev, [switch]$NoBrowser)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    if (-not (Test-Path "node_modules")) { throw "Run scripts\setup.ps1 first." }
    if ($Dev) {
        $server = Start-Process -PassThru -NoNewWindow node -ArgumentList "--disable-warning=ExperimentalWarning", "--watch-path=apps/server/src", "--watch-path=packages/engine/src", "apps/server/src/main.ts"
        try {
            if (-not $NoBrowser) { Start-Process "http://127.0.0.1:5180" }
            npm run web
        } finally {
            if (-not $server.HasExited) { & taskkill /PID $server.Id /T /F | Out-Null }
        }
        exit
    }
    $built = Get-Item "apps\web\dist\index.html" -ErrorAction SilentlyContinue
    $newest = Get-ChildItem "apps\web\src", "packages\engine\src" -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $built -or $newest.LastWriteTime -gt $built.LastWriteTime) {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "The build failed." }
    }
    if (-not $NoBrowser) {
        # Opens the browser once the server answers.
        Start-Job { for ($i = 0; $i -lt 60; $i++) { try { Invoke-WebRequest "http://127.0.0.1:8100/api/status" -UseBasicParsing | Out-Null; Start-Process "http://127.0.0.1:8100"; break } catch { Start-Sleep -Milliseconds 300 } } } | Out-Null
    }
    node --disable-warning=ExperimentalWarning apps/server/src/main.ts
} finally { Pop-Location }
