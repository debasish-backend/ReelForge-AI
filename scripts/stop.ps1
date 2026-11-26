$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$pidDirectory = Join-Path $repoRoot 'storage\pids'
foreach ($service in @('worker','web','api')) {
    $pidFile = Join-Path $pidDirectory "$service.pid"
    if (Test-Path $pidFile) {
        $processId = [int](Get-Content -Raw $pidFile)
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) { Stop-Process -Id $processId -Force }
        Remove-Item -LiteralPath $pidFile -Force
    }
}
Write-Output 'ReelForge services stopped.'
