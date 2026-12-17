# 待办与交接

## 2026-12-17 第五段：清死代码 + TUI 圆角收口

**删掉的（约 1100 行源码 + 31.7 KB 死 CSS）：**

| 文件 | 行数 | 原因 |
| --- | --- | --- |
| `server/agents.js` | 447 | 旧探针（文件 mtime 判状态），已被 `agent-providers.js` 取代 |
| `ui/src/lib/remote-agents.js` | 343 | 旧的 `/ws/agents` 前端桥 |
| `ui/src/components/AgentCenter.jsx` | 131 | 从没被 import |
| `ui/src/components/AgentDetail.jsx` | 102 | 旧的侧边栏 agent 详情，功能并入 Ctrl+K 面板 |
| `ui/src/components/Toolbar.jsx` | 79 | 从没被 import |
| `ui/src/sidebar.css` | 25.6 KB | 没有任何文件 import |
| `ui/src/menubar.css` | 6.1 KB | 没有任何文件 import |

顺带删掉：`store.js` 的 `remote` 状态块、`electron-bridge.js` 的 `/ws/agents` 路由、
`preload.js` / `ws-bridge.js` 的 `/ws/agents` 桥接路径、`build-electron.mjs` 的文件清单项。

**保留**：`AgentAttention.jsx`（用 `tab.agent`，和 Ctrl+K 面板同一套数据源）。

**TUI 圆角收口**：扫描出 8 处硬编码圆角（`pane-actions` 9px、`pane-action.close` 6px、
`dlg-win` / `dlg-close` 7px、`settings-switch` 10px、`settings-segmented` 8px、`settings-seg` 6px ×2），
在 `tui.css` 里逐个点名归零；圆点指示器（呼吸点 / 状态点）保持圆形。现在扫描结果 0 处。
另外补了 `settings-row` / `pane-notice` 的 TUI 样式。

**测试脚本健壮性**：`electron-test.mjs` 原来在 CDP 端口刚开、page target 还没创建时就 connect，
puppeteer 会缓存空页面表 → 误报「about:blank / 等不到页面」。改成先等 `/json/list` 出现
`app://myssh` target 再 connect。

验证：单元 32/32 + detect + memory 全过，`test:electron` 24/24。

## 2026-12-17 第二段：agent 管理 1-9 全部落地

| # | 项 | 实现 |
| --- | --- | --- |
| 1 | 面板分组置顶 | 需要你 / 进行中 / 空闲 / 未启动 / 已完成，组头带数量，可折叠 |
| 2 | 合并通知 | 5 秒内多个变化合成「N 个 agent 在等你确认」 |
| 3 | 标题栏计数 | `(N) MySSH`，取后台监控的「需要你」数量 |
| 4 | blocked 问题原文 | `extractQuestion`，两种 hermes 形态都认，剔掉状态栏 |
| 5 | 工作中追加指令 | `POST /api/agents/send`，`steer` 先 Esc 再投递 |
| 6 | 一键审批 | `extractChoices` + `POST /api/agents/answer`（方向键移到目标项再回车） |
| 7 | 完成归档 | 干完自动进「已完成」，开干自动复活，存 localStorage |
| 8 | 权限预设 | 启动时可选 默认 / `--yolo` / `--checkpoints` |
| 9 | 指定 cwd | 启动时填工作目录（`tmux new -c`），可勾 `--worktree` |

新增测试：`npm run test:panel`（19 条，含弹窗最大化/最小化）。

真机踩到并修掉的问题：
- `extractQuestion` 把 TUI 状态栏（`☤ … 上下文`）吞进摘要
- hermes 的 **Clarify 提问**（`? 澄清：…` / `❓ Clarify`）原来被判成「工作中」
- 面板合并 tracker 结果时把 `name` 覆盖成 id，导致「启动」发出 `hermes:hermes`

## 2026-12-17 第四段：只保留桌面版

后续补充（同日）：

- 新建会话 / 会话属性去掉 5 个页签，合并成一页表单（连接 → 登录 → 终端 → 外观 → 日志），长了下拉滚动
- Ctrl+K 只看当前窗格：窗格绑定了 tmux 会话就按会话名过滤，否则拿窗格画面和 agent 预览比对；要操作别的 agent 先切到对应窗格
- 连按 Ctrl+K 不再叠出多个面板（先关旧面板再开）
- `test:electron` 扩到 23 条：新增分屏 / SFTP / 查找 / 偏好设置 / 新建会话单页 / 窗格聚焦检查

产品只走 Electron 单进程，浏览器 / HTTP 模式整段删除，避免后续误用：

- `server/index.js`（HTTP + WebSocket 服务）→ 拆出 `server/api.js`（只有 `handleApi`）
- `desktop-electron/protocol.js` 改为直接 import `server/api.js`（`app://myssh/api/...`）
- 删除 `scripts/` 下的 HTTP 开发服务器与浏览器测试：`dev.js`、`hc.js`、`demo-server.js`、
  `smoke-test.js`、`ui-test.js`、`multi-pane-test.js`、`smart-paste-test.js`、
  `agent-panel-test.js`、`agent-report-test.js`、`pane-notice-test.js`、
  `hermes-events-test.js`、`real-test.js`、`build-web.mjs`（改名 `build-ui.mjs`）
- 新增 `scripts/electron-test.mjs`：启动真实 `MySSH.exe`，用 Chromium 远程调试端口驱动
  `app://` 界面，覆盖欢迎页 → 会话 → Ctrl+K 面板 → 多主机总览
- `npm test` 只跑纯单元测试（状态判定 / 识别规则 / 内存上限）+ `test:electron`

被删除的文件备份在 `D:\deepseek-harness\myssh-removed-web-20261217-141107`。

### TUI 皮肤三件套（同日）

- **终端配色**：TUI 皮肤下终端自动切绿字黑底（`#33ff66` / `#000`，新增 `tui` 配色方案）；
  切皮肤时运行时刷新（`applyScheme()`），切回去恢复 Traditional
- **状态与时长**：并进窗格右上角已有那行（`y3138@host` + 状态图标后面），
  形如 `idle 8s`，1 秒刷新，颜色按状态区分；**不单独占一行**（终端高度不变），非 TUI 不显示
- **提示符注入**：偏好设置里可选开关，只 `export PS1` 不改服务器文件；
  时机用「首段真实输出后 1.2 秒」+ 8 秒兜底，只注入一次（避免命令回显两遍）；
  带 `startCommand`（tmux attach 等）的会话不注入

验证：`test:electron` 扩到 24 条，新增状态行格式、注入开关、切回后状态行消失；
配色用 xterm 实际渲染色断言（light `rgb(230,230,230)` → tui `rgb(51,255,102)` → 切回恢复）。

## 2026-12-17 第三段：多主机总览

| # | 项 | 实现 |
| --- | --- | --- |
| 11 | 多主机总览 | 面板加「全部主机」，一次看所有已保存服务器上的 agent；每行标主机，动作按 agent 所在主机路由 |
| — | 后台监控覆盖全部主机 | 改为轮询 `/api/agents/fleet`，标题栏计数不再只算当前窗口 |
| — | SSH 连接池 | 按 `用户@主机:端口` 复用连接（空闲 90 秒关闭），6 秒轮询不再重复握手；实测冷启动 2.2s → 复用 1.1s |
| — | 扫描支持密钥认证 | 原来只传 password，私钥 / agent / keyboard-interactive 的主机扫不到；改用 `buildAuth` + TOFU 主机密钥校验 |

新增测试：`npm run test:panel` 增加多主机用例（24 条）。

## 尚未做

- 10 飞书远程审批
- 「前台」按钮的真机点击验证

## 2026-12-17 第一段

## 2026-12-17 真机验证结论（重要）

用真机 hermes（192.168.18.128）跑完了完整生命周期，全部通过：

```
0s   blocked（确认框：确认执行吗？ / 1.确认执行 / ↑/↓ 选择）
9s   working（批准后执行）
12s  idle（干完了，回到 agent2 ❯ 输入框）
```

App 里自动汇报（不需要把 agent 开在窗格里，只要连着这台主机）：

- `hermes-agent2 在等你确认（192.168.18.128）`
- `hermes-agent2 干完了，等你派下一个任务（192.168.18.128）`

### 真机上踩到并修掉的三个坑

1. **`ps -o pcpu` 是生命周期平均值**，agent 干完活后还挂着 20%，会被永远判成「工作中」。
   改成采样两次 `/proc/<pid>/stat` 自己算瞬时占用，并把子进程（hermes 的 python）算进同一 profile。
2. **hermes 的转圈是盲文点阵 `⠏` + 计时**，干活时画面一直在变；确认框里也有 `⠸ ❓`。
   所以「等待确认」必须排在「工作中」前面，并按实测文案补规则：
   `确认执行吗` / `? ❯` / `↑/↓ 选择` / `Tab 下一个问题` / `N. 确认|取消`。
3. **用户已经在输入框里打字**时提示符会变成 `agent2 ❯ <文本>`，原来识别不到，补 `agent\d* ❯`。

### 测试

- `npm run test:state` 29/29（含真实画面用例）
- `npm run test:report` 4/4（不需要 agent 窗格也能汇报）
- `npm run test:paste` 8/8、`test:ui`、`test:panes` 13/13、`test:notice`

### 下一步

- 调研结论见 [agent-management-research.md](./agent-management-research.md)
- **P0**：面板分组置顶（需要你 / 进行中 / 空闲 / 未启动）、多 agent 合并通知、标题栏计数、blocked 行内问题摘要
- **P1**：工作中追加指令（hermes 的「输入以引导本轮」天然支持）、一键审批（把确认框选项做成按钮）、完成归档、权限预设
- **P2**：每 agent 指定 cwd、飞书远程审批、多主机总览
- 多个 agent 同时跑时提示会连着弹；可以合并成「2 个 agent 在等你」这种汇总提示
- 系统通知需要用户授权（Electron 里默认 granted）
- 「前台」按钮还没在真机点过（会真的 attach 进 tmux）
