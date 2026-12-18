# SenseNova 故障转移

模型请求打不通时自动换路由：同一模型换下一个 key，该 key 下模型也不行就换下一个模型，全部不行才报错。图像生成走同一组 key。

## 提供什么

- **请求级自动切换**：监听 `llm/stream`，SenseNova 路由（`ziyoo0830`、`zzy3138`）上的模型请求失败时，按下列顺序换路由重试，直到有一条成功或整池耗尽：
  1. 请求的模型 × 下一个 key
  2. 下一个模型 × 每个 key（key 顺序不变）
  3. 依此类推，直到模型顺序走完
- **工具 `sensenova_generate_image`**：用 `sensenova-u1.6-lite` 出图，逐个 key 重试，成功后把 PNG 写入工作区并返回路径。

## 哪些失败会切换

配额/限流、鉴权、服务端 5xx、传输与超时、空响应、格式错误、未知模型等（`QUOTA`、`RATE_LIMIT`、`AUTH`、`SERVER`、`TRANSPORT`、`TIMEOUT`、`EMPTY_RESPONSE` 等）。

**不会**切换：请求本身有问题（400/413/422、`INVALID_REQUEST`）、被取消、以及**已经吐出正文或工具调用之后**才失败的情况——后者换模型会把两个模型的输出拼成一条消息，所以直接按原失败返回。

## 与 `dsh-llm-pi-ai` 的关系

本插件不改写协议，复用 profile 里已有的 pi-ai 路由；`providers` 里配的就是这些路由名。key 通过 harness 凭据 seam 解析（`ZIYOO0830_API_KEY`、`ZZY3138_API_KEY`），密钥不写进本包。

## 配置

```yaml
- id: sensenova-failover
  name: '@local/sensenova-failover'
  config:
    providers:
      - provider: ziyoo0830
        keyEnv: ZIYOO0830_API_KEY
      - provider: zzy3138
        keyEnv: ZZY3138_API_KEY
    modelOrder:
      - sensenova-6.8-flash-lite
      - sensenova-6.8-flash
      - sensenova-6.9-flash
      - glm-5.3
      - kimi-k3
      - deepseek-flash
    imageModel: sensenova-u1.6-lite
    maxAttempts: 24
```

`modelOrder` 是**换模型**时的顺序；`maxAttempts` 限制单次请求最多切换几次。

## 限制

- 只对配置里列出的 provider 路由生效，其他 provider（如 `deepseek-official`）原样放行。
- `sensenova-u1.6-lite` 是出图模型，不参与文本会话的切换顺序。
- 携带图片的请求会跳过纯文本模型（目前是 `kimi-k3`）。
- 已经输出正文后失败不切换，避免拼接两个模型的输出。
