param([string]$EnvironmentPath)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot
if (-not $EnvironmentPath) { $EnvironmentPath = Join-Path $repoRoot '.env' }
$EnvironmentPath = [IO.Path]::GetFullPath($EnvironmentPath)
if (-not (Test-Path -LiteralPath $EnvironmentPath)) { throw 'Run .\scripts\setup.ps1 first.' }

$settings = @{}
foreach ($line in Get-Content -LiteralPath $EnvironmentPath) {
    if ($line -match '^\s*#' -or $line -notmatch '^([^=]+)=(.*)$') { continue }
    $settings[$Matches[1]] = $Matches[2]
}
foreach ($key in $settings.Keys) { [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process') }

$storageSetting = $settings['STORAGE_ROOT']
if (-not $storageSetting -or -not [IO.Path]::IsPathRooted($storageSetting)) { throw 'STORAGE_ROOT in the environment file must be an absolute path.' }
$storage = [IO.Path]::GetFullPath($storageSetting)
$env:STORAGE_ROOT = $storage
$env:DATABASE_URL = "file:$((Join-Path $storage 'database\reelforge.db').Replace('\','/'))"
$env:COREPACK_HOME = Join-Path $repoRoot '.cache\corepack'
$env:API_HOST = '127.0.0.1'
$env:WORKER_HOST = '127.0.0.1'
$env:WEB_HOST = '127.0.0.1'
if (-not $env:INTERNAL_API_TOKEN -or $env:INTERNAL_API_TOKEN.Length -lt 32) { throw 'INTERNAL_API_TOKEN must contain at least 32 characters.' }

$webPort = 0; $apiPort = 0; $workerPort = 0
if (-not [int]::TryParse($settings['WEB_PORT'], [ref]$webPort) -or $webPort -lt 1024 -or $webPort -gt 65535) { throw 'WEB_PORT must be between 1024 and 65535.' }
if (-not [int]::TryParse($settings['API_PORT'], [ref]$apiPort) -or $apiPort -lt 1024 -or $apiPort -gt 65535) { throw 'API_PORT must be between 1024 and 65535.' }
if (-not [int]::TryParse($settings['WORKER_PORT'], [ref]$workerPort) -or $workerPort -lt 1024 -or $workerPort -gt 65535) { throw 'WORKER_PORT must be between 1024 and 65535.' }
$env:WEB_PORT = "$webPort"; $env:API_PORT = "$apiPort"; $env:WORKER_PORT = "$workerPort"
$env:WORKER_API_TOKEN = $env:INTERNAL_API_TOKEN
$env:VITE_API_ORIGIN = "http://127.0.0.1:$apiPort"

foreach ($folder in @('logs','pids','database','assets','fonts','voices','jobs','exports','cache','temp')) { New-Item -ItemType Directory -Force -Path (Join-Path $storage $folder) | Out-Null }
corepack.cmd pnpm build
if ($LASTEXITCODE -ne 0) { throw 'Workspace production build failed.' }
corepack.cmd pnpm --filter @reelforge/api db:deploy
if ($LASTEXITCODE -ne 0) { throw 'SQLite migration deployment failed.' }

$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$viteCli = Join-Path $repoRoot 'apps\web\node_modules\vite\bin\vite.js'
$launches = @(
    @{ Name='api'; File=$nodeExe; Args=@("`"$repoRoot\apps\api\dist\main.js`""); Dir=$repoRoot },
    @{ Name='web'; File=$nodeExe; Args=@("`"$viteCli`"",'preview','--host','127.0.0.1','--port',"$webPort",'--strictPort'); Dir=(Join-Path $repoRoot 'apps\web') },
    @{ Name='worker'; File=(Join-Path $repoRoot 'services\media-engine\.venv\Scripts\python.exe'); Args=@('-m','uvicorn','reelforge_worker.main:app','--host','127.0.0.1','--port',"$workerPort"); Dir=(Join-Path $repoRoot 'services\media-engine') }
)
$started = @()
try {
    foreach ($item in $launches) {
        $pidPath = Join-Path $storage "pids\$($item.Name).pid"
        if (Test-Path -LiteralPath $pidPath) {
            $oldRecord = Get-Content -Raw -LiteralPath $pidPath | ConvertFrom-Json -ErrorAction SilentlyContinue
            $oldProcess = if ($oldRecord -and $oldRecord.pid) { Get-Process -Id ([int]$oldRecord.pid) -ErrorAction SilentlyContinue } else { $null }
            if ($oldProcess -and $oldRecord.startedUtcTicks -and $oldProcess.StartTime.ToUniversalTime().Ticks -eq [long]$oldRecord.startedUtcTicks) {
                throw "Service '$($item.Name)' is already running. Run .\scripts\stop.ps1 -EnvironmentPath `"$EnvironmentPath`" first."
            }
            if ($oldProcess) { throw "A legacy PID record for '$($item.Name)' cannot be verified safely. Stop it manually, then rerun this launcher." }
            Remove-Item -LiteralPath $pidPath -Force
        }
        $argumentLine = $item.Args -join ' '
        $child = Start-Process -FilePath $item.File -ArgumentList $argumentLine -WorkingDirectory $item.Dir -RedirectStandardOutput (Join-Path $storage "logs\$($item.Name).out.log") -RedirectStandardError (Join-Path $storage "logs\$($item.Name).err.log") -WindowStyle Hidden -PassThru
        $record = [pscustomobject]@{ pid=$child.Id; startedUtcTicks=$child.StartTime.ToUniversalTime().Ticks; service=$item.Name }
        Set-Content -LiteralPath $pidPath -Value ($record | ConvertTo-Json -Compress) -NoNewline -Encoding utf8
        $started += $item.Name
    }

    $healthUrls = @(
        "http://127.0.0.1:$webPort/",
        "http://127.0.0.1:$apiPort/api/v1/health",
        "http://127.0.0.1:$workerPort/health"
    )
    foreach ($healthUrl in $healthUrls) {
        $healthy = $false
        for ($attempt = 0; $attempt -lt 40; $attempt++) {
            try {
                $response = Invoke-WebRequest -Uri $healthUrl -TimeoutSec 2 -UseBasicParsing
                if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) { $healthy = $true; break }
            } catch { Start-Sleep -Milliseconds 500 }
            foreach ($name in $started) {
                $processRecord = Get-Content -Raw -LiteralPath (Join-Path $storage "pids\$name.pid") | ConvertFrom-Json
                $process = Get-Process -Id ([int]$processRecord.pid) -ErrorAction SilentlyContinue
                if (-not $process -or $process.StartTime.ToUniversalTime().Ticks -ne [long]$processRecord.startedUtcTicks) { throw "Service '$name' exited during startup. Inspect storage logs." }
            }
        }
        if (-not $healthy) { throw "Service health check failed at $healthUrl. Inspect the configured storage logs." }
    }
    Write-Output "All ReelForge services are healthy. Web: http://127.0.0.1:$webPort | API: http://127.0.0.1:$apiPort/api/v1/health | Worker: http://127.0.0.1:$workerPort/health"
} catch {
    & (Join-Path $PSScriptRoot 'stop.ps1') -EnvironmentPath $EnvironmentPath
    throw
}
