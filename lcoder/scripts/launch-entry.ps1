# Windows double-click entry points for the LCoder development checkout.
param(
  [Parameter(Mandatory)]
  [ValidateSet('Start', 'Stop', 'ResetSeed')]
  [string]$Action
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$OutputEncoding = [Text.UTF8Encoding]::new()
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..\..')

switch ($Action) {
  'Start' {
    $Host.UI.RawUI.WindowTitle = 'LCoder 快速重启（Fast + 慢牛云测试服）'
    $failure = '启动失败，请查看上方日志。'
    $success = 'LCoder 已启动，窗口将在 3 秒后自动关闭...'
    $delay = 3
  }
  'Stop' {
    $Host.UI.RawUI.WindowTitle = '停止 LCoder'
    $failure = '停止出错，请查看上方日志。'
    $success = '已停止，窗口将在 2 秒后自动关闭...'
    $delay = 2
    Write-Host '正在停止 LCoder 所有实例并释放端口...' -ForegroundColor Cyan
  }
  'ResetSeed' {
    $Host.UI.RawUI.WindowTitle = '重置 LCoder 测试种子仓'
    $failure = '种子仓重置失败，请查看上方日志。'
    $success = '按任意键关闭窗口...'
    $delay = 0
    Write-Host '正在重建并还原 LCoder 测试种子仓...' -ForegroundColor Cyan
  }
}

try {
  $global:LASTEXITCODE = 0
  switch ($Action) {
    'Start' { & "$PSScriptRoot\start-all.ps1" -Fast -CloudApi 'http://59.110.28.245/v1' }
    'Stop' { & "$PSScriptRoot\start-all.ps1" -Stop }
    'ResetSeed' { & node "$PSScriptRoot\seed-sandbox.mjs" --reset }
  }
  $failed = $LASTEXITCODE -ne 0
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  $failed = $true
}

Write-Host
if ($failed) {
  Write-Host "失败：$failure" -ForegroundColor Red
  Write-Host '按任意键关闭窗口...'
  & cmd.exe /d /c 'pause >nul'
  exit 1
}

Write-Host $success -ForegroundColor Green
if ($delay -gt 0) {
  Start-Sleep -Seconds $delay
} else {
  & cmd.exe /d /c 'pause >nul'
}
exit 0
