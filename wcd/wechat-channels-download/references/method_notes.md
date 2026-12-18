# 视频号下载方法笔记（2026-12 实测）

## 为什么不能像普通网页那样直接下

- 视频号分享页 `weixin.qq.com/sph/<id>` 会跳转到
  `channels.weixin.qq.com/finder-preview/pages/sph?id=<id>`，是纯 JS 渲染页。
- 匿名调用官方接口 `POST .../finder-preview/api/feed/get_feed_info`，body
  `{"baseReq":{"generalToken":""},"shortUri":"<id>"}` 只返回：
  作者、文案描述、点赞数、`coverUrl`（封面图）、`sceneInfo`。
  **不返回视频流字段**（`videoUrl` / `h264VideoInfo.videoUrl` / `h265VideoInfo.videoUrl`）。
  `generalToken` 为空即未登录；空 token 拿不到视频。
- 页面 JS 里取流逻辑被 `environment === WECHAT` 包住，只有微信内置浏览器环境才执行，
  所以普通浏览器 / 无头 Chrome 都抓不到播放地址。
- 结论：网页端能读到文案和封面，但**直接下视频必须借第三方解析层**。

## 可用的公开解析服务（只提交公开分享链接，无需登录/Cookie）

| 服务 | 端点 | 返回视频字段 | 备注 |
|---|---|---|---|
| ynvan（求原图） | `GET https://ynvan.com/api/parse?url=<urlencode(分享链接)>` | `data.video_url` | 免费免登录；含 `video_headers.Referer`；每 IP 每分钟有频率限制，会 429 |
| v.mtotech | `POST https://v.mtotech.com/api/resolve` body `{"url":"<分享链接>"}` | `data.h264_url` / `h265_url` / `video_url` | 免费免登录；也有限流 |
| sph.litao.workers.dev | `POST .../api/fetch_video_profile` | `feedInfo.videoUrl` | 实测已加鉴权返回 401，不要依赖 |
| api.xiaotuo.net | `GET /wxsph?url=` | `data.url` | 需 API Key，401 |

实测最稳：ynvan 与 mtotech 轮换。两个都可能返回 429，退避 20–65 秒后重试即可。

## 下载的两个硬性要点

1. **必须带 Referer**：`Referer: https://channels.weixin.qq.com/`，否则腾讯 CDN 返回 403/400。
2. **直链 query 一个字都不能删**：`encfilekey / token / hy / idx / m / uzid /
   X-snsvideoflag / basedata / sign` 是签名集合，裁剪任意一个都会 400。原样使用返回 URL。
3. 直链**有时效**（几分钟到几十分钟），必须解析后立刻下载；已落盘文件不受影响。

## 是否需要解密

- 走的 Web 分享解析链路拿到的通常是**未加密 MP4**（本次 42 条全部 ffprobe 直接可解析，
  H.264/AAC，无需解密）。
- 少数服务返回 `decode_key`（加密流），那种才需要额外解密；ynvan/mtotech 这条链路一般不需要。
- 校验方式：`ffprobe -v error -show_entries format=duration,size:stream=codec_type -of json <file>`，
  有 `codec_type=video` 且 `duration >= 1` 即视为成功。

## 批量下载经验

- **串行 + 限速**：并发会瞬间触发 429。实测 4 并发只成功 13/42；改串行（每条 sleep 2s）后
  29/29 全部成功。
- **双服务切换 + 退避**：一个服务 429 就切另一个，都 429 就等待退避。
- **断点跳过**：按视频 ID 检查目标目录，已下载则跳过，便于中断后续跑。
- **每条重新解析**：直链有时效，不要缓存复用旧直链。
- **文件名**：`序号_ID_作者_标题.mp4`，标题做文件名安全清洗（去掉 `\/:*?"<>|` 等）。

## 合规边界

- 仅处理公开分享链接；不绕过登录、付费、私密、地域或 DRM 限制。
- 仅用于个人留存已获授权内容，不做去水印分发或批量搬运。
