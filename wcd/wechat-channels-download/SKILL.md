---
name: wechat-channels-download
description: 下载微信视频号（视频号）视频到本地。当用户给出 weixin.qq.com/sph/ 分享链接、视频号分享口令或视频号 ID，并要求"下载视频号""保存视频""把视频下到本地/某盘"时使用。通过公开解析服务拿到临时直链，带 Referer 下载并用 ffprobe 校验，无需登录或 Cookie。支持单条和批量。中文触发词：下载视频号、下载视频号SKILL、保存视频号视频。
agent_created: true
---

# 下载视频号（微信视频号视频下载器）

## Overview

把微信视频号的公开分享链接下载成本地 MP4 文件。视频号分享页在浏览器里只能读到文案和封面，视频流不直接暴露；本技能通过公开解析服务提交分享链接拿到临时直链，带上正确 Referer 下载，并用 ffprobe 校验文件可播放。全程无需微信登录或 Cookie，只处理公开内容。

## When to use

- 用户粘贴了 `https://weixin.qq.com/sph/xxxx` 或视频号分享口令，要求下载 / 保存 / 转存到本地。
- 用户给了一批视频号链接，要求批量下载到某个文件夹（如 K:\视频）。
- 用户提供的是裸 ID（如 `AKpkkTAX7q`）或 `channels.weixin.qq.com/finder-preview/pages/sph?id=xxx` 形式。

## 核心原理（先理解，避免走弯路）

1. 匿名访问官方 `get_feed_info` 接口只返回文案 + 封面 `coverUrl`，**没有视频流**；网页端取流逻辑被微信环境判断包住，普通浏览器抓不到。
2. 必须用**第三方公开解析服务**拿视频直链：ynvan、mtotech 两个免费免登录服务实测可用，轮换使用；两者都会限流（429）。
3. 下载直链必须带 `Referer: https://channels.weixin.qq.com/`，且**不能删改直链 query 参数**。
4. 直链**有时效**，解析后立刻下载；落盘文件不受影响。
5. 这条链路拿到的是**未加密 MP4**，通常无需解密即可播放。

详细踩坑记录、接口字段、合规边界见 `references/method_notes.md`（遇到解析失败、429、403、校验失败时读取）。

## Workflow

### 1. 确认输入与输出

- 从用户输入中提取分享链接 / 裸 ID。用正则 `weixin.qq.com/sph/([A-Za-z0-9]+)` 或 `id=([A-Za-z0-9]+)` 提取。
- 确认输出目录。用户没指定时默认 `./downloads`；用户指定盘符/文件夹时按原样使用（如 `K:\视频`），目录不存在就创建。
- 大量链接时先写成 `links.txt`（每行一个链接或 ID），传给脚本。

### 2. 下载（直接调用脚本，无需重写代码）

单条：

```bash
python scripts/download_sph.py "https://weixin.qq.com/sph/XXXX" -o "K:\\视频"
```

批量（推荐，脚本自带串行限速、429 退避、双服务切换、断点跳过、ffprobe 校验）：

```bash
python scripts/download_sph.py links.txt -o "K:\\视频"
```

多个 ID 直接列：

```bash
python scripts/download_sph.py ID1 ID2 ID3 -o "K:\\视频"
```

脚本行为：

- 归一化 URL / ID；按 ID 跳过目标目录里已下载的文件（换新的则加 `--no-skip`）。
- 依次尝试 ynvan、mtotech；遇 429 退避 20–65 秒后重试，最多 10 轮。
- 带正确 Referer 下载，失败重试 3 次。
- 用 ffprobe 校验：存在 `codec_type=video` 且 duration≥1 才算成功。
- 文件名格式 `序号_ID_作者_标题.mp4`，已做文件名安全处理。

### 3. 环境注意

- 用托管 Python：`C:\Users\Hi\.workbuddy\binaries\python\versions\3.13.12\python.exe`，并设 `PYTHONUTF8=1`（中文输出不乱码）。
- 脚本默认**绕过系统代理**（系统代理常失效导致连接失败）；确需代理时设环境变量 `SPH_USE_PROXY=1`。
- ffprobe 来自 winget 安装的 ffmpeg；脚本会自动查找，找不到则跳过校验（此时可手动抽查文件）。
- **串行限速是关键**：并发下载会瞬间触发 429。不要为了提高速度开并发。

### 4. 汇报结果

- 报告成功条数 / 总数、输出目录、总体积。
- 单条失败时说明原因（解析失败 / 限流 / 校验失败），可重跑脚本自动补下（断点跳过已成功项）。

## 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 解析返回 401 | 用了需鉴权的服务 | 换 ynvan / mtotech |
| 大量 429 | 并发过快或请求太密 | 串行 + sleep 2s；脚本已处理，等待退避 |
| 下载 403/400 | 缺 Referer 或直链 query 被改 | 保留完整 URL，带 `Referer: https://channels.weixin.qq.com/` |
| ffprobe 无视频流 | 文件损坏或拿到加密流 | 重新解析重下；若为加密流需 decode_key（见参考文档） |
| 网页只能看到封面 | 正常现象 | 说明未登录，不影响本技能下载 |

## Resources

- `scripts/download_sph.py`：可独立运行的单条/批量下载脚本（核心交付）。
- `references/method_notes.md`：接口字段、踩坑记录、限流与合规边界，排障时读取。
