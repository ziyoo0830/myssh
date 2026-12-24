#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ETF 主力资金监控 —— 报告生成（单文件 HTML，自带样式，离线可看）。

只展示纯宽基 ETF：按指数汇总 + 明细排行 + 分钟资金曲线。

用法：
  python report.py               # 读 data/latest.json + signals.jsonl，生成 data/report.html
  python report.py --open        # 生成后用浏览器打开
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import subprocess
import sys
from pathlib import Path

import etf_flow as ef

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"

KIND_TAG = {"inflow": "主力买入", "accel": "加速流入", "jump": "跳增",
            "streak": "持续流入", "ratio": "高占比"}
SESSION_CN = {"pre": "盘前", "auction": "集合竞价", "open": "交易中", "lunch": "午间休市",
              "close": "收盘竞价", "after": "已收盘", "closed": "非交易日"}


def yi(v: float, digits: int = 2) -> str:
    return f"{v / 1e8:+.{digits}f}"


def load() -> tuple[dict, list[dict], dict]:
    latest = {}
    p = DATA_DIR / "latest.json"
    if p.exists():
        latest = json.loads(p.read_text(encoding="utf-8"))
    sigs = []
    sp = DATA_DIR / "signals.jsonl"
    if sp.exists():
        for line in sp.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line:
                try:
                    sigs.append(json.loads(line))
                except json.JSONDecodeError:
                    pass
    state = ef.read_state()
    return latest, sigs, state


def esc(s) -> str:
    return html.escape(str(s))


def svg_curves(curves: dict, width: int = 1080, height: int = 300) -> str:
    """多只代表 ETF 的当日主力资金累计曲线（单位：亿）。"""
    if not curves:
        return "<p class='muted'>暂无分钟数据（非交易时段或尚未抓取）</p>"
    pad_l, pad_r, pad_t, pad_b = 56, 16, 16, 26
    all_pts = [p for pts in curves.values() for p in pts]
    if not all_pts:
        return "<p class='muted'>暂无分钟数据</p>"
    xs = sorted({p["t"] for p in all_pts})
    ymin = min(p["main"] for p in all_pts)
    ymax = max(p["main"] for p in all_pts)
    if ymax == ymin:
        ymax, ymin = ymax + 1, ymin - 1
    span = ymax - ymin
    ymax += span * 0.08
    ymin -= span * 0.08
    span = ymax - ymin

    def X(t: str) -> float:
        i = xs.index(t) if t in xs else 0
        return pad_l + (width - pad_l - pad_r) * (i / max(1, len(xs) - 1))

    def Y(v: float) -> float:
        return pad_t + (height - pad_t - pad_b) * (1 - (v - ymin) / span)

    colors = ["#d9534f", "#2f7fd1", "#2f9e6e", "#c98a1b", "#8a5fc0",
              "#3aa6b9", "#c0578a", "#7a8b3a", "#b5651d", "#5b6ee1"]
    parts = [f"<svg viewBox='0 0 {width} {height}' class='chart' role='img'>"]
    for k in range(5):
        v = ymin + span * k / 4
        y = Y(v)
        cls = "zero" if abs(v) < span * 0.02 else "grid"
        parts.append(f"<line x1='{pad_l}' y1='{y:.1f}' x2='{width - pad_r}' y2='{y:.1f}' class='{cls}'/>")
        parts.append(f"<text x='{pad_l - 6}' y='{y + 4:.1f}' class='axis' text-anchor='end'>{v:+.1f}</text>")
    for i, t in enumerate(xs):
        if i % max(1, len(xs) // 8) == 0 or i == len(xs) - 1:
            parts.append(f"<text x='{X(t):.1f}' y='{height - 8}' class='axis' text-anchor='middle'>{esc(t)}</text>")
    legend = []
    for i, (code, pts) in enumerate(curves.items()):
        c = colors[i % len(colors)]
        d = " ".join(f"{X(p['t']):.1f},{Y(p['main']):.1f}" for p in pts)
        parts.append(f"<polyline points='{d}' fill='none' stroke='{c}' stroke-width='2'/>")
        label = pts[0].get("index") or code
        last = pts[-1]["main"] if pts else 0
        legend.append(f"<span class='lg'><i style='background:{c}'></i>{esc(label)}"
                      f"<b class='{'pos' if last > 0 else 'neg'}'>{last:+.2f}</b></span>")
    parts.append("</svg>")
    return ("<div class='legend'>" + "".join(legend) + "</div>" + "".join(parts) +
            "<div class='muted small'>纵轴：当日主力资金累计净流入（亿元）。"
            "每个指数取成交额最大的一只代表。</div>")


def table_index(by_index: list[dict]) -> str:
    """按指数汇总表。"""
    if not by_index:
        return "<p class='muted'>暂无数据</p>"
    body = []
    for i, g in enumerate(by_index, 1):
        main = g.get("main", 0)
        amt = g.get("amount", 0)
        cls = "pos" if main > 0 else ("neg" if main < 0 else "")
        ratio = (main / amt * 100) if amt else 0
        pct = g.get("pct", 0)
        body.append(
            f"<tr><td class='rank'>{i}</td>"
            f"<td><b>{esc(g.get('index'))}</b><br>"
            f"<span class='muted small'>{g.get('count', 0)} 只 ETF 合计</span></td>"
            f"<td class='num {'up' if pct > 0 else 'down'}'>{pct:+.2f}%</td>"
            f"<td class='num {cls}'><b>{yi(main)}</b> 亿</td>"
            f"<td class='num'>{ratio:.2f}%</td>"
            f"<td class='num'>{amt / 1e8:.2f} 亿</td></tr>")
    return ("<table><thead><tr><th>#</th><th>指数</th><th>涨跌幅</th>"
            "<th>主力净流入（合计）</th><th>占成交额</th><th>成交额</th></tr></thead>"
            f"<tbody>{''.join(body)}</tbody></table>")


def table(rows: list[dict], title: str) -> str:
    """明细表（含指数列）。"""
    if not rows:
        return f"<h2>{esc(title)}</h2><p class='muted'>暂无数据</p>"
    body = []
    for i, r in enumerate(rows, 1):
        main = r.get("main", 0)
        ratio = r.get("net_ratio", 0)
        cls = "pos" if main > 0 else ("neg" if main < 0 else "")
        body.append(
            f"<tr><td class='rank'>{i}</td><td><b>{esc(r.get('code'))}</b><br>"
            f"<span class='muted small'>{esc(r.get('name'))}</span></td>"
            f"<td class='muted'>{esc(r.get('index') or '-')}</td>"
            f"<td class='num {'up' if r.get('pct', 0) > 0 else 'down'}'>{r.get('pct', 0):+.2f}%</td>"
            f"<td class='num {cls}'><b>{yi(main)}</b> 亿</td>"
            f"<td class='num'>{ratio:.2f}%</td>"
            f"<td class='num'>{r.get('amount_yi', 0):.2f} 亿</td></tr>")
    return (f"<h2>{esc(title)}</h2><table><thead><tr><th>#</th><th>ETF</th><th>指数</th>"
            f"<th>涨跌幅</th><th>主力净流入</th><th>净流入/成交额</th><th>成交额</th></tr></thead>"
            f"<tbody>{''.join(body)}</tbody></table>")


def build_html(latest: dict, sigs: list[dict], state: dict | None = None) -> str:
    ts = latest.get("ts") or dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    session = SESSION_CN.get(latest.get("session", ""), latest.get("session", ""))
    by_index = latest.get("by_index", [])
    rank_in = latest.get("rank_in", [])
    rank_out = latest.get("rank_out", [])
    curves = latest.get("curves", {})

    net_all = sum(g.get("main", 0) for g in by_index)
    inflow_idx = [g for g in by_index if g.get("main", 0) > 0]
    outflow_idx = [g for g in by_index if g.get("main", 0) < 0]
    st = state or {}
    if st.get("running"):
        mon_txt = f"运行中（PID {st.get('pid')}）"
    elif st.get("stale"):
        mon_txt = "未运行（数据为上次抓取）"
    else:
        mon_txt = "未运行"
    kpi = [
        ("更新时间", ts),
        ("市场状态", session),
        ("监控进程", mon_txt),
        ("宽基整体主力净额", f"{net_all / 1e8:+.2f} 亿"),
        ("净流入 / 净流出指数", f"{len(inflow_idx)} / {len(outflow_idx)} 个"),
    ]
    kpi_html = "".join(f"<div class='kpi'><div class='k'>{esc(k)}</div><div class='v'>{esc(v)}</div></div>"
                       for k, v in kpi)

    sig_rows = []
    for s in reversed(sigs[-60:]):
        tag = KIND_TAG.get(s.get("kind"), s.get("kind"))
        sig_rows.append(f"<tr><td class='muted'>{esc(s.get('ts', '')[11:19])}</td>"
                        f"<td><span class='tag tag-{esc(s.get('kind'))}'>{esc(tag)}</span></td>"
                        f"<td><b>{esc(s.get('code'))}</b> {esc(s.get('name'))}</td>"
                        f"<td>{esc(s.get('message'))}</td></tr>")
    sig_html = ("<table><thead><tr><th>时间</th><th>类型</th><th>ETF</th><th>说明</th></tr></thead>"
                f"<tbody>{''.join(sig_rows)}</tbody></table>") if sig_rows else \
               "<p class='muted'>今天还没有信号。盘中主力净买入超过门槛时会自动记录。</p>"

    css = """
    :root{--bg:#0f1216;--panel:#161b22;--line:#262d36;--tx:#d8dee6;--muted:#8b949e;
          --red:#e5534b;--green:#3fb950;--accent:#58a6ff}
    *{box-sizing:border-box}
    body{margin:0;background:var(--bg);color:var(--tx);
         font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;font-size:14px}
    .wrap{max-width:1080px;margin:0 auto;padding:28px 22px 60px}
    h1{font-size:22px;margin:0 0 4px}
    h2{font-size:16px;margin:30px 0 10px;padding-bottom:8px;border-bottom:1px solid var(--line)}
    .sub{color:var(--muted);font-size:12px;margin-bottom:18px;line-height:1.7}
    .kpis{display:flex;gap:12px;flex-wrap:wrap}
    .kpi{flex:1 1 170px;background:var(--panel);border:1px solid var(--line);
         border-radius:10px;padding:12px 14px}
    .kpi .k{color:var(--muted);font-size:12px}
    .kpi .v{font-size:18px;font-weight:600;margin-top:6px;font-variant-numeric:tabular-nums}
    table{width:100%;border-collapse:collapse;background:var(--panel);
          border:1px solid var(--line);border-radius:10px;overflow:hidden}
    th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line)}
    th{color:var(--muted);font-weight:500;font-size:12px;background:#12171d}
    tr:last-child td{border-bottom:none}
    td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
    td.rank{color:var(--muted);width:36px}
    .pos{color:var(--red)}.neg{color:var(--green)}
    .up{color:var(--red)}.down{color:var(--green)}
    .muted{color:var(--muted)}.small{font-size:12px}
    .tag{display:inline-block;padding:2px 8px;border-radius:20px;font-size:12px;
         background:#22303f;color:var(--accent);white-space:nowrap}
    .tag-inflow{background:#3a1d1d;color:#ff7b72}
    .tag-accel{background:#1d2a3a;color:#79c0ff}
    .tag-jump{background:#2c2338;color:#d2a8ff}
    .chart{width:100%;height:auto;background:var(--panel);border:1px solid var(--line);border-radius:10px}
    .chart .grid{stroke:#222a33;stroke-width:1}
    .chart .zero{stroke:#3d4653;stroke-width:1;stroke-dasharray:4 4}
    .chart .axis{fill:#8b949e;font-size:11px}
    .legend{display:flex;gap:14px;flex-wrap:wrap;margin:10px 0 4px;font-size:12px}
    .legend .lg{display:flex;align-items:center;gap:6px;color:var(--muted)}
    .legend .lg b{font-weight:500}
    .legend i{width:10px;height:10px;border-radius:2px;display:inline-block}
    footer{margin-top:36px;color:var(--muted);font-size:12px;line-height:1.8;
           border-top:1px solid var(--line);padding-top:14px}
    """
    return f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>宽基 ETF 主力资金监控 · {esc(ts)}</title><style>{css}</style></head>
<body><div class="wrap">
<h1>宽基 ETF 主力资金监控</h1>
<div class="sub">只统计纯宽基指数（沪深300、中证500/1000/2000、A500、创业板、科创50/100/200 等），
已剔除红利、价值、增强、行业等策略变种。数据源：东方财富资金流，主力 = 超大单 + 大单。</div>
<div class="kpis">{kpi_html}</div>
<h2>各宽基指数当日主力资金曲线</h2>
{svg_curves(curves)}
<h2>按指数汇总（同指数多只 ETF 合计）</h2>
{table_index(by_index)}
{table(rank_in[:15], "宽基明细：主力净流入前 15")}
{table(rank_out[:10], "宽基明细：主力净流出前 10")}
<h2>今日信号</h2>
{sig_html}
<footer>
口径：主力净流入 = 超大单（≥100万）+ 大单（20万~100万）净额；净流入/成交额 越高说明大单参与度越高。<br>
门槛：主力净流入 ≥ 3000 万 且 占成交额 ≥ 5% 且 成交额 ≥ 5000 万；加速 = 5 分钟内再流入 ≥ 3000 万。<br>
宽基名单来自 <code>data/broad_etfs.json</code>（由 <code>build_broad_list.py</code> 生成，可随时刷新）。<br>
生成于 {esc(dt.datetime.now().strftime('%Y-%m-%d %H:%M:%S'))}。
</footer></div></body></html>"""


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="生成宽基 ETF 主力资金报告")
    ap.add_argument("--open", action="store_true", help="生成后用浏览器打开")
    a = ap.parse_args(argv)
    latest, sigs, state = load()
    out = DATA_DIR / "report.html"
    out.write_text(build_html(latest, sigs, state), encoding="utf-8")
    print(f"报告已生成：{out}")
    if state.get("stale"):
        print("注意：监控进程未运行，报告显示的是上次抓取的数据。")
    if a.open:
        subprocess.Popen(["cmd", "/c", "start", "", str(out)])
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main(sys.argv[1:]))
