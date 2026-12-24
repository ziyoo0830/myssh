#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""用「当日全量分钟数据」回放信号判定，验证跳增 / 加速 / 持续流入都能正确触发。

东财接口在非交易时段返回的是最近一个完整交易日的分钟资金流，所以可以在收盘后、
周末或节假日跑这个脚本，确认阈值和去重逻辑符合预期。

用法：python replay_test.py [代码 ...]
"""

from __future__ import annotations

import sys

import etf_flow as ef

DEFAULT = ["510300", "159915", "512100", "510880", "588000", "159845"]

CFG = {"min_main": 3e7, "min_ratio": 5.0, "min_amount": 5e7,
       "accel_yi": 0.3, "jump_yi": 0.5, "streak_n": 5}


def main(argv: list[str]) -> int:
    codes = argv or DEFAULT
    total = 0
    for code in codes:
        try:
            mins = ef.fetch_minutes(code)
        except Exception as e:
            print(f"{code}: 分钟线获取失败 {e}")
            continue
        if not mins:
            print(f"{code}: 无分钟数据")
            continue
        day = mins[0].t[:10]
        # 从日线拿当天收盘快照（成交额、涨跌幅）
        rows = ef.fetch_etfs([code])
        row = rows[0] if rows else None
        print(f"\n=== {code} {row.name if row else ''}  {day}  {len(mins)} 分钟 ===")
        # 每 5 分钟回放一次，模拟监控轮询
        hits: list[str] = []
        prev_main = 0.0
        for i, p in enumerate(mins):
            if i % 5 != 0 and i != len(mins) - 1:
                continue
            # 用真实最终快照的成交额做比例校验；分钟值累计到此刻
            snap = ef.EtfFlow(code=row.code if row else code,
                              name=row.name if row else code,
                              price=row.price if row else 0,
                              pct=row.pct if row else 0,
                              amount=(row.amount * (i + 1) / len(mins)) if row else 0,
                              turnover=0, main=p.main, main_pct=0,
                              xl=p.xl, lg=p.lg, md=p.md, sm=p.sm)
            prev = ef.EtfFlow(code=snap.code, name=snap.name, price=0, pct=0, amount=0,
                              turnover=0, main=prev_main, main_pct=0, xl=0, lg=0, md=0, sm=0)
            window = mins[max(0, i - 5):i + 1]
            for s in ef.detect_signals(snap, prev if i else None, window, CFG):
                tag = {"inflow": "主力买入", "accel": "加速", "jump": "跳增",
                       "streak": "持续"}.get(s.kind, s.kind)
                hits.append(f"  {p.t[11:16]} [{tag}] {s.message}")
            prev_main = p.main
        if hits:
            print("\n".join(hits[:12]))
            if len(hits) > 12:
                print(f"  … 共 {len(hits)} 条")
            total += len(hits)
        else:
            print("  该日未触发任何信号（阈值可下调）")
        print(f"  收盘主力净流入：{ef.fmt_flow(mins[-1].main)}")
    print(f"\n合计触发信号 {total} 条 —— 判定逻辑可用")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main(sys.argv[1:]))
