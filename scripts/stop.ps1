param(
    [string]$EnvironmentPath,
    [string]$StorageRoot
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $EnvironmentPath) { $EnvironmentPath = Join-Path $repoRoot '.env' }
$EnvironmentPath = [IO.Path]::GetFullPath($EnvironmentPath)
if (-not $StorageRoot -and (Test-Path -LiteralPath $EnvironmentPath)) {
    foreach ($line in Get-Content -LiteralPath $EnvironmentPath) {
        if ($line -match '^STORAGE_ROOT=(.*)$') { $StorageRoot = $Matches[1]; break }
    }
}
if (-not $StorageRoot) { $StorageRoot = Join-Path $repoRoot 'storage' }
if (-not [IO.Path]::IsPathRooted($StorageRoot)) { throw 'Storage root must be an absolute path.' }
$pidDirectory = Join-Path ([IO.Path]::GetFullPath($StorageRoot)) 'pids'
$errors = @()
foreach ($service in @('worker','web','api')) {
    $pidFile = Join-Path $pidDirectory "$service.pid"
    if (-not (Test-Path -LiteralPath $pidFile)) { continue }
    $record = Get-Content -Raw -LiteralPath $pidFile | ConvertFrom-Json -ErrorAction SilentlyContinue
    if (-not $record -or -not $record.pid -or -not $record.startedUtcTicks -or $record.service -ne $service) {
        $errors += "'$service' has a legacy or invalid PID record; it was left untouched at '$pidFile'."
        continue
    }
    $process = Get-Process -Id ([int]$record.pid) -ErrorAction SilentlyContinue
    if ($process -and $process.StartTime.ToUniversalTime().Ticks -eq [long]$record.startedUtcTicks) {
        Stop-Process -Id $process.Id -Force
        try { Wait-Process -Id $process.Id -Timeout 10 -ErrorAction Stop } catch { }
    }
    Remove-Item -LiteralPath $pidFile -Force
}
if ($errors.Count -gt 0) { throw ($errors -join [Environment]::NewLine) }
Write-Output 'ReelForge services stopped. Project data and storage files were preserved.'
