# 按层重建：只重出你改过的那一层，不连上游一起全量构建。
#
# 为什么有它：整仓 build 是聚合构建（实测冷启 108 秒、热启 30 秒），日常改外壳只值 0.2 秒的
# bundle 重建，改 kernel 也只值 1 秒。层级与生效方式不同，别用全量去覆盖日常迭代。
#
# 用法：
#   lcoder\scripts\rebuild.cmd                 # 自动判断哪几层过期，只重建过期的
#   lcoder\scripts\rebuild.cmd workspace       # 只重建外壳（刷新页面即生效）
#   lcoder\scripts\rebuild.cmd kernel          # 只重建 kernel（要重启实例）
#   lcoder\scripts\rebuild.cmd client          # 只重建自研客户端（vite build，刷新窗口即生效）
#   lcoder\scripts\rebuild.cmd desktop         # 只重建桌面主进程（要重启实例）
#   lcoder\scripts\rebuild.cmd lcoder-desktop  # 只重建自研桌面端 preload（要重启实例）
#   lcoder\scripts\rebuild.cmd profile         # 只重拷装配源运行副本（要重启实例）
#   lcoder\scripts\rebuild.cmd all             # 全量 build:artifacts 加 build:check（连上游）
#   lcoder\scripts\rebuild.cmd client -DryRun  # 只说客户端是否过期，不真的构建
param(
  [ValidateSet('auto', 'kernel', 'client', 'lcoder-desktop', 'all')]
  [string]$Layer = 'auto',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$OutputEncoding = [Text.UTF8Encoding]::new()

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path

# 每一层：源码目录、产物文件、重建命令、生效方式。
# script/label 可选：没有 bundle 脚本的包用它们给出等价的窄重建命令；缺省仍走 `run bundle`。
# steps 可选：按顺序跑多条 pnpm 命令。
# kernel 的宿主路由表来自 typert 生成物，只跑 bundle 会留下没有新路由的旧产物，客户端调用就得到 HTTP 404；
# 自研桌面端的 js 由 tsdown 从 lib/types 出，只跑 bundle 会留下没有新导出的旧 main.js 与旧 preload。
$layers = @(
  @{ name = 'kernel';    source = 'packages\lcoder\kernel\src';    artifact = 'packages\lcoder\kernel\lib\index.js';         filter = '@maniu/kernel';    note = 'kernel 在宿主进程里加载：要重启实例';
     steps = @(
       @('--filter', '@maniu/kernel', 'exec', 'tsc', '-p', 'tsconfig.json'),
       @('exec', 'tsx', 'scripts/generate-typert.ts'),
       @('--filter', '@maniu/kernel', 'run', 'bundle')
     ) },
  @{ name = 'client';    source = 'packages\lcoder\client\src';    artifact = 'packages\lcoder\client\lib\dist\index.html'; filter = '@maniu/client';    script = @('--filter', '@maniu/client', 'exec', 'vite', 'build'); label = '@maniu/client vite build'; note = '新客户端产物由桌面端直出：刷新窗口即生效，不用重启' },
  @{ name = 'lcoder-desktop'; source = 'packages\lcoder\desktop\src'; artifact = 'packages\lcoder\desktop\lib\preload.cjs'; filter = '@maniu/desktop'; note = '桌面主进程/preload 改动：要重启桌面实例';
     steps = @(
       @('--filter', '@maniu/desktop', 'exec', 'tsc', '-p', 'tsconfig.json'),
       @('--filter', '@maniu/desktop', 'run', 'bundle')
     ) }
)

# 原生命令往 stderr 写提示时，PS 5.1 在 Stop 偏好下会抛 NativeCommandError（哪怕退出码 0）。
function Invoke-Native([string]$label, [string[]]$arguments, [string]$workdir) {
  Write-Host ("▶ " + $label) -ForegroundColor Cyan
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $started = Get-Date
  & pnpm @arguments 2>&1 | ForEach-Object { Write-Host ("  " + $_) }
  $code = $LASTEXITCODE
  $ErrorActionPreference = $previous
  $elapsed = [int]((Get-Date) - $started).TotalSeconds
  if ($code -ne 0) { Write-Host ("✗ " + $label + " 失败（退出码 " + $code + "）") -ForegroundColor Red; return $false }
  Write-Host ("✓ " + $label + "（" + $elapsed + " 秒）") -ForegroundColor Green
  return $true
}

# profile 切片的落地与合成校验；stderr 的失败行同样不能让 PS 5.1 抛 NativeCommandError。
function Invoke-ProfileSlice([string[]]$arguments) {
  $label = 'profile-slice.mjs ' + ($arguments -join ' ')
  Write-Host ("▶ " + $label) -ForegroundColor Cyan
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & node (Join-Path $PSScriptRoot 'profile-slice.mjs') @arguments 2>&1 | ForEach-Object { Write-Host ("  " + $_) }
  $code = $LASTEXITCODE
  $ErrorActionPreference = $previous
  if ($code -ne 0) {
    Write-Host ("✗ " + $label + " 失败（退出码 " + $code + "）：切片落地或合成校验未通过，先核对 lcoder/desktop-profile.slice.yml 与上游包" ) -ForegroundColor Red
    return $false
  }
  return $true
}

function Get-LastWrite([string]$path) {
  if (-not (Test-Path $path)) { return $null }
  $item = Get-Item -LiteralPath $path
  if (-not $item.PSIsContainer) { return $item.LastWriteTime }
  return (Get-ChildItem -LiteralPath $path -Recurse -File | Measure-Object -Property LastWriteTime -Maximum).Maximum
}

function Get-Stale {
  $stale = @()
  foreach ($layer in $layers) {
    $sourceTime = Get-LastWrite (Join-Path $root $layer.source)
    $artifactTime = Get-LastWrite (Join-Path $root $layer.artifact)
    if ($null -ne $sourceTime -and ($null -eq $artifactTime -or $sourceTime -gt $artifactTime)) { $stale += $layer.name }
  }
  return @($stale)
}

Set-Location $root

if ($Layer -eq 'all') {
  if ($DryRun) { Write-Host '会跑全量：build:artifacts + build:check（连上游）。'; exit 0 }
  if (-not (Invoke-Native 'pnpm run build' @('run', 'build') $root)) { exit 1 }
  exit 0
}

$plan = if ($Layer -eq 'auto') { Get-Stale } else { @($Layer) }

if ($plan.Count -eq 0) {
  Write-Host '各层产物都是最新的，跳过构建。要强制全量就加 all。' -ForegroundColor Green
  exit 0
}
Write-Host ('本次要重建：' + ($plan -join '、')) -ForegroundColor Yellow
if ($DryRun) { exit 0 }

foreach ($name in $plan) {
  # 变量名不能叫 $layer：PowerShell 变量名大小写不敏感，会和带 ValidateSet 的参数 $Layer 撞上。
  $target = $layers | Where-Object { $_.name -eq $name } | Select-Object -First 1
  if ($null -eq $target) { Write-Host ("✗ 不认识的层：" + $name) -ForegroundColor Red; exit 1 }
  if ($target.ContainsKey('steps')) {
    foreach ($step in $target.steps) {
      if (-not (Invoke-Native ('pnpm ' + ($step -join ' ')) $step $root)) { exit 1 }
    }
  } elseif ($target.ContainsKey('script')) {
    if (-not (Invoke-Native $target.label $target.script $root)) { exit 1 }
  } else {
    if (-not (Invoke-Native ($target.filter + ' bundle') @('--filter', $target.filter, 'run', 'bundle') $root)) { exit 1 }
  }
  Write-Host ('  ' + $target.note) -ForegroundColor DarkGray
}

Write-Host ''
Write-Host '重建完成。需要重启的话：lcoder\scripts\start-desktop.cmd -Fast' -ForegroundColor Cyan
exit 0
