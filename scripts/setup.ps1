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

if (-not (Test-Path '.env')) { Copy-Item '.env.example' '.env' }
$envLines = Get-Content '.env'
$tokenLine = $envLines | Where-Object { $_ -match '^INTERNAL_API_TOKEN=' } | Select-Object -First 1
if (-not $tokenLine -or $tokenLine -eq 'INTERNAL_API_TOKEN=') {
    $randomBytes = New-Object byte[] 48
    $randomGenerator = [Security.Cryptography.RandomNumberGenerator]::Create()
    $randomGenerator.GetBytes($randomBytes)
    $randomGenerator.Dispose()
    $token = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+','-').Replace('/','_')
    if ($tokenLine) { $envLines = $envLines | ForEach-Object { if ($_ -match '^INTERNAL_API_TOKEN=') { "INTERNAL_API_TOKEN=$token" } else { $_ } } }
    else { $envLines += "INTERNAL_API_TOKEN=$token" }
    Set-Content -Path '.env' -Value $envLines -Encoding utf8
}

$storage = Join-Path $repoRoot 'storage'
$envLines = Get-Content '.env'
$envLines = $envLines | ForEach-Object { if ($_ -match '^STORAGE_ROOT=') { "STORAGE_ROOT=$storage" } else { $_ } }
Set-Content -Path '.env' -Value $envLines -Encoding utf8
foreach ($folder in @('database','assets','fonts','voices','jobs','exports','cache','temp','logs','pids')) { New-Item -ItemType Directory -Force -Path (Join-Path $storage $folder) | Out-Null }
corepack.cmd pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw 'pnpm dependency installation failed.' }
uv sync --directory 'services/media-engine'
if ($LASTEXITCODE -ne 0) { throw 'uv dependency installation failed.' }
uv run --directory 'services/media-engine' python -m reelforge_worker.font_setup
if ($LASTEXITCODE -ne 0) { throw 'Licensed Hindi/Odia font bundle setup failed.' }
$env:DATABASE_URL = 'file:../../../storage/database/reelforge.db'
corepack.cmd pnpm --filter @reelforge/api db:generate
if ($LASTEXITCODE -ne 0) { throw 'Prisma client generation failed.' }
New-Item -ItemType File -Force -Path (Join-Path $storage 'database\reelforge.db') | Out-Null
corepack.cmd pnpm --filter @reelforge/api db:deploy
if ($LASTEXITCODE -ne 0) { throw 'SQLite migration deployment failed.' }
Write-Output 'Setup complete. Run .\scripts\start.ps1 to launch the studio.'
