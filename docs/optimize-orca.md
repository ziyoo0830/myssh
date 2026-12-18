# Orca 借鉴优化计划

> 参考 [Orca 官方文档](https://orca.org.cn/docs)（orca.org.cn/docs，2026-12-18 抓取）。
> 按优先级 P0 → P1 → P2 分三批落地，每批做完跑测试、构建部署、提交推送。

## 一、现状（MySSH）

Electron 单进程 SSH 客户端，`app://` 加载 xterm.js 前端；通过 SSH 连远程主机、在 tmux 里跑
hermes agent；Ctrl+K 面板做 agent 状态管理（分组 / 合并通知 / 一键审批 / 追加指令 / 完成归档 /
权限预设 / 指定 cwd）；多主机总览用 SSH 连接池 + 6 秒轮询。

关键模块：
- `server/pane-manager.js`：服务端持久窗格（SSH 会话 + 重放缓冲 + agent OSC 检测）
- `server/ssh.js`：普通交互式会话（`attachSshSession`）
- `server/ssh-auth.js`：`verifyHostKey`（TOFU）、`fingerprintOf`、`buildAuth`
- `server/store.js`：`sessions.json` / `known_hosts.json` 持久化
- `ui/src/lib/terminal.js`：`TerminalSession`（WebSocket → 窗格，重连、ZMODEM、SFTP）
- `ui/src/store.js`：tabs / panes / 布局树（leaf + split），`restorePanes()` 恢复仍在运行的窗格
- `ui/src/lib/agent-state.js` + `agent-monitor.js`：状态机 + 后台轮询监控

## 二、P0（第一批，改动小收益大）

| # | 功能 | 状态 |
|---|---|---|
| P0-1 | **重启标签**：agent 退出后窗格显示「重启」，同 cwd 重连 | ✅ |
| P0-2 | **会话/布局恢复**：窗格布局持久化，重启应用按需重连 | ✅ |
| P0-3 | **窗格/标签状态点**：agent 状态画到窗格标题角标 | ✅ |
| P0-4 | **主机密钥指纹确认 + 变更恢复指引** | ✅ |

### P0-1 重启标签

现状：agent 退出（`stream close` / `c close`）后窗格只显示「连接已断开」，要手动重连。
Orca：智能体退出后标签页显示 `Restart`，点一下用相同 cwd 重新激活。

实现：
- `pane-manager.js`：`stream.on('close')` 和 `c.on('close')` 时，若会话带 `startCommand`
  （tmux attach 等），在 `closed` 消息里带 `canRestart: true` + `restartCommand`（= startCommand）。
- `terminal.js`：`case 'closed'` 时若 `msg.canRestart`，置 `pane.canRestart = true` 并 `_update`。
- `TerminalPane.jsx`：`pane.canRestart` 时在通知条显示「重启」按钮，点击 → `session.restart()`。

### P0-2 会话/布局恢复

现状：`restorePanes()` 只恢复「仍连接着」的服务端窗格，且只恢复单窗格，不恢复分屏布局、
滚动缓冲、聚焦窗格。
Orca：关闭再打开，工作树、分屏、回滚日志、聚焦标签页全恢复。

实现：
- `store.js`：新增 `persistLayout()` —— 把 `tabs`（每个 tab 的 sessionId、title、layout 树、
  activePaneId、panes 的 paneId）写进 `localStorage`（键 `myssh.layout`）。
- `init()` 里 `restoreLayout()`：读 layout，`openSession` + 重建分屏树 + 绑定 paneId 重连。
- 滚动缓冲由服务端 `pane.buffer` 已有，前端 `attach` 后自动回放，无需额外持久化。

### P0-3 窗格/标签状态点

现状：TabBar 已有 `tab-dot`（按 `activePane.status` 亮），但 agent 状态只在 Ctrl+K 面板和
窗格右上角文字里。Orca 把 agent 状态做成语义图标（旋转=工作、琥珀问号=等你、绿勾=完成、
红点=阻塞、灰点=空闲）直接画在标签/窗格上。

实现：
- `TabBar.jsx`：在 `tab-dot` 旁再加一个 `tab-agent-dot`，颜色 / 图标按
  `pane.agent.state`（working 脉冲、blocked 琥珀、done 绿、errored 红、idle 灰）。
- `TerminalPane.jsx`：右上角已有 `STATE_WORD`，给前面加一个状态圆点（同色）。
- 复用 `agent-state.js` 的 `STATE_LABEL` / 语义映射。

### P0-4 主机密钥指纹确认 + 变更恢复指引

现状：`verifyHostKey` TOFU 已做，`added` 只在通知里提示指纹；`mismatch` 弹确认框信任并重连。
Orca：首次连接显示指纹并记住；`StrictHostKeyChecking yes/no` 可选；密钥不匹配给出
`ssh-keygen -R` 恢复命令。

实现：
- `ssh-auth.js`：`added` 事件带 `keyType`；补 `hostKeyHint(id)` 返回 `ssh-keygen -R` 命令文本。
- `terminal.js handleHostKey`：`added` 时提示里带 `keyType` 和完整指纹；`mismatch` 确认框
  下方加一行 `ssh-keygen -R "<host>" -p <port>` 的恢复命令，方便用户删旧记录。
- `pane-manager.js`：同样把 `keyType` 透传（现在 `verifyHostKey` 已带）。

## 三、P1（第二批）

| # | 功能 |
|---|---|
| P1-1 | **端口转发**：扫描远程监听端口 + 一键本地转发 + 持久化 | ✅ |
| P1-2 | **拖拽分屏 / 固定边界**：拖标签到窗格边缘拆分，边界位置持久化 | ✅ |
| P1-3 | **浮动终端**：全局呼出一个 shell 浮窗，不占窗格 | ✅ |
| P1-4 | **快速命令**：保存常用命令，标签/全局作用域，一键发送 | ✅ |
| P1-5 | **文件拖放到终端**：拖文件到终端 = 粘贴路径 | ✅ |
| P1-6 | **OSC 52 剪贴板**：TUI 复制走 OSC 52 | ✅ |
| P1-7 | **复制终端上下文**：右键复制最近 N 行有界输出 | ✅ |
| P1-8 | **主题导入**：导入 Ghostty / Warp 主题 | ✅ |
| P1-9 | **重置终端**：崩溃程序卡输入模式时重置 | ✅ |

### P1 实现要点

- **P1-1 端口转发**：`server/port-forward.js`（`listPorts` / `forwardLocal` / `forwardRemote`）；
  `ssh.js` + `pane-manager.js` 各挂 `case 'port-forward'`；`terminal.js` 加 `portScan` /
  `portForwardLocal` / `portForwardRemote` / `handlePortForward`；UI 在菜单「端口转发…」打开
  `PortForward.jsx` 对话框（扫描 / 本地→远程 / 远程→本地 三个页签）。
- **P1-2 拖拽分屏**：`TabBar` 的 tab 设 `draggable`，`Workarea` 的 `#panes` 监听 dragover/drop，
  按落点四边判定方向，`splitPane` 支持 `options.session` 传入拖拽标签的会话；`#panes` 加
  `drop-left/right/top/bottom` 高亮。边界拖拽/双击均分/键盘微调已有，且 `setSplitSizes` 持久化。
- **P1-3 浮动终端**：`store.js` 加 `floatTerminal` 状态 + `toggleFloatTerminal`；`FloatTerminal.jsx`
  从活动窗格会话克隆配置建独立 `TerminalSession`（无 paneId → create 路径），fixed 置顶可拖动；
  菜单/快捷键 `Ctrl+Shift+F`。
- **P1-4 快速命令**：`settings.quickCommands`（localStorage）；`terminal.js` 加 `sendCommand`；
  右键菜单「添加快速命令…」+ 列出现有命令一键发送；动作前缀 `quick-cmd:`。
- **P1-5 文件拖放**：`terminal.js` 加 `uploadDroppedFile` / `handleDroppedFiles`（SFTP 上传 /tmp
  后把路径打进输入）；`TerminalPane` 的 `.term-host` 加 onDrop/onDragOver。
- **P1-6 OSC52**：`installStreamHandlers` 注册 `registerOscHandler(52, …)` → `handleOsc52` 解码
  base64 写剪贴板。
- **P1-7 复制上下文**：`terminal.js` 加 `copyContext(lines=40)` 取屏幕缓冲最近 N 行写剪贴板；
  右键菜单「复制上下文」。
- **P1-8 主题导入**：`themes.js` 加 `importThemeFromText`（JSON / Ghostty INI），导入主题存
  `myssh.importedSchemes`；`getAllSchemes` / `schemeOptions` / `themeOf` 合并导入主题；设置对话框
  加「导入终端主题（Ghostty / Warp）」按钮。
- **P1-9 重置终端**：`terminal.js` 加 `resetTerminal()`（term.reset + clear，不重连）；菜单
  「重置终端」。

## 四、P2（第三批）

| # | 功能 |
|---|---|
| P2-1 | **agent 仪表盘卡片**：Needs You / Working / Done / Idle 列卡片看板 | ✅ |
| P2-2 | **会话历史 / 休眠**：agent 会话历史 + 空闲休眠 | ✅ |
| P2-3 | **使用量 / 速率限制追踪**：每 agent 显示 token 用量 | ✅ |
| P2-4 | **远程服务器分离**：client / server 拆分，UI 远程出 | ✅ |
| P2-5 | **kitty 键盘协议**：真 Shift+Enter / Ctrl+Enter | ✅ |
| P2-6 | **多 agent 同台竞速 / 编排**：同任务起多个 agent 赛跑 | ✅ |

### P2 实现要点

- **P2-1 仪表盘卡片**：`AgentStatus` 加「列表 / 看板 / 历史」视图切换（记住上次选择）。
  看板按 needs / working / idle / settled 分列，卡片带状态点、主机、token 用量、预览行。
- **P2-2 会话历史 + 休眠**：`agent-monitor` 在状态跃迁时写 `myssh.agentHistory`（最近 200 条），
  面板「历史」页展示；`pane-manager` 加 `sleepPane()` + 每 5 分钟空闲扫描——无客户端、
  无 agent 干活、超 30 分钟则断连接释放 SSH 会话（保留 buffer，前端显示「已休眠」）。
- **P2-3 用量追踪**：`terminal.js` 的 `extractTokenUsage()` 从屏幕最近行解析
  `1.2k tokens` 等计数，挂到 `agent.usage`，Ctrl+K 面板与看板卡片显示。
- **P2-4 远程服务器分离**：新增 `server/standalone.js`（Node HTTP + ws，独立跑在
  `--host/--port`，挂 `handleApi` + `/ws/pane` + 静态 UI）；前端 `lib/remote.js` 提供
  `apiBase()/wsBase()/api()`，所有 fetch 与 WebSocket 走统一入口；设置里加「远程服务器地址」
  输入框（localStorage `myssh.remoteServer`），填了即连远程 server。
- **P2-5 kitty 键盘协议**：`installKeyHandlers` 里 Enter 带 Shift/Ctrl/Alt 时发
  `CSI 13;mod u` 序列（Shift=2、Alt=3、Ctrl=5），让远端 readline / tmux / vim 区分。
- **P2-6 多 agent 竞速**：启动配置区加「竞速 N 个」——并行 `launch` 多个同任务 agent
  （各配独立 git worktree），实现同任务多 agent 赛跑。

## 五、测试与交付

- 单元：`npm test`（test-all：state / detect / memory / timers / menu / sftp / long-function）
- E2E：先 `Stop-Process MySSH`，再 `node scripts/electron-test.mjs`
- 构建部署：`node scripts/build-ui.mjs` → `build-electron.mjs` → `deploy-electron.mjs`
- 提交推送：`git add -A && git commit && git push origin main`，`git ls-remote` 验证
