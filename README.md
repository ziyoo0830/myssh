# MySSH

一个用 **Electron + React + xterm.js** 写的 SSH 客户端，专门用来连远程服务器跑 AI agent（Claude Code、Codex、Hermes 等）。

后端是 Node.js + [ssh2](https://github.com/mscdex/ssh2)，真实 SSH2 协议、PTY、SFTP、主机密钥 TOFU；前端是 React，esbuild 打包。**整个 SSH 后端跑在 Electron 主进程里**，没有本地 HTTP 服务、不占端口、不需要单独的 node.exe。

---

## 功能

**连接**

- 真实 SSH2：密码 / 公钥（OpenSSH、PEM，可带口令）/ 键盘交互 / SSH Agent / 自动尝试
- 主机密钥 TOFU：首次连接记录 SHA256 指纹，变更时提示
- 会话管理：文件夹 + 会话树、新建 / 编辑 / 复制 / 删除、保存到 `sessions.json`
- 快速连接：不保存也能直接连一次

**终端**

- xterm.js 256 色，默认 SecureCRT Traditional 配色（白字黑底），字体 JetBrains Mono
- **TUI 皮肤**（偏好设置里切换）：黑底方角、等宽字体，终端自动改用绿字黑底（#33ff66），窗格右上角显示 `idle 8s` 这样的状态与时长
- 可选「连接时注入 TUI 提示符」：只对本次会话 `export PS1='[\u@\h \W]\$ '`，不改服务器文件；带启动命令（tmux attach 等）的会话不注入
- 左右 / 上下分屏，最多 8 个窗格，分隔线可拖动调比例
- 每个窗格右上角显示 **当前连接** 和 **代理状态图标**（工作中 / 等待 / 空闲 / 完成 / 异常）
- 查找、复制粘贴、链接点击、字号缩放、会话日志

**文件传输**

- `rz` 弹原生选择文件对话框，`sz` 直接下载到系统「下载」文件夹
- 传输时显示 SecureCRT 风格对话框：文件名、已传输、已用时间、速率、剩余时间、进度条
- 每个窗格独立的 SFTP 面板（浏览、上传、下载、新建目录、重命名、删除），传输按 8 MB 分块，不限制单文件大小

**Hermes 工作区**

`Ctrl+K` → **Agent 状态**，管理远端所有 agent：

- 自动发现 `~/.local/bin` 下的 `hermes`、`agentN`，后期新增 agent 无需改代码
- 每个 agent 跑在 tmux 会话 `hermes-<name>` 里，**SSH 断开、关客户端都不影响它继续工作**
- 结合 tmux 会话、进程、`capture-pane` 最近 14 行画面判断状态：工作中 / 空闲 / 等待输入 / 异常 / 未启动
- **面板分组**：需要你（确认框 / 报错）→ 进行中 → 空闲 → 未启动，组头带数量，需要人的永远在最上面
- **一键处理**：blocked 时直接显示问题原文（`确认执行吗？将运行：…`）和选项按钮，点一下就批准/拒绝
- **工作中追加指令**：给正在跑的 agent 发消息（排队），或「打断并发送」（先 Esc 再投递）
- **启动可配置**：指定工作目录、权限模式（默认 / `--yolo` 全放行 / `--checkpoints`）、`--worktree`
- **完成归档**：干完的 agent 自动收进「已完成」分组，重新开干自动复活
- 一键「前台」= `tmux attach`，首次自动创建会话
- 「停止」= `tmux kill-session`，直接结束这个 agent 的 tmux 会话
- **状态自动汇报**：agent 干完 / 等你确认 / 出错时弹提示（界面提示 + 可选桌面通知），不用一直盯终端
- 首次启动会介绍一次上面的汇报机制；桌面通知没开时面板里也有「开启通知」按钮
- 多个 agent 同时变化时合并成一条提示；标题栏显示 `(N) MySSH` 表示有 N 个需要你介入
- **多主机总览**：面板里点「全部主机」，一次看所有已保存服务器上的 agent（不开窗格也能看），每行标出所在主机；审批 / 发消息 / 停止自动发到对应主机
- 后台监控也覆盖全部已保存主机：SSH 连接按「用户@主机:端口」复用，每 6 秒刷新不会把登录日志刷爆
- 面板标题栏可**最小化**（只留标题）/ **最大化**（铺满窗口），每 4 秒自动刷新
- 带 `startCommand` 的保活会话断线后自动重连（最多 5 次，指数退避）

**界面**

- 无边框窗口，没有系统标题栏，整屏都给终端
- 欢迎页：已保存会话列表 + 快速连接 / 新建会话 / 退出
- 没有侧边栏：`Ctrl+K` 看 Agent 状态，其余操作走快捷键或终端右键菜单

---

## 快速开始

需要 Node.js 18+ 与 pnpm（或 npm）。只有桌面版：没有浏览器版，也不监听 HTTP 端口。

```bash
git clone https://github.com/ziyoo0830/myssh.git
cd myssh
pnpm install

node scripts/build-ui.mjs        # 构建界面到 public/app
node scripts/build-electron.mjs  # 打包 Electron 桌面版到 dist/MySSH-electron
node scripts/deploy-electron.mjs # 部署到 %LOCALAPPDATA%\MySSH-app 并更新桌面快捷方式
```

改完 `ui/src` 后重新 `build-ui` → `build-electron` → `deploy`，再启动 MySSH。

---

## 桌面版（Electron 单进程）

`node scripts/build-electron.mjs` 产出的 `dist/MySSH-electron/MySSH.exe`：

- SSH / SFTP / 代理后端跑在 Electron 主进程，界面通过 `app://` 自定义协议加载
- **不监听任何本地端口**，没有 `http://127.0.0.1:xxxxx`
- 会话、主机密钥、日志在 `%APPDATA%\MySSH\data\`
- 关闭窗口即退出，没有常驻服务

部署到固定位置并更新桌面快捷方式：

```bash
node scripts/deploy-electron.mjs
# 默认部署到 %LOCALAPPDATA%\MySSH-app，并指向桌面 MySSH.lnk
```

> 若环境里有 `ELECTRON_RUN_AS_NODE=1`，Electron 会以纯 Node 启动后立刻退出。包内 `start.cmd` 会自动清除该变量，也可以手动 `set ELECTRON_RUN_AS_NODE=`。

---

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+K` | Agent 状态面板（已连接时） |
| `Ctrl+N` | 新建会话 |
| `Alt+Q` | 快速连接 |
| `Ctrl+S` | 保存会话列表 |
| `Ctrl+W` | 关闭当前窗格（多窗格时）/ 标签页 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 下一个 / 上一个标签页 |
| `Ctrl+1` … `Ctrl+9` | 跳到第 N 个标签页 |
| **`Alt+1` … `Alt+9`** | **跳到第 N 个窗格**（从左到右、从上到下） |
| `Ctrl+Shift+D` / `Ctrl+Shift+E` | 左右分屏 / 上下分屏 |
| `Ctrl+V` | 智能粘贴：文件上传到 /tmp，大段文字存成 /tmp 下的 txt，普通文字直接粘贴 |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | 复制 / 粘贴 |
| `Ctrl+F` | 在当前终端中查找 |
| `Ctrl+Shift+S` | SFTP 面板 |
| `Ctrl+Shift+L` | 开始 / 停止会话日志 |
| `Ctrl+=` / `Ctrl+-` | 放大 / 缩小终端字体 |
| `Ctrl+Shift+P` | 会话属性 |
| `Ctrl+,` | 偏好设置 |
| `F11` | 全屏 |

---

## 目录结构

```
myssh/
├─ desktop-electron/   Electron 外壳（main / preload / app:// 协议 / WS 桥）
├─ server/             后端：SSH、PTY、SFTP、代理探测、持久窗格、Hermes 探测
│  ├─ api.js           路由（app:// 协议直接调用，没有 HTTP 服务）
│  ├─ ssh.js           SSH 会话、认证、PTY、SFTP、主机密钥、日志
│  ├─ hermes.js        远端 hermes/agentN 探测（tmux + 进程 + 画面）
│  ├─ agent-providers.js  提供方注册表：hermes / CLI agent、多主机扫描、连接池
│  ├─ agent-state.js   状态判定（画面 + CPU + 输出变化）
│  ├─ agents.js        代理远程探测与活动流解析
│  └─ store.js         会话与 known_hosts 持久化
├─ ui/src/             React 界面
│  ├─ components/      终端、分屏、SFTP、对话框…
│  └─ lib/             终端会话、快捷键、菜单动作、代理检测规则
├─ tools/etf-flow/     ETF 主力资金监控（独立工具，见其 README）
├─ public/             index.html + vendor/zmodem.js
└─ scripts/            构建、打包、部署、测试脚本
```

---

## 内部接口

界面通过 `app://myssh/api/...` 调后端，没有本地 HTTP 服务；路由在 `server/api.js`，
由 `desktop-electron/protocol.js` 在主进程里直接调用。主要接口：

```
GET  /api/health
GET  /api/sessions        PUT/POST 保存
GET  /api/known-hosts
GET  /api/hermes?host=…   远端 hermes 多 agent 探测
GET  /api/agents/scan?host=…   单主机 agent 扫描
GET  /api/agents/fleet         所有已保存主机的 agent（多主机总览）
POST /api/agents/stop|send|answer|launch
GET  /api/panes           POST 新建 / DELETE 关闭
GET  /api/agents

WS   /ws                  交互式 SSH（经 preload 桥到主进程）
WS   /ws/pane             服务端持久窗格（断线可回放）
WS   /ws/agents           代理状态与活动流
```

---

## 测试

```bash
npm test              # agent 状态判定（纯单元）
npm run test:detect   # 代理类型识别规则
npm run test:memory   # 窗格缓冲内存上限
npm run test:electron # 启动真实 Electron 应用跑端到端（app:// + IPC + 多主机面板）
```

---

## 已知限制

- 只支持 Windows 打包（Electron 产物为 Windows x64）
- ZMODEM 只支持 lrzsz 的 `sz` / `rz`，不支持 XMODEM / YMODEM
- 不支持端口转发、X11
