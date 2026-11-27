param(
    [string]$EnvironmentPath,
    [string]$StorageRoot
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot
$env:UV_CACHE_DIR = Join-Path $repoRoot '.cache\uv'
$env:COREPACK_HOME = Join-Path $repoRoot '.cache\corepack'

foreach ($toolName in @('node', 'corepack.cmd', 'python', 'uv', 'ffmpeg', 'ffprobe')) {
    if (-not (Get-Command $toolName -ErrorAction SilentlyContinue)) { throw "Required tool '$toolName' was not found on PATH." }
}
if ((node --version) -notmatch '^v24\.') { throw 'Node.js 24 is required for this phase.' }
if ((python --version 2>&1) -notmatch 'Python 3\.12\.') { throw 'Python 3.12 is required for this phase.' }

if (-not $EnvironmentPath) { $EnvironmentPath = Join-Path $repoRoot '.env' }
$EnvironmentPath = [IO.Path]::GetFullPath($EnvironmentPath)
$environmentDirectory = Split-Path -Parent $EnvironmentPath
New-Item -ItemType Directory -Force -Path $environmentDirectory | Out-Null
if (-not (Test-Path -LiteralPath $EnvironmentPath)) { Copy-Item (Join-Path $repoRoot '.env.example') $EnvironmentPath }

$envLines = @(Get-Content -LiteralPath $EnvironmentPath)
function Get-EnvValue([string]$Name, [string]$Default) {
    $match = $envLines | Where-Object { $_ -match "^$([Regex]::Escape($Name))=" } | Select-Object -First 1
    if ($match) { return $match.Substring($Name.Length + 1) }
    return $Default
}
function Set-EnvValue([string]$Name, [string]$Value) {
    $updated = @()
    $matchCount = 0
    foreach ($line in $script:envLines) {
        if ($line -match "^$([Regex]::Escape($Name))=") { $updated += "${Name}=$Value"; $matchCount += 1 }
        else { $updated += $line }
    }
    if ($matchCount -eq 0) { $updated += "${Name}=$Value" }
    $script:envLines = $updated
}

$storageSetting = $StorageRoot
if (-not $storageSetting) { $storageSetting = $env:REELFORGE_STORAGE_ROOT }
if (-not $storageSetting) { $storageSetting = Get-EnvValue 'STORAGE_ROOT' (Join-Path $repoRoot 'storage') }
if (-not [IO.Path]::IsPathRooted($storageSetting)) {
    if ($StorageRoot -or $env:REELFORGE_STORAGE_ROOT) { throw 'Storage root override must be an absolute path.' }
    $storageSetting = Join-Path $repoRoot $storageSetting
}
$storage = [IO.Path]::GetFullPath($storageSetting)
if ($storage -eq [IO.Path]::GetPathRoot($storage)) { throw 'The filesystem root cannot be used as ReelForge storage.' }

$tokenLine = $envLines | Where-Object { $_ -match '^INTERNAL_API_TOKEN=' } | Select-Object -First 1
$token = if ($tokenLine) { $tokenLine.Substring('INTERNAL_API_TOKEN='.Length) } else { '' }
if ($token.Length -lt 32) {
    $randomBytes = New-Object byte[] 48
    $randomGenerator = [Security.Cryptography.RandomNumberGenerator]::Create()
    $randomGenerator.GetBytes($randomBytes)
    $randomGenerator.Dispose()
    $token = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
}

$webHost = Get-EnvValue 'WEB_HOST' '127.0.0.1'
$apiHost = Get-EnvValue 'API_HOST' '127.0.0.1'
$workerHost = Get-EnvValue 'WORKER_HOST' '127.0.0.1'
if ($webHost -ne '127.0.0.1' -or $apiHost -ne '127.0.0.1' -or $workerHost -ne '127.0.0.1') { throw 'All ReelForge services must bind to 127.0.0.1.' }
foreach ($portName in @('WEB_PORT','API_PORT','WORKER_PORT')) {
    $port = 0
    if (-not [int]::TryParse((Get-EnvValue $portName ''), [ref]$port) -or $port -lt 1024 -or $port -gt 65535) { throw "$portName must be a port between 1024 and 65535." }
}

Set-EnvValue 'STORAGE_ROOT' $storage
Set-EnvValue 'INTERNAL_API_TOKEN' $token
Set-EnvValue 'DATABASE_URL' ("file:" + (Join-Path $storage 'database\reelforge.db').Replace('\','/'))
Set-Content -LiteralPath $EnvironmentPath -Value $envLines -Encoding utf8
$env:STORAGE_ROOT = $storage
$env:INTERNAL_API_TOKEN = $token
$env:DATABASE_URL = "file:$((Join-Path $storage 'database\reelforge.db').Replace('\','/'))"

foreach ($folder in @('database','assets','fonts','voices','jobs','exports','cache','temp','logs','pids')) { New-Item -ItemType Directory -Force -Path (Join-Path $storage $folder) | Out-Null }
corepack.cmd pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw 'pnpm dependency installation failed.' }
uv sync --locked --directory 'services/media-engine'
if ($LASTEXITCODE -ne 0) { throw 'uv locked dependency installation failed.' }
uv run --directory 'services/media-engine' python -m reelforge_worker.font_setup
if ($LASTEXITCODE -ne 0) { throw 'Licensed Hindi/Odia font bundle setup failed.' }
corepack.cmd pnpm --filter @reelforge/api db:generate
if ($LASTEXITCODE -ne 0) { throw 'Prisma client generation failed.' }
$databasePath = Join-Path $storage 'database\reelforge.db'
if (-not (Test-Path -LiteralPath $databasePath)) { New-Item -ItemType File -Path $databasePath | Out-Null }
corepack.cmd pnpm --filter @reelforge/api db:deploy
if ($LASTEXITCODE -ne 0) { throw 'SQLite migration deployment failed.' }
$startCommand = '.\scripts\start.ps1'
if ($EnvironmentPath -ne [IO.Path]::GetFullPath((Join-Path $repoRoot '.env'))) { $startCommand += " -EnvironmentPath `"$EnvironmentPath`"" }
Write-Output "Setup complete using storage at '$storage'. Run $startCommand to launch the studio."
