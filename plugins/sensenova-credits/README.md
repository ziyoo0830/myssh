# @local/sensenova-credits

DSH 本地 bundle：注册 `sensenova_credits` 工具和 `sensenova-credits` 技能，用于统计 SenseNova 控制台的积分用量。

- 工具：解析控制台页面文本 → 两个积分池的周额度/余额/已用、5h 窗口剩余/已用、重置时间、趋势模型。
- 技能：在 Edge 里采集这些数据的步骤与切换账号的做法。

安装：`plugin_manager` 的 `install_bundle`，目标指向本目录；或在 **Plugins > Add plugin** 里选择本目录。

自测：`node test/run.mjs`
