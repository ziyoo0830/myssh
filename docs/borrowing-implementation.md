# 借鉴项实施记录（2026-12-18）

> 依据 [orca-borrowing-review.md](./orca-borrowing-review.md) 的评估结论，本轮实施 7 项。
>
> **回退点**：`checkpoint-before-borrowing-20261218`（= `a3c5e31`）
>
> ```bash
> # 完全回退本轮所有改动
> git reset --hard checkpoint-before-borrowing-20261218
> ```

---

## 一、实施清单

| # | 项 | 来源 | 状态 | 提交 |
| --- | --- | --- | --- | --- |
| 1 | 记住 lastCommand | Orca | ✅ | 本批 |
| 2 | 停止要可验证 | Orca | ✅ | 本批 |
| 3 | 快速命令 + 提示词 | Orca | ✅ | 本批 |
| 4 | Quiet run | T3 | ✅ | 本批 |
| 5 | Snooze 三态 | T3 | ✅ | 本批 |
| 6 | `send` 区分 answer/task | T3 | ✅ | 本批 |
| 7 | OSC 52 剪贴板 | Orca | ✅ | 本批 |

---

## 二、逐项说明

### 1. 记住 lastCommand

**问题**：`restart()` 只恢复 cwd + 权限 + worktree，用户手动加的 `--model` 等参数全丢。

**改动**：
- `server/agent-providers.js`：CPU 采样阶段多存一份完整命令行（`cmdByPid`），
  hermes agent 对象新增 `cmdline` 字段（只保留可执行文件之后的参数）
- `launchAgent` 新增 `extraArgs`，**白名单校验**：`/^[A-Za-z0-9._:=@\/ -]+$/`，
  拒绝引号、分号、`$`、反引号、`|`、`&&` 等所有能拼出 shell 语句的字符
- `AgentStatus.jsx` 的 `restart()` 传 `extraArgs: agent.cmdline`，toast 里显示带了什么参数

**行为**：重启后行为和重启前一致，不再"看起来正常但参数丢了"。

### 2. 停止要可验证

**问题**：`kill-session ... || true` 把失败当成功，面板说「已停止」但 agent 可能还在跑。

**改动**（`stopAgent`）：
```bash
tmux kill-session -t '<name>' 2>&1; sleep 0.4; tmux has-session -t '<name>' 2>/dev/null && echo __ALIVE__ || echo __GONE__
```
读到 `__ALIVE__` 就抛错，不再静默成功。

**依据**：Orca 的语义——「沉默、超时、无法验证都不构成退出证明」。

### 3. 快速命令 + 提示词

**问题**：4 个 profile，同一句话发给多个 agent 是常态，之前只能一个个手打。

**新增** `ui/src/lib/prompts.js`：
- `getPrompts()` / `savePrompt(text, label)` / `removePrompt(id)` / `touchPrompt(id)`
- 存 localStorage `myssh.prompts`，最多 50 条，按最近使用排序

**UI**（`AgentStatus.jsx`）：
- 「发消息」展开区加「存为提示词」按钮
- 已保存的提示词以 chip 形式列出，点一下直接发给当前 agent
- 每个 chip 带 × 可删除

**与「快速命令」的区别**：提示词发给 agent（走 `/api/agents/send`），快速命令打进终端。

### 4. Quiet run

**问题**：多个 agent 并行时，一个只回「OK」也算干完了，通知连着弹。

**新增** `server/agent-state.js` 的 `isQuietOutput(preview)`：
- 去掉 shell 提示符行
- 最后一行是纯应答词（OK / Done / 完成 / 收到…）→ 安静
- 单行、无空格、纯 ASCII、≤12 字符 → 安静
- 其余一律视为有实质内容

**改动**：tracker 的 `working → idle` 事件，安静时标 `finished-quiet`；
`agent-monitor.js` 跳过 `finished-quiet` 不弹通知（面板照常归档）。

**语义**：合并通知解决「弹太多」，quiet 解决「这条根本不该弹」。

### 5. Snooze 三态

**问题**：只有「已完成」一个收纳态。「已完成」和「暂时别烦我」是两件事。

**改动**（`AgentStatus.jsx`）：
- 新增 `myssh.snoozedAgents`（跟 `settledAgents` 同套 localStorage）
- `GROUPS` 加「已静默」档，默认折叠，排在「进行中」下面
- 运行中行的操作区加「静默 / 取消静默」按钮
- **关键规则**：`grouped` 里 `blocked` / `errored` **优先于** snoozed——
  静默中的 agent 一旦出事，强制回到「需要你」

**语义**：静默 = 移出列表但继续跑，不是停止。

### 6. `send` 区分 answer / task

**问题**：`sendToAgent` 只是往终端打字。用户看到「等待输入」点「发消息」，
其实是想**回答那个问题**，但实现和"派新任务"没区别。

**改动**：
- `sendToAgent` 接收 `options.mode`（`answer` / `task`）
- `answer` 模式先发 `C-u` 清空输入行，再打字，避免和残留内容拼在一起
- API 透传 `mode`
- UI 侧：`agent.state === 'blocked'` 时发 `answer`，否则 `task`

### 7. OSC 52 剪贴板

**问题**：tmux / Neovim 里选中复制不出来，是最高频的抱怨。

**改动**（`terminal.js`）：`registerOscHandler(52, ...)`
- 解析 `OSC 52 ; <选择板> ; <base64> ST`
- 选择板 `c` / `p` / `s` / `0-7` 一律当系统剪贴板
- base64 为空 = 读取请求，**忽略**（不让远端读走本地剪贴板）
- 解码走 `writeClipboard()`，失败时退回主进程 IPC

---

## 三、测试

### 单元测试

`scripts/borrow-test.mjs`（新增，26 个用例）：

| 组 | 覆盖 |
| --- | --- |
| Quiet run | 12 个用例：纯应答、提示符、空画面、长文本、中文短句、多词短句 |
| extraArgs 安全 | 10 个用例：正常参数放行；`;` `$()` 反引号 `&&` 引号 `\|` 全部拦截 |
| send mode | 4 个用例：blocked→answer，其余→task |

**结果：26/26 通过**

### 回归

| 测试 | 结果 |
| --- | --- |
| `agent-state-test.js` | 33/33（新增 2 条：finished-quiet / finished） |
| `agent-detect-test.js` | 全部通过 |
| `memory-test.js` | 全部通过 |
| `electron-test.mjs`（E2E） | 28/28 |

### 实机 UI 验证

`scripts/borrow-ui-test.mjs`（新增）：**7/7 通过**

- 运行中行的按钮：`["前台","发消息","停止","静默","重启"]`
- 展开后有「存为提示词」按钮
- 点「静默」后出现「已静默」分组，计数 1
- 无页面错误

---

## 四、需要手动验证的部分

自动化测不到、需要人肉确认的：

| 项 | 怎么验 |
| --- | --- |
| **重启带参数** | 手动给某 agent 加 `--model xxx` 启动，然后点「重启」，toast 应显示「带 --model xxx」，且重启后模型不变 |
| **停止可验证** | 正常停止一次确认成功；想测失败路径可以在无权限时点停止 |
| **OSC 52** | 连上后跑 `printf '\033]52;c;%s\a' "$(echo hello \| base64)"`，剪贴板应变成 hello |
| **Quiet run** | 让某个 agent 只回一个「OK」，确认不弹通知但面板归档 |
| **静默自动唤醒** | 静默一个 agent，然后让它进入等待确认状态，确认它自动跳回「需要你」 |

---

## 五、改动文件

```
server/agent-providers.js      记住 cmdline / extraArgs 校验 / stopAgent 回读 / send mode
server/api.js                  透传 extraArgs 和 mode
server/agent-state.js          isQuietOutput + finished-quiet 事件
ui/src/lib/prompts.js          新增：提示词存储
ui/src/lib/terminal.js         OSC 52 handler
ui/src/lib/agent-monitor.js    跳过 finished-quiet 通知
ui/src/components/dialogs/AgentStatus.jsx   静默分组 / 提示词 UI / restart 带参数
ui/src/macos.css               提示词 chip 和静默分组样式
scripts/borrow-test.mjs        新增：单元测试
scripts/borrow-ui-test.mjs     新增：UI 验证
scripts/agent-state-test.js    更新：区分 finished / finished-quiet
```
