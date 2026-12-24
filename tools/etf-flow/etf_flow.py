#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ETF 主力资金监控 —— 数据层（东方财富资金流接口）。

口径（与东方财富「数据中心 / 资金流向」页面一致）：
  f62   主力净流入（元） = 超大单 + 大单
  f66   超大单净流入
  f72   大单净流入
  f78   中单净流入
  f84   小单净流入
  f184  主力净流入占比（占当日成交额 %）
  f267  5日主力净流入
  f268  5日主力净流入占比
  f5/f6 成交量(手) / 成交额(元)
  单位：元，正为净流入，负为净流出。

东方财富的 push2 接口对 https 支持不稳定（curl TLS 握手失败），因此默认走 http。
若在支持 https 的环境里，把 BASE 改成 https://push2.eastmoney.com 即可。
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Iterable

BASE = "http://push2.eastmoney.com"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
HEADERS = {"User-Agent": UA, "Referer": "http://quote.eastmoney.com/", "Accept": "*/*"}

# 全市场 ETF：沪市 ETF 板 + 深市 ETF 板（约 1400 只）
FS_ALL_ETF = "b:MK0021,b:MK0022"
LIST_FIELDS = "f12,f14,f2,f3,f5,f6,f8,f10,f62,f184,f66,f72,f78,f84,f267,f268"

# ---------------------------------------------------------------- 宽基口径
# 东财接口不返回 ETF 的指数分类字段（f100~f105 实测全为 "-"），只能按名称判定。
# 判定 = 命中指数关键词 - 命中策略/行业词，两步都不能省：
#   沪深300红利 / 沪深300价值 / 沪深300增强   → 策略指数，剔除
#   创业板新能源 / 创业板人工智能 / 创业板算力 → 行业指数，剔除
BROAD_INDEXES: list[tuple[str, str]] = [
    # (指数名, 名称正则)。顺序重要：A500 必须在 A50 之前，
    # 且 A50 用负向断言排除 A500（"中证A50" 是 "中证A500" 的前缀）。
    ("沪深300", r"沪深300"),
    ("中证A500", r"中证A500|A500ETF"),
    ("中证A50", r"中证A50(?!0)|A50ETF"),
    ("上证50", r"上证50"),
    ("中证500", r"中证500"),
    ("中证1000", r"中证1000"),
    ("中证2000", r"中证2000"),
    ("创业板", r"创业板"),
    ("科创50", r"科创50"),
    ("科创100", r"科创100"),
    ("科创200", r"科创200"),
    ("深证100", r"深证100|深100ETF"),
    ("国证2000", r"国证2000"),
]

# 策略 / 风格变种：不是纯市值宽基
_BROAD_STRATEGY = (
    r"增强|红利|低波|波动|价值|成长|现金流|质量|动量|等权|ESG|碳中和|"
    r"国企|央企|龙头|精选|优选|均衡|配置|策略|基金|主题|综合|综指"
)
# 行业 / 主题变种
_BROAD_INDUSTRY = (
    r"新能源|半导体|芯片|医药|医疗|消费|白酒|食品|银行|证券|券商|保险|地产|房地产|"
    r"军工|国防|科技|人工智能|算力|云计算|大数据|通信|5G|电子|计算机|传媒|游戏|"
    r"机器人|智能|汽车|新能源车|光伏|储能|风电|有色|煤炭|钢铁|化工|建材|石油|"
    r"黄金|农业|养殖|稀土|电力|公用|环保|旅游|教育|家电|纺织|造纸|机械|航空|"
    r"物流|港口|基建|一带一路|港股|恒生|恒指|纳指|标普|道琼斯|德国|法国|"
    r"日经|亚太|新兴|全球|海外|QDII|美元债|国债|政金债|信用债|转债|货币|"
    r"短融|地方债|城投债|能源|资源|上游|下游|低碳|绿色|金融科技"
)
_BROAD_EXCLUDE = re.compile(_BROAD_STRATEGY + "|" + _BROAD_INDUSTRY)


def classify_broad(name: str) -> str | None:
    """按 ETF 名称判定所属宽基指数；不是纯宽基则返回 None。"""
    if not name:
        return None
    if _BROAD_EXCLUDE.search(name):
        return None
    for label, pat in BROAD_INDEXES:
        if re.search(pat, name):
            return label
    return None


# ---------------------------------------------------------------- 时间 / 时段
def now_cn() -> dt.datetime:
    return dt.datetime.now()


def is_trading_day(d: dt.date | None = None) -> bool:
    """周一到周五视为交易日；节假日需要人工确认（可用 --force 绕过）。"""
    d = d or now_cn().date()
    return d.weekday() < 5


def session_state(t: dt.datetime | None = None) -> str:
    """返回 pre / open / lunch / close / after / closed。"""
    t = t or now_cn()
    if not is_trading_day(t.date()):
        return "closed"
    hm = t.hour * 60 + t.minute
    if hm < 9 * 60 + 15:
        return "pre"
    if hm < 9 * 60 + 30:
        return "auction"  # 集合竞价，资金流尚未有效
    if hm < 11 * 60 + 30:
        return "open"
    if hm < 13 * 60:
        return "lunch"
    if hm < 15 * 60:
        return "open"
    if hm < 15 * 60 + 30:
        return "close"
    return "after"


def in_trading_hours(t: dt.datetime | None = None) -> bool:
    return session_state(t) == "open"


def ts(t: dt.datetime | None = None) -> str:
    return (t or now_cn()).strftime("%Y-%m-%d %H:%M:%S")


# ---------------------------------------------------------------- HTTP
def _get(path: str, params: dict, retries: int = 3, timeout: int = 15,
         fail_fast: bool = False) -> dict:
    """请求东财接口。

    fail_fast=True 时只试一次、不重试、不退避——用于分钟线这类「可选增强」数据：
    接口被限流时若逐只重试，52 只累计会拖到十几分钟，整轮扫描卡死。
    分钟线拿不到就跳过，主流程用快照数据照常出信号。
    """
    qs = urllib.parse.urlencode(params, safe=",:")
    url = f"{BASE}{path}?{qs}"
    tries = 1 if fail_fast else retries
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", "replace")
            if not raw.strip():
                raise ValueError("empty response")
            return json.loads(raw)
        except (urllib.error.URLError, urllib.error.HTTPError, ValueError,
                TimeoutError, ConnectionError, OSError) as e:
            last = e
            if fail_fast:
                break
            # 限流时退避更久：1.5s → 6s → 13.5s
            time.sleep(1.5 * (i + 1) ** 2)
    raise RuntimeError(f"东方财富接口请求失败（{path}）：{last}")


def secid(code: str) -> str:
    """东财 secid：沪市前缀 1，深市前缀 0。"""
    c = code.strip()
    return ("1." if c[0] in "56" else "0.") + c


# ---------------------------------------------------------------- 数据结构
@dataclass
class EtfFlow:
    code: str
    name: str
    price: float
    pct: float          # 涨跌幅 %
    amount: float       # 成交额（元）
    turnover: float     # 换手率 %
    main: float         # 主力净流入（元）
    main_pct: float     # 主力净流入占比 %
    xl: float           # 超大单
    lg: float           # 大单
    md: float           # 中单
    sm: float           # 小单
    main5: float = 0.0  # 5日主力净流入
    main5_pct: float = 0.0
    index: str | None = None  # 所属宽基指数（仅宽基 ETF 有值）

    @property
    def net_ratio(self) -> float:
        """主力净流入 / 成交额（%）。比 f184 更稳，避免超小成交额的百分比失真。"""
        return (self.main / self.amount * 100) if self.amount else 0.0

    @property
    def amount_yi(self) -> float:
        return self.amount / 1e8

    @property
    def main_yi(self) -> float:
        return self.main / 1e8

    @property
    def is_broad(self) -> bool:
        return self.index is not None


@dataclass
class MinutePoint:
    t: str              # "2026-12-22 10:01"
    main: float
    main_pct: float
    xl: float
    lg: float
    md: float
    sm: float


@dataclass
class Signal:
    code: str
    name: str
    kind: str           # inflow / accel / streak / ratio / jump
    level: str          # info / warn
    message: str
    value: float
    extra: dict = field(default_factory=dict)


# ---------------------------------------------------------------- 抓取
def _num(v) -> float:
    if v is None or v == "-" or v == "":
        return 0.0
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _parse_row(r: dict) -> EtfFlow:
    name = str(r.get("f14", ""))
    return EtfFlow(
        code=str(r.get("f12", "")),
        name=name,
        price=_num(r.get("f2")),
        pct=_num(r.get("f3")),
        amount=_num(r.get("f6")),
        turnover=_num(r.get("f8")),
        main=_num(r.get("f62")),
        main_pct=_num(r.get("f184")),
        xl=_num(r.get("f66")),
        lg=_num(r.get("f72")),
        md=_num(r.get("f78")),
        sm=_num(r.get("f84")),
        main5=_num(r.get("f267")),
        main5_pct=_num(r.get("f268")),
        index=classify_broad(name),
    )


def fetch_ranking(page_size: int = 5000, fid: str = "f62", pages: int = 1) -> list[EtfFlow]:
    """全市场 ETF 按资金流排序（fid=f62 按主力净流入，f267 按 5 日）。"""
    out: list[EtfFlow] = []
    for pn in range(1, pages + 1):
        js = _get("/api/qt/clist/get", {
            "pn": pn, "pz": page_size, "po": 1, "np": 1, "fltt": 2, "invt": 2,
            "fid": fid, "fs": FS_ALL_ETF, "fields": LIST_FIELDS,
        })
        diff = ((js.get("data") or {}).get("diff") or [])
        if not diff:
            break
        out.extend(_parse_row(r) for r in diff)
        if len(diff) < page_size:
            break
    return out


def fetch_etfs(codes: Iterable[str]) -> list[EtfFlow]:
    """按代码列表批量查询（一次请求最多约 100 个）。"""
    codes = [c.strip() for c in codes if c.strip()]
    out: list[EtfFlow] = []
    for i in range(0, len(codes), 80):
        chunk = codes[i:i + 80]
        js = _get("/api/qt/ulist.np/get", {
            "fltt": 2, "invt": 2, "secids": ",".join(secid(c) for c in chunk),
            "fields": LIST_FIELDS,
        })
        diff = ((js.get("data") or {}).get("diff") or [])
        out.extend(_parse_row(r) for r in diff)
    return out


def fetch_ranking(top: int = 20, direction: str = "in",
                  broad_only: bool = False) -> list[EtfFlow]:
    """全市场 ETF 主力净流入排行（direction=in 流入榜，out 流出榜）。

    broad_only=True 时只保留纯宽基 ETF（按名称口径判定），
    因为混合排序后再截断会漏掉成交额较小的宽基。
    """
    fid = "f62" if direction == "in" else "f62"
    po = 1 if direction == "in" else 0
    if not broad_only:
        js = _get("/api/qt/clist/get", {
            "pn": 1, "pz": max(1, min(top, 100)), "po": po,
            "np": 1, "fltt": 2, "invt": 2, "fid": fid,
            "fs": FS_ALL_ETF, "fields": LIST_FIELDS,
        })
        diff = ((js.get("data") or {}).get("diff") or [])
        return [_parse_row(r) for r in diff]

    # 宽基模式：读静态名单后批量查询，不翻页
    universe = fetch_broad_universe()
    universe.sort(key=lambda r: r.main, reverse=(direction == "in"))
    return universe[:top]


def fetch_broad_universe(max_pages: int = 6) -> list[EtfFlow]:
    """拉取纯宽基 ETF（按成交额降序）。

    优先读 data/broad_etfs.json 静态名单（build_broad_list.py 生成），
    这样每轮只发一次批量查询，不会翻页触发东财限流。
    名单缺失时退回动态扫描。
    """
    static = _load_broad_list()
    if static:
        codes = [d["code"] for d in static]
        rows = fetch_etfs(codes)
        # 用静态名单里的指数名覆盖（接口不返回分类）
        idx_map = {d["code"]: d.get("index") for d in static}
        for r in rows:
            r.index = idx_map.get(r.code) or r.index
        rows.sort(key=lambda r: r.amount, reverse=True)
        return rows

    # 回退：动态扫描（较慢，仅首次或名单损坏时用）
    out: list[EtfFlow] = []
    seen: set[str] = set()
    for pn in range(1, max_pages + 1):
        js = _get("/api/qt/clist/get", {
            "pn": pn, "pz": 100, "po": 1, "np": 1, "fltt": 2, "invt": 2,
            "fid": "f6", "fs": FS_ALL_ETF, "fields": LIST_FIELDS,
        })
        diff = ((js.get("data") or {}).get("diff") or [])
        if not diff:
            break
        for x in diff:
            r = _parse_row(x)
            if r.is_broad and r.code not in seen:
                seen.add(r.code)
                out.append(r)
        if len(diff) < 100:
            break
        time.sleep(0.4)
    out.sort(key=lambda r: r.amount, reverse=True)
    return out


_BROAD_LIST_CACHE: list[dict] | None = None


def _load_broad_list() -> list[dict]:
    """读取静态宽基名单（data/broad_etfs.json），进程内缓存。"""
    global _BROAD_LIST_CACHE
    if _BROAD_LIST_CACHE is not None:
        return _BROAD_LIST_CACHE
    path = Path(__file__).resolve().parent / "data" / "broad_etfs.json"
    if not path.exists():
        _BROAD_LIST_CACHE = []
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        _BROAD_LIST_CACHE = data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        _BROAD_LIST_CACHE = []
    return _BROAD_LIST_CACHE


# 分钟线接口的熔断状态：连续失败 N 次后，本轮剩余 ETF 直接跳过分钟线，
# 下一轮再试。避免接口限流时 52 只 × 重试 拖垮整轮扫描。
_MINUTES_FAILS = {"n": 0, "skip_until_round": -1, "last_round": 0}
_MINUTES_FAIL_LIMIT = 3


def reset_minutes_circuit() -> None:
    _MINUTES_FAILS["n"] = 0


def minutes_circuit_open(round_no: int) -> bool:
    """本轮是否应该跳过分钟线。"""
    if _MINUTES_FAILS["last_round"] != round_no:
        _MINUTES_FAILS["n"] = 0
        _MINUTES_FAILS["last_round"] = round_no
    return _MINUTES_FAILS["n"] >= _MINUTES_FAIL_LIMIT


def fetch_minutes(code: str, limit: int = 0, round_no: int = 0) -> list[MinutePoint]:
    """当日分钟级主力资金流（09:31–15:00，limit=0 表示全部）。

    限流熔断：连续失败 3 次后本轮不再请求，直接返回空列表。
    分钟线是「增强」数据（用于加速/持续信号），拿不到不影响主力买入/跳增判定。
    """
    if minutes_circuit_open(round_no):
        raise RuntimeError("分钟线接口本轮已熔断（连续失败），跳过")
    try:
        js = _get("/api/qt/stock/fflow/kline/get", {
            "lmt": limit, "klt": 1, "secid": secid(code),
            "fields1": "f1,f2,f3,f7", "fields2": "f51,f52,f53,f54,f55,f56",
        }, fail_fast=True)
    except RuntimeError:
        _MINUTES_FAILS["n"] += 1
        raise
    klines = ((js.get("data") or {}).get("klines") or [])
    pts: list[MinutePoint] = []
    for line in klines:
        p = line.split(",")
        if len(p) < 6:
            continue
        # 实测字段顺序：时间, 主力净流入, 小单, 中单, 大单, 超大单
        # （超大单 + 大单 == 主力净流入，小单 + 中单 == -主力净流入）
        pts.append(MinutePoint(t=p[0], main=_num(p[1]), sm=_num(p[2]), md=_num(p[3]),
                               lg=_num(p[4]), xl=_num(p[5]), main_pct=0.0))
    return pts


def fetch_daily(code: str, limit: int = 10) -> list[dict]:
    """历史日线资金流（东财只保留最近 N 日，且多为当日一条）。"""
    js = _get("/api/qt/stock/fflow/daykline/get", {
        "lmt": limit, "klt": 101, "secid": secid(code),
        "fields1": "f1,f2,f3,f7",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63",
    })
    out = []
    for line in ((js.get("data") or {}).get("klines") or []):
        p = line.split(",")
        if len(p) < 7:
            continue
        out.append({"date": p[0], "main": _num(p[1]), "xl": _num(p[2]), "lg": _num(p[3]),
                    "md": _num(p[4]), "sm": _num(p[5]), "main_pct": _num(p[6]),
                    "pct": _num(p[12]) if len(p) > 12 else 0.0})
    return out


# ---------------------------------------------------------------- 信号判定
def detect_signals(row: EtfFlow, prev: EtfFlow | None,
                   minutes: list[MinutePoint] | None = None,
                   cfg: dict | None = None) -> list[Signal]:
    """基于单只 ETF 的当前快照 + 上一轮快照 + 当日分钟线，生成异动信号。"""
    c = cfg or {}
    min_main = c.get("min_main", 3e7)          # 主力净流入绝对门槛：3000 万
    min_ratio = c.get("min_ratio", 5.0)        # 主力净流入 / 成交额 ≥ 5%
    min_amount = c.get("min_amount", 5e7)      # 成交额门槛：5000 万（过滤迷你 ETF）
    accel_yi = c.get("accel_yi", 0.3)          # 5 分钟内再流入 3000 万
    jump_yi = c.get("jump_yi", 0.5)            # 单轮跳增 5000 万
    streak_n = c.get("streak_n", 5)            # 连续 5 分钟净流入且累计 ≥ 3000 万

    sig: list[Signal] = []
    if row.main >= min_main and row.net_ratio >= min_ratio and row.amount >= min_amount:
        sig.append(Signal(row.code, row.name, "inflow", "warn",
                          f"主力净流入 {row.main_yi:.2f} 亿，占成交额 {row.net_ratio:.1f}%",
                          row.main))

    if prev is not None:
        delta = row.main - prev.main
        if delta >= jump_yi * 1e8:
            sig.append(Signal(row.code, row.name, "jump", "info",
                              f"本轮主力净流入跳增 {delta / 1e8:.2f} 亿（{row.main_yi:.2f} 亿）",
                              delta))
        if minutes:
            t0 = minutes[0].t
            last_t = minutes[-1].t
            window = [p for p in minutes if p.t[11:16] >= _hhmm_minus(last_t, 5)]
            if len(window) >= 3:
                inc = window[-1].main - window[0].main
                if inc >= accel_yi * 1e8:
                    sig.append(Signal(row.code, row.name, "accel", "info",
                                      f"{last_t[11:16]} 前 5 分钟加速流入 {inc / 1e8:.2f} 亿",
                                      inc, {"from": window[0].t, "to": last_t}))
            tail = minutes[-streak_n:]
            if len(tail) >= streak_n:
                ups = sum(1 for a, b in zip(tail, tail[1:]) if b.main > a.main)
                inc = tail[-1].main - tail[0].main
                if ups >= streak_n - 2 and inc >= accel_yi * 1e8:
                    sig.append(Signal(row.code, row.name, "streak", "info",
                                      f"连续 {streak_n} 分钟净流入，累计 {inc / 1e8:.2f} 亿",
                                      inc))
    return sig


def _hhmm_minus(t: str, n: int) -> str:
    """从 'YYYY-MM-DD HH:MM' 往前推 n 分钟，返回 'HH:MM'。"""
    try:
        d = dt.datetime.strptime(t, "%Y-%m-%d %H:%M") - dt.timedelta(minutes=n)
        return d.strftime("%H:%M")
    except ValueError:
        return "00:00"


# ---------------------------------------------------------------- 格式化
def fmt_yi(v: float) -> str:
    return f"{v / 1e8:+.2f} 亿"


def fmt_wan(v: float) -> str:
    return f"{v / 1e4:+.0f} 万"


def fmt_flow(v: float) -> str:
    return fmt_yi(v) if abs(v) >= 1e8 else fmt_wan(v)


def is_pid_alive(pid: int) -> bool:
    """进程是否还活着（Windows / POSIX 通用）。

    进程被 taskkill 强杀时不会走 finally 分支，state.json 里的 running=true 会残留，
    所以读状态文件时必须用 PID 复核，不能只信文件内容。
    """
    if not pid or pid <= 0:
        return False
    try:
        if os.name == "nt":
            import ctypes
            PROCESS_QUERY_LIMITED = 0x1000
            h = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_LIMITED, False, pid)
            if not h:
                return False
            exit_code = ctypes.c_ulong()
            ok = ctypes.windll.kernel32.GetExitCodeProcess(h, ctypes.byref(exit_code))
            ctypes.windll.kernel32.CloseHandle(h)
            STILL_ACTIVE = 259
            return bool(ok) and exit_code.value == STILL_ACTIVE
        os.kill(pid, 0)
        return True
    except (OSError, AttributeError):
        return False


def read_state() -> dict:
    """读取 data/state.json，并用 PID 复核 running 字段。"""
    path = Path(__file__).resolve().parent / "data" / "state.json"
    if not path.exists():
        return {"running": False, "note": "从未启动"}
    try:
        st = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {"running": False, "note": "状态文件损坏"}
    pid = int(st.get("pid") or 0)
    alive = is_pid_alive(pid)
    st["running"] = bool(st.get("running")) and alive
    if st.get("running") is False and alive and st.get("pid"):
        st["running"] = True
    if not alive:
        st["stale"] = True
        st["note"] = (st.get("note") or "") + "（进程已退出）"
    return st


def row_to_dict(r: EtfFlow) -> dict:
    d = asdict(r)
    d["net_ratio"] = r.net_ratio
    d["main_yi"] = r.main_yi
    d["amount_yi"] = r.amount_yi
    return d


# ---------------------------------------------------------------- CLI
def _print_rows(rows: list[EtfFlow], show_index: bool = False) -> None:
    head = f"{'代码':<8}{'名称':<18}"
    if show_index:
        head += f"{'指数':<10}"
    head += f"{'涨跌%':>8}{'主力净流入':>14}{'占比%':>8}{'成交额':>12}"
    print(head)
    for r in rows:
        line = f"{r.code:<8}{r.name:<18}"
        if show_index:
            line += f"{(r.index or '-'):<10}"
        line += (f"{r.pct:>8.2f}{fmt_flow(r.main):>14}"
                 f"{r.net_ratio:>8.2f}{r.amount_yi:>10.2f}亿")
        print(line)


def _cmd_snapshot(codes: list[str]) -> int:
    rows = fetch_etfs(codes) if codes else fetch_ranking(20)
    _print_rows(rows, show_index=bool(codes))
    return 0


def _cmd_broad(top: int = 30, by_index: bool = False) -> int:
    """只看宽基：按指数分组汇总 + 明细排行。"""
    rows = fetch_broad_universe()
    if not rows:
        print("没抓到宽基 ETF")
        return 1

    # 按指数汇总（同一指数的多只 ETF 合计，避免「沪深300 有 26 只」重复占榜）
    groups: dict[str, list[EtfFlow]] = {}
    for r in rows:
        groups.setdefault(r.index or "-", []).append(r)

    print(f"全市场纯宽基 ETF：{len(rows)} 只，覆盖 {len(groups)} 个指数\n")
    print("=== 按指数汇总（同指数所有 ETF 合计）===")
    print(f"{'指数':<12}{'只数':>4}{'主力净流入':>14}{'成交额':>12}{'涨跌%':>8}")
    summary = []
    for idx, items in groups.items():
        main = sum(i.main for i in items)
        amt = sum(i.amount for i in items)
        pct = items[0].pct if items else 0
        summary.append((idx, len(items), main, amt, pct))
    for idx, n, main, amt, pct in sorted(summary, key=lambda x: -x[2]):
        print(f"{idx:<12}{n:>4}{fmt_flow(main):>14}{amt / 1e8:>10.2f}亿{pct:>8.2f}")

    print(f"\n=== 宽基明细（主力净流入前 {top}）===")
    _print_rows(sorted(rows, key=lambda r: -r.main)[:top], show_index=True)

    print(f"\n=== 宽基成交额前 10 ===")
    _print_rows(rows[:10], show_index=True)
    return 0


def _cmd_minutes(code: str) -> int:
    for p in fetch_minutes(code):
        print(f"{p.t}  main={fmt_flow(p.main)}  xl={fmt_flow(p.xl)}  lg={fmt_flow(p.lg)}")
    return 0


def main(argv: list[str]) -> int:
    import argparse
    ap = argparse.ArgumentParser(description="ETF 主力资金数据（东方财富）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("snapshot", help="查看 ETF 当前主力资金")
    p.add_argument("codes", nargs="*", help="代码列表；留空则显示全市场流入前 20")
    p = sub.add_parser("broad", help="只看纯宽基 ETF（按指数汇总 + 明细）")
    p.add_argument("--top", type=int, default=30, help="明细条数，默认 30")
    p = sub.add_parser("minutes", help="查看某只 ETF 的当日分钟资金流")
    p.add_argument("code")
    args = ap.parse_args(argv)
    if args.cmd == "snapshot":
        return _cmd_snapshot(args.codes)
    if args.cmd == "broad":
        return _cmd_broad(args.top)
    if args.cmd == "minutes":
        return _cmd_minutes(args.code)
    return 1


if __name__ == "__main__":
    import sys
    raise SystemExit(main(sys.argv[1:]))
