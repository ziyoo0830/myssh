# ============================================================
#  ETF 主力资金监控 —— 停止脚本（PowerShell）
#  先按 data\monitor.pid 精确结束，再扫描命令行含 monitor.py 的 python 进程兜底。
#  只结束本工具的进程，不碰其它 Python 程序。
# ============================================================
$ErrorActionPreference = 'SilentlyContinue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $here 'data\monitor.pid'
$killed = 0

# ---------- 1) 按 pid 文件结束 ----------
if (Test-Path $pidFile) {
    $monPid = (Get-Content $pidFile -Raw).Trim()
    if ($monPid -match '^\d+$') {
        $p = Get-Process -Id ([int]$monPid) -ErrorAction SilentlyContinue
        if ($p) {
            Stop-Process -Id $p.Id -Force
            Write-Host "Stopped monitor process $($p.Id)"
            $killed++
        } else {
            Write-Host "Process $monPid was not running."
        }
    }
    Remove-Item $pidFile -Force
}

# ---------- 2) 兜底扫描（只匹配 monitor.py） ----------
$sweep = Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -match 'monitor\.py' }
foreach ($proc in $sweep) {
    Stop-Process -Id $proc.ProcessId -Force
    Write-Host "Stopped process $($proc.ProcessId)"
    $killed++
}

if ($killed -eq 0) { Write-Host "No running monitor found." }
exit 0
