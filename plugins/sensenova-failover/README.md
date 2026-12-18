# @local/sensenova-failover

SenseNova 多 key / 多模型自动故障转移，外加一个走同一组 key 的生图工具。

- 监听 `llm/stream`：SenseNova 路由的模型请求失败时，按「同模型换下一个 key → 下一个模型换每个 key」的顺序重试，直到成功或整池耗尽。
- 工具 `sensenova_generate_image`：用 `sensenova-u1.6-lite` 出图，逐个 key 重试，落盘并返回路径。

详见 [docs/DETAIL.md](docs/DETAIL.md)。

```bash
# 单元测试：切换顺序、失败分类、不重复级联
node plugins/sensenova-failover/test/run.mjs
```
