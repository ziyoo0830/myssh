#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""反向审计 v2：多日序列相关性，精确定位「真被漏掉的宽基」。

单日涨跌幅相近可能是巧合（行业 ETF 和宽基同涨同跌）。改用多日序列：
  用 ETF 历史日线涨跌幅 vs 指数历史日线涨跌幅，算相关系数。
  相关系数 > 0.98 且日均偏离 < 0.15% 才算「同一指数」。

历史日线用东财 kline 接口。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import etf_flow as ef

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"

INDEX_SECID = {
    "沪深300": "1.000300", "中证A500": "1.000510", "中证A50": "1.000903",
    "上证50": "1.000016", "中证500": "1.000905", "中证1000": "1.000852",
    "中证2000": "2.932000", "创业板": "0.399006", "科创50": "1.000688",
    "科创100": "1.000698", "科创200": "1.000699", "深证100": "0.399330",
    "国证2000": "0.399303",
}
NDAY = 60


def _get_hist(path: str, params: dict) -> dict:
    """日线接口在 push2his 主机上。"""
    import urllib.parse
    import urllib.request
    import time as _t
    qs = urllib.parse.urlencode(params, safe=",:")
    url = f"http://push2his.eastmoney.com{path}?{qs}"
    last = None
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers=ef.HEADERS)
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw = resp.read().decode("utf-8", "replace")
            return json.loads(raw)
        except Exception as e:
            last = e
            _t.sleep(1.5 * (i + 1))
    raise RuntimeError(f"日线接口失败：{last}")


def kline_pct(secid: str, n: int = NDAY) -> dict[str, float]:
    """取日线收盘涨跌幅序列：{日期: 涨跌幅%}。

    注意：东财 kline 接口不接受 lmt 参数（会返回 rc=102），必须用 beg/end。
    """
    import datetime as _dt
    end = _dt.date.today()
    beg = end - _dt.timedelta(days=int(n * 1.8))  # 留足节假日余量
    js = _get_hist("/api/qt/stock/kline/get", {
        "secid": secid, "klt": 101, "fqt": 1,
        "beg": beg.strftime("%Y%m%d"), "end": end.strftime("%Y%m%d"),
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
    })
    out = {}
    for line in ((js.get("data") or {}).get("klines") or []):
        p = line.split(",")
        if len(p) >= 9:
            try:
                out[p[0]] = float(p[8])   # f59 = 涨跌幅
            except ValueError:
                pass
    return out


def corr(a: list[float], b: list[float]) -> float:
    n = len(a)
    if n < 10:
        return 0.0
    ma, mb = sum(a) / n, sum(b) / n
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((x - mb) ** 2 for x in b)
    if va == 0 or vb == 0:
        return 0.0
    cov = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    return cov / (va ** 0.5 * vb ** 0.5)


def main() -> int:
    bl = json.loads((DATA / "broad_etfs.json").read_text(encoding="utf-8"))
    listed = {d["code"] for d in bl}

    print(f"取 {len(INDEX_SECID)} 个指数近 {NDAY} 日涨跌幅…")
    idx_hist = {}
    for name, sec in INDEX_SECID.items():
        try:
            h = kline_pct(sec)
            if h:
                idx_hist[name] = h
                print(f"  {name}: {len(h)} 天")
        except Exception as e:
            print(f"  {name}: 失败 {e}")

    # 候选：名单内的 + 名单外的一批常见 ETF（不依赖 clist，避免限流）
    cands = []
    bl_codes = [d["code"] for d in bl]
    print(f"\n拉名单内 {len(bl_codes)} 只行情…")
    try:
        cands.extend(ef.fetch_etfs(bl_codes))
    except Exception as e:
        print(f"  名单内拉取失败: {e}")

    # 名单外候选：手动列一批高成交额/可能被漏的 ETF 代码
    # （宽基变种 + 常见行业，用于验证「没有宽基被误排除」）
    extra_codes = [
        # 更多宽基变体，检查是否被误排除
        "510310", "510330", "515390", "510360", "159919", "159925", "159300",
        "510500", "512500", "510580", "510510", "561350", "159922",
        "159845", "560010", "159629", "159633", "560110",
        "563300", "159531", "562660", "159532",
        "563360", "159338", "159352", "159361", "512050", "159351",
        "159595", "159601", "560050", "159593", "563080",
        "510050", "510100", "510950",
        "159915", "159952", "159949", "159957", "159977", "159205",
        "588000", "588080", "588060", "588050", "588870", "588090",
        "588220", "588800", "588030", "588190", "588120",
        "588230", "588270", "588240",
        "159901", "159576", "159212",
        "159628", "159543", "159907",
        "510880", "512480", "518880", "513100", "512760", "159995",
    ]
    extra_codes = [c for c in dict.fromkeys(extra_codes) if c not in {r.code for r in cands}]
    if extra_codes:
        print(f"拉名单外候选 {len(extra_codes)} 只…")
        try:
            cands.extend(ef.fetch_etfs(extra_codes))
        except Exception as e:
            print(f"  额外候选失败: {e}")

    print(f"\n审计 {len(cands)} 只（名单内 {len([r for r in cands if r.code in listed])} 只）…\n")

    missed, wrong = [], []
    done = 0
    for r in cands:
        done += 1
        try:
            h = kline_pct(ef.secid(r.code))
        except Exception as e:
            print(f"  [{done}/{len(cands)}] {r.code} 历史失败: {e}")
            continue
        if len(h) < 20:
            continue
        if done % 10 == 0:
            print(f"  进度 {done}/{len(cands)}")
        best = None
        for name, ih in idx_hist.items():
            days = sorted(set(h) & set(ih))
            if len(days) < 20:
                continue
            a = [h[d] for d in days]
            b = [ih[d] for d in days]
            c = corr(a, b)
            dev = sum(abs(x - y) for x, y in zip(a, b)) / len(a)
            if best is None or c > best[1]:
                best = (name, c, dev, len(days))
        if not best:
            continue
        name, c, dev, nd = best
        is_listed = r.code in listed
        declared = next((d["index"] for d in bl if d["code"] == r.code), None)
        if c >= 0.98 and dev <= 0.15:
            if not is_listed:
                missed.append((r.code, r.name, name, c, dev, nd, r.amount / 1e8))
            elif declared != name:
                wrong.append((r.code, r.name, declared, name, c, dev))

    print("=== 漏报：高相关但未纳入名单 ===")
    if not missed:
        print("  无")
    for c_, n_, ix, c, dev, nd, amt in sorted(missed, key=lambda x: -x[6]):
        print(f"  {c_}  {n_:<24} 实为 {ix:<8} 相关={c:.4f} 日均偏离={dev:.3f}% "
              f"{nd}天 成交额={amt:.2f}亿")

    print("\n=== 错标：已纳入但最匹配的不是声明的指数 ===")
    if not wrong:
        print("  无")
    for c_, n_, dec, best, c, dev in wrong:
        print(f"  {c_}  {n_:<24} 声明={dec:<8} 实为={best:<8} 相关={c:.4f} 偏离={dev:.3f}%")

    (DATA / "audit_result.json").write_text(json.dumps(
        {"missed": missed, "wrong": wrong, "audited": len(cands)},
        ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n结果已存 data/audit_result.json")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
