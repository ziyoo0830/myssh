# ============================================================
#  ETF 主力资金监控 —— 启动脚本（PowerShell）
#
#  默认监控 data/broad_etfs.json 里的全部宽基 ETF（约 50 只）。
#  -Watch 用于追加宽基名单之外的代码。
#
#  用法：
#    .\start.ps1                              # 宽基全部，60 秒一轮
#    .\start.ps1 -Interval 30                 # 30 秒一轮
#    .\start.ps1 -Watch "512480,518880"       # 额外追加半导体、黄金
#    .\start.ps1 -Once -Force                 # 立即跑一轮（非交易时段也能测）
#
#  进程完全脱离调用方：不继承 stdout/stderr，不会让捕获输出的调用者卡住。
# ============================================================
param(
    [string]$Watch = "",
    [int]$Interval = 60,
    [switch]$Once,
    [switch]$Force,
    [switch]$NoNotify
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here
$dataDir = Join-Path $here 'data'
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir | Out-Null }

# ---------- 1) 找一个可用的 python ----------
function Find-Python {
    $cands = @()
    if ($env:ETF_FLOW_PYTHON) { $cands += $env:ETF_FLOW_PYTHON }
    foreach ($n in @('python.exe', 'py.exe')) {
        $c = Get-Command $n -ErrorAction SilentlyContinue
        if ($c) { $cands += $c.Source }
    }
    $cands += @(
        "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
        "$env:LOCALAPPDATA\Programs\Python\Python310\python.exe",
        "$env:ProgramFiles\Python313\python.exe",
        "$env:ProgramFiles\Python312\python.exe",
        "$env:ProgramFiles\Python311\python.exe",
        "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
    )
    foreach ($c in $cands) {
        if ($c -and (Test-Path $c)) { return (Resolve-Path $c).Path }
    }
    return $null
}

$py = Find-Python
if (-not $py) {
    Write-Host "[错误] 没找到 Python。请安装 Python 3.9+，或设置环境变量：" -ForegroundColor Red
    Write-Host '       set ETF_FLOW_PYTHON=C:\path\to\python.exe' -ForegroundColor Yellow
    exit 1
}

# ---------- 2) 先停掉已有实例 ----------
& (Join-Path $here 'stop.ps1') | Out-Null
$stalePid = Join-Path $dataDir 'monitor.pid'
if (Test-Path $stalePid) { Remove-Item $stalePid -Force -ErrorAction SilentlyContinue }

# ---------- 3) 组装参数 ----------
$monArgs = @('monitor.py')
if ($Watch) { $monArgs += @('--watch', $Watch) }
$monArgs += @('--interval', $Interval)
if (-not $NoNotify) { $monArgs += '--notify' }
if ($Once) { $monArgs += '--once' }
if ($Force) { $monArgs += '--force' }

# ---------- 4) 启动 ----------
if ($Once) {
    # 单次模式：前台同步执行，输出直接给调用者
    $env:PYTHONIOENCODING = 'utf-8'
    & $py @monArgs
    exit $LASTEXITCODE
}

# ---------- 4) 启动 ----------
# 前提：start.cmd 用 "start /b" 启动了本脚本，PowerShell 已脱离 cmd 的作业对象。
# 这样 Start-Process 创建的 python 子进程不会随调用方退出而被回收。
# 不要用 WMI Win32_Process.Create：本环境下被沙箱拒绝（拒绝访问）。
# 也不要做任何输出重定向——monitor.py 自己写 data\monitor.log。
$env:PYTHONIOENCODING = 'utf-8'
$proc = Start-Process -FilePath $py -ArgumentList $monArgs `
    -WorkingDirectory $here -WindowStyle Hidden -PassThru

# ---------- 5) 等 pid 文件确认真的起来了 ----------
$pidFile = Join-Path $dataDir 'monitor.pid'
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if ($proc.HasExited) { break }
    if (Test-Path $pidFile) { break }
}
if ($proc.HasExited -or -not (Test-Path $pidFile)) {
    Write-Host "[错误] 监控进程没有启动成功。" -ForegroundColor Red
    $lg = Join-Path $dataDir 'monitor.log'
    if (Test-Path $lg) {
        Write-Host "最近的日志：" -ForegroundColor Yellow
        Get-Content $lg -Encoding UTF8 | Select-Object -Last 10
    }
    exit 1
}
$procPid = $proc.Id

$scope = '宽基名单全部 ETF'
if ($Watch) { $scope = $scope + ' + 额外 ' + $Watch }

Write-Host ""
Write-Host "  ETF 主力资金监控已启动（宽基模式）" -ForegroundColor Green
Write-Host "  进程 PID : $procPid"
Write-Host "  轮询间隔 : $Interval 秒"
Write-Host "  监控范围 : $scope"
Write-Host "  数据目录 : $dataDir"
Write-Host "  停止     : .\stop.cmd"
Write-Host "  看报告   : python report.py --open"
Write-Host ""
