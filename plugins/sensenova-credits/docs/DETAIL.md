# SenseNova 积分统计

把 SenseNova 控制台（platform.sensenova.cn/console）页面文本变成可比较的积分用量数据，并把整套采集流程固化成一个技能。

## 提供什么

- **工具 `sensenova_credits`**：读取控制台页面文本（辅助功能树转储或复制的页面文字），解析出通用积分池与 Flash-Lite 专属积分池的周额度、本周余额、本周已用、5h 窗口剩余与已用、各级重置时间、活动固定积分，以及趋势图例里的模型名；返回结构化 JSON 和一张 Markdown 表。
- **技能 `sensenova-credits`**：在 Edge 里采集这些数字的步骤、切换账号的做法，以及「剩余 / 已用」的判定口径。

## 用法

1. 让助手统计积分，例如「统计一下两个账号的积分使用情况」。助手会加载 `sensenova-credits` 技能，在 Edge 控制台取页面文本并写入文件。
2. 或直接给出页面文本/文件：

```
sensenova_credits({ file: 'data/credits-zzy3138.txt', account: 'zzy3138' })
```

输出示例（字段）：

```json
{
  "account": "zzy3138",
  "capturedAt": "2026-12-17T07:36:00.000Z",
  "pools": {
    "general": { "weekQuota": 1200000, "weekBalance": 1083557.59304, "weekUsed": 116442.40696, "weekUsedPct": 9.7 },
    "lite": { "weekQuota": 1200000, "weekBalance": 1178524.4112, "weekUsed": 21475.5888, "weekUsedPct": 1.79 }
  },
  "models": ["sensenova-6.8-flash", "sensenova-6.9-flash"]
}
```

## 口径

- 「本周余额」= 本周期剩余额度，已用 = 周额度 − 余额。
- 「5h 窗口可用 X / 120,000」的 X 是当前 5h 窗口**剩余**额度，旁边百分比是剩余比例，已用 = 120,000 − X。

## 限制

- 只解析页面文本，不登录、不切换账号；切换账号由助手按技能里的步骤进行，且需要用户同意。
- 页面改版会导致解析失败（工具会报错说明缺哪个区块）。
- 趋势图为 canvas，逐模型数值不可得，只能读图例。
