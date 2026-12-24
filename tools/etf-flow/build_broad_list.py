#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成宽基 ETF 静态名单（data/broad_etfs.json）。

宽基 ETF 名单变化很慢（新发 / 清盘），不需要每次监控都翻页扫描全市场——
那样既慢又容易触发东财限流。这里一次性把名单抓下来存成 JSON，
监控运行时直接读文件；想刷新名单就重新跑本脚本。

用法：
  python build_broad_list.py            # 拉取并写入 data/broad_etfs.json
  python build_broad_list.py --show     # 只看不写
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import etf_flow as ef

DATA_DIR = Path(__file__).resolve().parent / "data"
OUT = DATA_DIR / "broad_etfs.json"

# 每个指数保留成交额最大的 N 只（同指数重复 ETF 很多，尾巴流动性极差）
# 取 6 而非 5：审计发现 159351 A500ETF嘉实（3.96亿）相关性 0.99 确属中证A500，
# 却因排第 6 被截断漏掉。加一档即可覆盖。
PER_INDEX = 6
# 成交额下限（元）：只为剔除几乎不交易的僵尸 ETF。
# 注意不能设太高——中证A50 全系列成交额都不到 1 亿，设 5000 万会让整个指数消失。
MIN_AMOUNT = 2e7


def collect(max_pages: int = 12) -> list[dict]:
    """翻页拉成交额榜，筛出纯宽基，每个指数保留前 PER_INDEX 只。"""
    by_index: dict[str, list[ef.EtfFlow]] = {}
    seen: set[str] = set()
    for pn in range(1, max_pages + 1):
        js = ef._get("/api/qt/clist/get", {
            "pn": pn, "pz": 100, "po": 1, "np": 1, "fltt": 2, "invt": 2,
            "fid": "f6", "fs": ef.FS_ALL_ETF, "fields": ef.LIST_FIELDS,
        })
        diff = ((js.get("data") or {}).get("diff") or [])
        if not diff:
            break
        for x in diff:
            r = ef._parse_row(x)
            if not r.is_broad or r.code in seen:
                continue
            seen.add(r.code)
            by_index.setdefault(r.index, []).append(r)
        print(f"  第 {pn} 页：宽基累计 {len(seen)} 只")
        if len(diff) < 100:
            break
        time.sleep(0.4)

    out = []
    for idx, items in by_index.items():
        items.sort(key=lambda r: r.amount, reverse=True)
        keep = [r for r in items if r.amount >= MIN_AMOUNT][:PER_INDEX]
        for r in keep:
            out.append({"code": r.code, "name": r.name, "index": idx,
                        "amount": round(r.amount, 0)})
        print(f"  {idx}: 候选 {len(items)} 只 → 保留 {len(keep)} 只")
    out.sort(key=lambda d: d["index"])
    return out


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="生成宽基 ETF 静态名单")
    ap.add_argument("--show", action="store_true", help="只打印，不写文件")
    ap.add_argument("--pages", type=int, default=12, help="最多翻几页")
    a = ap.parse_args(argv)

    print(f"拉取全市场 ETF（最多 {a.pages} 页）…")
    rows = collect(a.pages)
    if not rows:
        print("没抓到宽基，检查网络或接口状态")
        return 1

    print(f"\n共 {len(rows)} 只宽基 ETF，覆盖 {len({r['index'] for r in rows})} 个指数")
    for r in rows:
        print(f"  {r['code']}  {r['name']:<24} {r['index']:<10} {r['amount'] / 1e8:7.2f} 亿")

    if not a.show:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        OUT.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n已写入 {OUT}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main(sys.argv[1:]))
