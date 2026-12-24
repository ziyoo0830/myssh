#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ETF 主力资金监控 —— 常驻监控进程。

用法：
  python monitor.py                          # 盘中每 60 秒扫一次，写信号 + 数据
  python monitor.py --watch 510300,159915     # 只盯指定代码
  python monitor.py --interval 30 --top 30    # 30 秒一轮，看流入前 30
  python monitor.py --once --force            # 立即跑一轮（非交易时段也能测）
  python monitor.py --notify                  # 触发信号时弹 Windows 桌面通知

产出（都在 data/ 目录下）：
  signals.jsonl   每条信号一行，追加写入
  latest.json     最近一轮的完整快照（界面 / 报告读它）
  state.json      进程状态：是否在跑、最后更新时间、错误
  monitor.log     运行日志
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path

import etf_flow as ef

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"

# 宽基模式：候选池 = data/broad_etfs.json 里的全部纯宽基 ETF（约 50 只）。
# 想额外盯几只宽基名单外的 ETF，用 --watch 追加代码。
DEFAULT_WATCH: list[str] = []

CFG = {
    "min_main": 3e7,        # 主力净流入门槛 3000 万
    "min_ratio": 5.0,       # 主力净流入 / 成交额 ≥ 5%
    "min_amount": 5e7,      # 成交额门槛 5000 万
    "accel_yi": 0.3,        # 5 分钟再流入 3000 万 → 加速
    "jump_yi": 0.5,         # 单轮跳增 5000 万
    "streak_n": 5,          # 连续 5 分钟净流入
}


def now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


class Monitor:
    def __init__(self, watch: list[str], interval: int, top: int, notify: bool,
                 once: bool, force: bool):
        self.watch = watch
        self.interval = interval
        self.top = top
        self.notify = notify
        self.once = once
        self.force = force
        self.prev: dict[str, ef.EtfFlow] = {}
        self.streak: dict[str, int] = {}      # 连续满足条件的轮数
        self.sent: dict[str, float] = {}      # 信号去重：key -> 上次时间
        self.minutes_cache: dict[str, list[ef.MinutePoint]] = {}
        self.round = 0
        DATA_DIR.mkdir(parents=True, exist_ok=True)

    # -------------------------------------------------- 落盘
    def log(self, msg: str) -> None:
        line = f"[{now()}] {msg}"
        print(line, flush=True)
        with open(DATA_DIR / "monitor.log", "a", encoding="utf-8") as f:
            f.write(line + "\n")

    def write_state(self, **kw) -> None:
        st = {"running": not self.once, "pid": os.getpid(), "updated": now(),
              "round": self.round, "watch": self.watch}
        st.update(kw)
        (DATA_DIR / "state.json").write_text(
            json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")

    def emit(self, sig: ef.Signal) -> None:
        """信号去重：同一只 ETF 同类信号 10 分钟内只记一次（跳增/加速除外，靠数值区分）。"""
        key = f"{sig.code}:{sig.kind}"
        dedup_sec = 600
        last = self.sent.get(key)
        if last and time.time() - last < dedup_sec and sig.kind in ("inflow", "ratio"):
            return
        self.sent[key] = time.time()
        rec = {"ts": now(), "code": sig.code, "name": sig.name, "kind": sig.kind,
               "level": sig.level, "message": sig.message, "value": sig.value,
               "extra": sig.extra}
        with open(DATA_DIR / "signals.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        tag = {"inflow": "主力买入", "accel": "加速流入", "jump": "跳增",
               "streak": "持续流入", "ratio": "高占比"}.get(sig.kind, sig.kind)
        self.log(f"  ★ [{tag}] {sig.code} {sig.name}  {sig.message}")
        if self.notify and sig.kind in ("inflow", "accel", "jump"):
            desktop_notify(f"ETF 主力买入：{sig.name}", f"{sig.code}  {sig.message}")

    # -------------------------------------------------- 一轮扫描
    def tick(self) -> dict:
        t0 = time.time()
        self.round += 1
        ef.reset_minutes_circuit()
        state = ef.session_state()
        active = state == "open" or self.force
        result: dict = {"ts": now(), "session": state, "round": self.round,
                        "signals": [], "rank_in": [], "rank_out": [], "watch": [],
                        "by_index": [], "mode": "broad"}
        if not active:
            result["note"] = f"非交易时段（{state}），跳过抓取"
            self.write_state(session=state, note=result["note"])
            return result

        # 1) 宽基全集：一次批量查询（读静态名单，不翻页）
        broad = ef.fetch_broad_universe()
        if not broad:
            result["note"] = "宽基名单为空，先跑 build_broad_list.py"
            self.write_state(session=state, note=result["note"])
            self.log(result["note"])
            return result

        # 1b) 追加 --watch 指定的额外代码（宽基名单之外的）
        known = {r.code for r in broad}
        extra_codes = [c for c in self.watch if c not in known]
        if extra_codes:
            try:
                extra = ef.fetch_etfs(extra_codes)
                for r in extra:
                    r.index = r.index or "额外"
                broad.extend(extra)
            except Exception as e:
                self.log(f"  额外代码获取失败: {e}")

        # 2) 按指数汇总（同指数多只 ETF 合计，避免重复占榜）
        by_index: dict[str, dict] = {}
        for r in broad:
            g = by_index.setdefault(r.index, {"index": r.index, "count": 0,
                                              "main": 0.0, "amount": 0.0, "pct": r.pct})
            g["count"] += 1
            g["main"] += r.main
            g["amount"] += r.amount
        result["by_index"] = sorted(by_index.values(), key=lambda g: -g["main"])

        # 3) 明细排行（只含宽基）
        srt = sorted(broad, key=lambda r: r.main, reverse=True)
        rank_in = [r for r in srt if r.main > 0][: self.top]
        rank_out = [r for r in sorted(broad, key=lambda r: r.main) if r.main < 0][:10]
        result["rank_in"] = [ef.row_to_dict(r) for r in rank_in]
        result["rank_out"] = [ef.row_to_dict(r) for r in rank_out]
        result["watch"] = [ef.row_to_dict(r) for r in broad]

        # 4) 信号判定：候选 = 全部宽基（约 50 只）
        #    分钟线接口限流时会被熔断，只影响「加速/持续」信号，
        #    「主力买入/跳增」用快照数据照常判定。
        minutes_cache: dict[str, list[ef.MinutePoint]] = {}
        new_signals = 0
        min_fail = 0
        for row in broad:
            mins = None
            if not ef.minutes_circuit_open(self.round):
                try:
                    mins = ef.fetch_minutes(row.code, round_no=self.round)
                    minutes_cache[row.code] = mins
                    self.minutes_cache[row.code] = mins
                except Exception:
                    min_fail += 1
            else:
                mins = self.minutes_cache.get(row.code)
            sigs = ef.detect_signals(row, self.prev.get(row.code), mins, CFG)
            if sigs:
                new_signals += 1
            for s in sigs:
                result["signals"].append({"code": s.code, "name": s.name,
                                          "kind": s.kind, "message": s.message})
                self.emit(s)
            if row.main >= CFG["min_main"] and row.net_ratio >= CFG["min_ratio"]:
                self.streak[row.code] = self.streak.get(row.code, 0) + 1
            else:
                self.streak.pop(row.code, None)
        if min_fail:
            self.log(f"  分钟线失败 {min_fail} 只"
                     + ("（已熔断，本轮剩余跳过）" if ef.minutes_circuit_open(self.round) else ""))

        # 5) 每个指数代表 ETF 的当日资金曲线（供报告画图）
        #    只对已有缓存的画，缺失就跳过——不为画图再去打限流的接口。
        curves = {}
        reps = {}
        for r in broad:  # 成交额已降序，首个即代表
            reps.setdefault(r.index, r.code)
        for idx, code in list(reps.items()):
            pts = minutes_cache.get(code) or self.minutes_cache.get(code)
            if not pts:
                continue
            step = max(1, len(pts) // 240)
            curves[code] = [{"t": p.t[11:16], "main": round(p.main / 1e8, 4),
                             "index": idx} for p in pts[::step]]
        result["curves"] = curves
        result["streak"] = self.streak

        self.prev = {r.code: r for r in broad}
        (DATA_DIR / "latest.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        top = result["by_index"][0]["index"] if result["by_index"] else ""
        elapsed = time.time() - t0
        self.write_state(session=state, signals=len(result["signals"]), top_in=top,
                         broad_count=len(broad), elapsed=round(elapsed, 1))
        self.log(f"第 {self.round} 轮完成：宽基 {len(broad)} 只 / "
                 f"{len(by_index)} 个指数，信号 {new_signals} 条，耗时 {elapsed:.1f}s")
        return result

    # -------------------------------------------------- 主循环
    def run(self) -> None:
        self.log("=" * 60)
        n_broad = len(ef._load_broad_list())
        self.log(f"ETF 主力资金监控启动（宽基模式）  interval={self.interval}s  "
                 f"宽基名单={n_broad}只  额外={len(self.watch)}只  notify={self.notify}")
        if n_broad == 0:
            self.log("警告：data/broad_etfs.json 不存在，将退回动态扫描（较慢）")
        (DATA_DIR / "monitor.pid").write_text(str(os.getpid()), encoding="utf-8")
        self.write_state(session=ef.session_state(), signals=0)
        try:
            while True:
                try:
                    if not self.force and not ef.in_trading_hours():
                        st = ef.session_state()
                        self.write_state(session=st, note=f"等待交易时段（当前 {st}）")
                        time.sleep(min(60, self.interval * 2))
                        continue
                    self.tick()
                    if self.once:
                        self.write_state(session=ef.session_state(), note="单次运行结束")
                        self.log("单次运行结束")
                        return
                except KeyboardInterrupt:
                    self.log("收到中断，退出")
                    self.write_state(session=ef.session_state(), note="已停止")
                    return
                except Exception:
                    self.log("本轮异常：\n" + traceback.format_exc())
                    self.write_state(session=ef.session_state(), note="异常，稍后重试")
                time.sleep(self.interval)
        finally:
            try:
                (DATA_DIR / "monitor.pid").unlink(missing_ok=True)
            except Exception:
                pass


def desktop_notify(title: str, body: str) -> None:
    """Windows 桌面通知（气泡提示，PowerShell + Windows Forms）。"""
    try:
        import subprocess
        ps = (
            "Add-Type -AssemblyName System.Windows.Forms;"
            "$n=New-Object System.Windows.Forms.NotifyIcon;"
            "$n.Icon=[System.Drawing.SystemIcons]::Information;"
            "$n.Visible=$true;"
            "$n.ShowBalloonTip(6000,'{}','{}',[System.Windows.Forms.ToolTipIcon]::Info);"
            "Start-Sleep -Seconds 7;$n.Dispose()"
        ).format(title.replace("'", "''"), body.replace("'", "''"))
        subprocess.Popen(["powershell", "-NoProfile", "-WindowStyle", "Hidden",
                          "-Command", ps],
                         creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except Exception:
        pass


def parse_args(argv: list[str]) -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="ETF 主力资金监控（宽基指数）")
    ap.add_argument("--watch", default="",
                    help="额外追加的代码，逗号分隔（宽基名单之外的才会加进来）")
    ap.add_argument("--interval", type=int, default=60, help="轮询间隔（秒），默认 60")
    ap.add_argument("--top", type=int, default=20, help="流入榜取前 N 只，默认 20")
    ap.add_argument("--once", action="store_true", help="只跑一轮")
    ap.add_argument("--force", action="store_true", help="忽略交易时段限制")
    ap.add_argument("--notify", action="store_true", help="触发信号时弹桌面通知")
    return ap.parse_args(argv)


def main(argv: list[str]) -> int:
    a = parse_args(argv)
    extra = [c.strip() for c in a.watch.split(",") if c.strip()]
    Monitor(extra, max(10, a.interval), a.top, a.notify, a.once, a.force).run()
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main(sys.argv[1:]))
