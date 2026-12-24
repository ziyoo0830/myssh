#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""宽基名单维护：在静态名单上做增量修订（不依赖 clist 接口）。

审计发现的问题（2026-12-23）：
  - 159351 A500ETF嘉实 相关性 0.9899，确属中证A500，却因成交额排第 6 被截断。

本脚本读现有 broad_etfs.json，补充指定代码，写回文件。
新代码的成交额从接口实时取，用于排序。

用法：
  python patch_broad_list.py 159351
  python patch_broad_list.py --show      # 只看当前名单
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import etf_flow as ef

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
OUT = DATA / "broad_etfs.json"

# 每个指数最多保留几只
PER_INDEX = 6
# 成交额下限
MIN_AMOUNT = 2e7


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="宽基名单增量修订")
    ap.add_argument("codes", nargs="*", help="要补充的 ETF 代码")
    ap.add_argument("--show", action="store_true", help="只显示当前名单")
    a = ap.parse_args(argv)

    bl = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else []
    existing = {d["code"] for d in bl}

    if a.show or not a.codes:
        print(f"当前名单 {len(bl)} 只:")
        by_idx: dict[str, list] = {}
        for d in bl:
            by_idx.setdefault(d["index"], []).append(d)
        for idx in sorted(by_idx, key=lambda k: -sum(x["amount"] for x in by_idx[k])):
            items = sorted(by_idx[idx], key=lambda x: -x["amount"])
            print(f"  {idx:<10} {len(items)}只  合计{sum(x['amount'] for x in items)/1e8:8.2f}亿")
            for d in items:
                print(f"      {d['code']}  {d['name']:<22} {d['amount']/1e8:7.2f}亿")
        return 0

    # 补充：取实时行情 + 判定指数
    new_codes = [c for c in a.codes if c not in existing]
    if not new_codes:
        print("这些代码已在名单里，无需补充")
        return 0

    print(f"补充 {len(new_codes)} 只：{new_codes}")
    rows = ef.fetch_etfs(new_codes)
    added = 0
    for r in rows:
        idx = ef.classify_broad(r.name)
        if not idx:
            print(f"  ✗ {r.code} {r.name} 未通过宽基判定，跳过")
            continue
        if r.amount < MIN_AMOUNT:
            print(f"  ✗ {r.code} {r.name} 成交额 {r.amount/1e8:.2f}亿 < 下限，跳过")
            continue
        bl.append({"code": r.code, "name": r.name, "index": idx,
                   "amount": round(r.amount, 0)})
        print(f"  ✓ {r.code} {r.name} → {idx}  成交额 {r.amount/1e8:.2f}亿")
        added += 1

    # 按指数重新裁剪到 PER_INDEX
    by_idx: dict[str, list] = {}
    for d in bl:
        by_idx.setdefault(d["index"], []).append(d)
    trimmed = []
    for idx, items in by_idx.items():
        items.sort(key=lambda x: -x["amount"])
        keep = items[:PER_INDEX]
        if len(items) > PER_INDEX:
            print(f"  {idx}: {len(items)}只 → 保留{len(keep)}只（剔除 {[i['code'] for i in items[PER_INDEX:]]}）")
        trimmed.extend(keep)
    trimmed.sort(key=lambda d: d["index"])

    OUT.write_text(json.dumps(trimmed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n名单 {len(bl)} → {len(trimmed)} 只，已写入 {OUT}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main(sys.argv[1:]))
