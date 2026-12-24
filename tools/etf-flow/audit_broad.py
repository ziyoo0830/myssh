#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""宽基名单审计：用「ETF 涨跌幅 vs 指数涨跌幅」交叉验证分类是否正确。

思路：如果 510300 真是沪深300 ETF，它当日涨跌幅必须紧贴沪深300 指数。
用涨跌幅偏离度做独立校验，不依赖任何名称规则。

用法：python audit_broad.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import etf_flow as ef

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"

# 指数代码 -> 东财 secid（1=沪市，0=深市；指数另有 1.000300 等）
INDEX_SECID = {
    "沪深300": "1.000300",
    "中证A500": "1.000510",
    "中证A50": "1.000903",
    "上证50": "1.000016",
    "中证500": "1.000905",
    "中证1000": "1.000852",
    # 中证2000 用 2. 前缀（中证指数公司板块，区别于 1./0. 的沪深两市）
    "中证2000": "2.932000",
    "创业板": "0.399006",
    "科创50": "1.000688",
    "科创100": "1.000698",
    "科创200": "1.000699",
    "深证100": "0.399330",
    "国证2000": "0.399303",
}


def fetch_index_pct(secids: list[str]) -> dict[str, float]:
    """批量取指数涨跌幅。"""
    out = {}
    for i in range(0, len(secids), 60):
        chunk = secids[i:i + 60]
        js = ef._get("/api/qt/ulist.np/get", {
            "fltt": 2, "invt": 2, "secids": ",".join(chunk),
            "fields": "f12,f14,f3",
        })
        for r in ((js.get("data") or {}).get("diff") or []):
            out[str(r.get("f12"))] = ef._num(r.get("f3"))
    return out


def main() -> int:
    bl = json.loads((DATA / "broad_etfs.json").read_text(encoding="utf-8"))
    codes = [d["code"] for d in bl]
    print(f"名单 {len(codes)} 只，开始审计…\n")

    # 1) ETF 当前行情
    rows = ef.fetch_etfs(codes)
    by_code = {r.code: r for r in rows}
    missing = [c for c in codes if c not in by_code]
    print(f"接口返回 {len(rows)} 只，缺失 {len(missing)} 只: {missing or '无'}")

    # 2) 指数行情
    idx_pct = fetch_index_pct(list(INDEX_SECID.values()))
    name_by_secid = {v: k for k, v in INDEX_SECID.items()}

    # 3) 逐只对比
    print(f"\n{'代码':<8}{'ETF 名称':<22}{'分类':<10}{'ETF涨跌':>9}{'指数涨跌':>9}{'偏离':>8}  判定")
    bad, unknown_idx = [], []
    for d in bl:
        r = by_code.get(d["code"])
        if not r:
            continue
        sec = INDEX_SECID.get(d["index"])
        if not sec:
            unknown_idx.append(d["index"])
            continue
        ipct = idx_pct.get(sec.split(".")[1], None)
        if ipct is None:
            print(f"{d['code']:<8}{d['name']:<22}{d['index']:<10}{r.pct:>9.2f}{'—':>9}{'—':>8}  指数取不到")
            continue
        diff = abs(r.pct - ipct)
        flag = "OK" if diff <= 0.6 else ("偏离大" if diff <= 1.5 else "★不符")
        if diff > 1.5:
            bad.append((d["code"], d["name"], d["index"], r.pct, ipct, diff))
        print(f"{d['code']:<8}{d['name']:<22}{d['index']:<10}{r.pct:>9.2f}{ipct:>9.2f}{diff:>8.2f}  {flag}")

    print(f"\n=== 结论 ===")
    print(f"审计 {len(rows)} 只，涨跌幅偏离 > 1.5% 的: {len(bad)} 只")
    for c, n, ix, ep, ip, df in bad:
        print(f"  ★ {c} {n}  分类={ix}  ETF={ep:.2f}% 指数={ip:.2f}% 偏离={df:.2f}%")
    if unknown_idx:
        print(f"  未知指数（无对照）: {sorted(set(unknown_idx))}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
