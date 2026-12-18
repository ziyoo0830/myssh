#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""微信视频号下载器：公开解析服务拿临时直链 -> 带 Referer 下载 -> ffprobe 校验。

用法：
  python download_sph.py "https://weixin.qq.com/sph/XXXX" -o "K:\\视频"
  python download_sph.py links.txt -o "K:\\视频"            # 文件每行一个链接/ID
  python download_sph.py ID1 ID2 ID3 -o "K:\\视频"

说明：
- 只提交公开分享链接本身，无需登录、无需 Cookie。
- 解析服务有频率限制，脚本串行 + 429 退避 + 双服务切换。
- 直链有时效，必须在解析后尽快下载；落盘文件不受时效影响。
- 默认不依赖系统代理（系统代理常失效）；如需代理设 SPH_USE_PROXY=1。
"""
from __future__ import annotations
import os, sys, json, argparse, re, time, subprocess, shutil, urllib.request, urllib.parse, ssl

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
REFERER = "https://channels.weixin.qq.com/"

def build_opener():
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    handlers = [urllib.request.HTTPSHandler(context=ctx)]
    if not os.environ.get("SPH_USE_PROXY"):
        handlers.append(urllib.request.ProxyHandler({}))  # bypass broken system proxy
    return urllib.request.build_opener(*handlers)

OPENER = build_opener()

def http(url, data=None, timeout=45):
    headers = {"User-Agent": UA}
    body = None
    if data is not None:
        body = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers,
                                 method="POST" if body else "GET")
    with OPENER.open(req, timeout=timeout) as r:
        return r.read()

def parse_ynvan(share):
    d = json.loads(http("https://ynvan.com/api/parse?url=" +
                        urllib.parse.quote(share, safe="")))
    if d.get("code") != 200:
        raise ValueError("ynvan code=%s" % d.get("code"))
    data = d.get("data", {})
    url = data.get("video_url")
    if not url:
        raise ValueError("ynvan 无 video_url")
    meta = {"title": data.get("title", ""), "author": (data.get("author") or {}).get("name", ""),
            "duration": data.get("duration"), "width": data.get("width"), "height": data.get("height"),
            "cover": data.get("cover_url")}
    return url, meta

def parse_mtotech(share):
    d = json.loads(http("https://v.mtotech.com/api/resolve", {"url": share}))
    data = d.get("data", {})
    url = data.get("h264_url") or data.get("h265_url") or data.get("video_url")
    if not url:
        raise ValueError("mtotech 无视频地址")
    meta = {"title": data.get("description", ""), "author": data.get("author", ""),
            "duration": None}
    return url, meta

PARSERS = [("ynvan", parse_ynvan), ("mtotech", parse_mtotech)]

def parse_with_backoff(share, label, rounds=10, verbose=True):
    """双服务轮询，429 退避等待，任一成功即返回 (url, meta, service)。"""
    for r in range(rounds):
        for name, fn in PARSERS:
            try:
                url, meta = fn(share)
                return url, meta, name
            except urllib.error.HTTPError as e:
                if verbose:
                    print(f"    {label} {name} HTTP {e.code}", flush=True)
                if e.code == 429:
                    time.sleep(min(65, 20 + r * 10))
                else:
                    time.sleep(4)
            except Exception as e:
                if verbose:
                    print(f"    {label} {name} 错误 {str(e)[:70]}", flush=True)
                time.sleep(4)
    return None, None, None

def normalize(arg):
    """把 URL 或裸 ID 归一化为 share URL 与 id。"""
    s = arg.strip()
    m = re.search(r"weixin\.qq\.com/sph/([A-Za-z0-9]+)", s)
    if m:
        return f"https://weixin.qq.com/sph/{m.group(1)}", m.group(1)
    m = re.search(r"sp h\?id=([A-Za-z0-9]+)".replace(" ", ""), s)
    if m:
        return f"https://weixin.qq.com/sph/{m.group(1)}", m.group(1)
    if re.fullmatch(r"[A-Za-z0-9]+", s):
        return f"https://weixin.qq.com/sph/{s}", s
    raise ValueError(f"无法识别的链接或 ID: {arg}")

def safe_name(s, n=26):
    s = re.sub(r'[\\/:*?"<>|\r\n\t]', "", s or "")
    return re.sub(r"\s+", " ", s).strip()[:n]

def find_ffprobe():
    p = shutil.which("ffprobe")
    if p:
        return p
    guess = [r"C:\Users\Hi\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffprobe.exe"]
    for g in guess:
        if os.path.exists(g):
            return g
    return None

def verify(path):
    ff = find_ffprobe()
    if not ff:
        return None  # 无 ffprobe 时跳过校验
    r = subprocess.run([ff, "-v", "error", "-show_entries",
                        "format=duration,size:stream=codec_type", "-of", "json", path],
                       capture_output=True, text=True, timeout=40)
    if r.returncode != 0 or not r.stdout.strip():
        return None
    d = json.loads(r.stdout)
    dur = float(d.get("format", {}).get("duration", 0) or 0)
    types = [x.get("codec_type") for x in d.get("streams", [])]
    return dur, "video" in types and dur >= 1

def download(url, path, retries=3):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": REFERER})
            with OPENER.open(req, timeout=180) as r, open(path, "wb") as f:
                total = 0
                while True:
                    ch = r.read(262144)
                    if not ch:
                        break
                    f.write(ch); total += len(ch)
            return total
        except Exception as e:
            print(f"    下载重试 {attempt+1}: {str(e)[:60]}", flush=True)
            time.sleep(4)
    return 0

def process(arg, out_dir, idx=None, total=None, skip_existing=True):
    share, sid = normalize(arg)
    prefix = f"[{idx:02d}/{total}] " if idx and total else ""
    print(f"{prefix}{sid}", flush=True)
    if skip_existing and any(sid in f for f in os.listdir(out_dir) if f.endswith(".mp4")):
        print("    已存在，跳过", flush=True)
        return True, sid
    url, meta, svc = parse_with_backoff(share, sid)
    if not url:
        print("    解析失败", flush=True)
        return False, sid
    fname = f"{idx:02d}_" if idx else ""
    fname += f"{sid}_{safe_name(meta.get('author'),10)}_{safe_name(meta.get('title'),24)}.mp4"
    fname = fname.replace("  ", " ").strip()
    path = os.path.join(out_dir, fname)
    n = download(url, path)
    if not n:
        try: os.remove(path)
        except OSError: pass
        return False, sid
    v = verify(path)
    if not v or not v[1]:
        print(f"    校验失败: {v}", flush=True)
        return False, sid
    print(f"    OK {v[0]:.1f}s {n//1024}KB [{svc}] -> {fname}", flush=True)
    return True, sid

def main():
    ap = argparse.ArgumentParser(description="下载微信视频号视频（公开解析 + 校验）")
    ap.add_argument("inputs", nargs="+", help="分享链接、裸ID，或每行一个链接的 txt 文件")
    ap.add_argument("-o", "--out", default="./downloads", help="输出目录")
    ap.add_argument("--no-skip", action="store_true", help="不跳过已下载文件")
    args = ap.parse_args()

    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)

    items = []
    for a in args.inputs:
        if a.lower().endswith(".txt") and os.path.isfile(a):
            for line in open(a, encoding="utf-8"):
                line = line.strip()
                if line:
                    items.append(line)
        else:
            items.append(a)

    ok = 0
    for i, it in enumerate(items, 1):
        success, _ = process(it, out, i, len(items), not args.no_skip)
        ok += bool(success)
        time.sleep(2)  # 限速，避免解析服务 429
    print(f"\n===== 完成：{ok}/{len(items)} 成功，目录：{out} =====")

if __name__ == "__main__":
    main()
