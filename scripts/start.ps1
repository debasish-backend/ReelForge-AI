$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot
$env:COREPACK_HOME = Join-Path $repoRoot '.cache\corepack'
if (-not (Test-Path '.env')) { throw 'Run .\scripts\setup.ps1 first.' }
$envLines = Get-Content '.env'
foreach ($line in $envLines) { if ($line -match '^([A-Z_]+)=(.*)$' -and $Matches[1] -notin @('DATABASE_URL')) { [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process') } }
$env:STORAGE_ROOT = Join-Path $repoRoot 'storage'
$env:DATABASE_URL = 'file:../../../storage/database/reelforge.db'
$env:API_HOST = '127.0.0.1'; $env:API_PORT = '3000'; $env:WORKER_HOST = '127.0.0.1'; $env:WORKER_PORT = '8001'
if (-not $env:INTERNAL_API_TOKEN -or $env:INTERNAL_API_TOKEN.Length -lt 32) { throw 'INTERNAL_API_TOKEN must contain at least 32 characters.' }
corepack.cmd pnpm build
if ($LASTEXITCODE -ne 0) { throw 'Workspace build failed.' }
corepack.cmd pnpm --filter @reelforge/api db:deploy
if ($LASTEXITCODE -ne 0) { throw 'SQLite migration deployment failed.' }

$runtime = Join-Path $repoRoot 'storage'
$launches = @(
    @{ Name='api'; File='node.exe'; Args="`"$repoRoot\apps\api\dist\main.js`""; Dir=$repoRoot },
    @{ Name='web'; File='node.exe'; Args="`"$repoRoot\apps\web\node_modules\vite\bin\vite.js`" --host 127.0.0.1 --port 5173"; Dir="$repoRoot\apps\web" },
    @{ Name='worker'; File="$repoRoot\services\media-engine\.venv\Scripts\python.exe"; Args='-m uvicorn reelforge_worker.main:app --host 127.0.0.1 --port 8001'; Dir="$repoRoot\services\media-engine" }
)
foreach ($item in $launches) {
    $existingPid = Join-Path $runtime "pids\$($item.Name).pid"
    if (Test-Path $existingPid) {
        $existingProcess = Get-Process -Id ([int](Get-Content -Raw $existingPid)) -ErrorAction SilentlyContinue
        if ($existingProcess) { throw "Service '$($item.Name)' is already running. Run .\scripts\stop.ps1 first." }
        Remove-Item -LiteralPath $existingPid -Force
    }
    $out = Join-Path $runtime "logs\$($item.Name).out.log"; $err = Join-Path $runtime "logs\$($item.Name).err.log"
    $child = Start-Process -FilePath $item.File -ArgumentList $item.Args -WorkingDirectory $item.Dir -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden -PassThru
    Set-Content -Path (Join-Path $runtime "pids\$($item.Name).pid") -Value $child.Id -NoNewline
}
Start-Sleep -Seconds 2
foreach ($healthUrl in @('http://127.0.0.1:5173/', 'http://127.0.0.1:3000/api/v1/health', 'http://127.0.0.1:8001/health')) {
    $healthy = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $null = & curl.exe --silent --fail --max-time 2 $healthUrl 2>$null
        if ($LASTEXITCODE -eq 0) { $healthy = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $healthy) { throw "Service health check failed at $healthUrl. Inspect storage\logs." }
}
Write-Output 'All ReelForge services are healthy. Web: http://127.0.0.1:5173 | API: http://127.0.0.1:3000/api/v1/health | Worker: http://127.0.0.1:8001/health'
