#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""信号质量验证：用昨日分钟线回放全部宽基，看触发的信号是否落在合理标的。

重点检查：触发信号的 ETF 成交额是否够大、是否集中在头部 ETF。
如果小成交额 ETF 触发大量信号，说明门槛需要收紧。
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import etf_flow as ef

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"

CFG = {"min_main": 3e7, "min_ratio": 5.0, "min_amount": 5e7,
       "accel_yi": 0.3, "jump_yi": 0.5, "streak_n": 5}


def main() -> int:
    bl = json.loads((DATA / "broad_etfs.json").read_text(encoding="utf-8"))
    print(f"回放 {len(bl)} 只宽基的信号判定…\n")

    hits = []
    fails = 0
    for i, d in enumerate(bl, 1):
        code = d["code"]
        try:
            mins = ef.fetch_minutes(code)
            rows = ef.fetch_etfs([code])
        except Exception as e:
            fails += 1
            print(f"  {code} 数据失败: {e}")
            continue
        if not mins or not rows:
            continue
        row = rows[0]
        n = len(mins)
        prev_main = 0.0
        for j, p in enumerate(mins):
            if j % 5 != 0 and j != n - 1:
                continue
            snap = ef.EtfFlow(
                code=row.code, name=row.name, price=row.price, pct=row.pct,
                amount=row.amount * (j + 1) / n, turnover=0,
                main=p.main, main_pct=0, xl=p.xl, lg=p.lg, md=p.md, sm=p.sm)
            prev = ef.EtfFlow(code=row.code, name=row.name, price=0, pct=0,
                              amount=0, turnover=0, main=prev_main, main_pct=0,
                              xl=0, lg=0, md=0, sm=0)
            window = mins[max(0, j - 5):j + 1]
            sigs = ef.detect_signals(snap, prev if j else None, window, CFG)
            for s in sigs:
                hits.append({
                    "code": code, "name": row.name, "index": d["index"],
                    "time": p.t[11:16], "kind": s.kind,
                    "main_yi": round(p.main / 1e8, 3),
                    "amount_yi": round(row.amount / 1e8, 2),
                    "ratio": round(row.net_ratio, 2),
                })
            prev_main = p.main
        print(f"  [{i}/{len(bl)}] {code} {row.name:<20} {len(mins)}分钟 "
              f"成交额{row.amount/1e8:6.2f}亿 信号{len([h for h in hits if h['code']==code])}条")
        time.sleep(0.3)

    print(f"\n=== 信号汇总（{len(hits)} 条，{fails} 只失败）===")
    from collections import Counter
    kind_cnt = Counter(h["kind"] for h in hits)
    print("按类型:", dict(kind_cnt))

    # 按 ETF 聚合
    by_etf = {}
    for h in hits:
        k = h["code"]
        e = by_etf.setdefault(k, {"name": h["name"], "index": h["index"],
                                  "amount_yi": h["amount_yi"], "cnt": 0,
                                  "kinds": set()})
        e["cnt"] += 1
        e["kinds"].add(h["kind"])
    print(f"\n触发信号的 ETF（{len(by_etf)} 只）:")
    for k, e in sorted(by_etf.items(), key=lambda x: -x[1]["cnt"]):
        print(f"  {k}  {e['name']:<22} {e['index']:<8} 成交额{e['amount_yi']:7.2f}亿 "
              f"{e['cnt']:2d}条 {sorted(e['kinds'])}")

    # 检查是否有小成交额 ETF 触发
    small = [e for e in by_etf.values() if e["amount_yi"] < 5]
    print(f"\n成交额 < 5 亿仍触发信号的: {len(small)} 只")
    for e in small:
        print(f"  ★ {e['name']} 成交额{e['amount_yi']:.2f}亿 {e['cnt']}条")

    (DATA / "signal_quality.json").write_text(
        json.dumps({"hits": hits, "by_etf": {k: {**v, "kinds": sorted(v["kinds"])}
                                             for k, v in by_etf.items()}},
                   ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n结果已存 data/signal_quality.json")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
