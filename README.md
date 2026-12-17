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

- xterm.js 256 色，固定 SecureCRT Traditional 配色（白字黑底），字体 JetBrains Mono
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
- 面板标题栏可**最小化**（只留标题）/ **最大化**（铺满窗口），每 4 秒自动刷新
- 带 `startCommand` 的保活会话断线后自动重连（最多 5 次，指数退避）

**界面**

- 无边框窗口，没有系统标题栏，整屏都给终端
- 欢迎页：已保存会话列表 + 快速连接 / 新建会话 / 退出
- 没有侧边栏：`Ctrl+K` 看 Agent 状态，其余操作走快捷键或终端右键菜单

---

## 快速开始

需要 Node.js 18+ 与 pnpm（或 npm）。

```bash
git clone https://github.com/ziyoo0830/myssh.git
cd myssh
pnpm install

node scripts/build-web.mjs     # 构建界面到 public/app
node scripts/build-electron.mjs  # 打包 Electron 桌面版到 dist/MySSH-electron
```

开发时跑浏览器版：

```bash
node scripts/build-web.mjs --watch
node server/index.js           # http://127.0.0.1:52700
```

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
│  ├─ ssh.js           SSH 会话、认证、PTY、SFTP、主机密钥、日志
│  ├─ hermes.js        远端 hermes/agentN 探测（tmux + 进程 + 画面）
│  ├─ agents.js        代理远程探测与活动流解析
│  └─ store.js         会话与 known_hosts 持久化
├─ web/src/            React 界面
│  ├─ components/      终端、分屏、SFTP、对话框…
│  └─ lib/             终端会话、快捷键、菜单动作、代理检测规则
├─ public/             index.html + vendor/zmodem.js
└─ scripts/            构建、打包、部署、测试脚本
```

---

## HTTP API / WebSocket

给脚本和自动化用的（HTTP 模式与 Electron 单进程模式共用同一套 handler）：

```
GET  /api/health
GET  /api/sessions        PUT/POST 保存
GET  /api/known-hosts
GET  /api/hermes?host=…   远端 hermes 多 agent 探测
GET  /api/panes           POST 新建 / DELETE 关闭
GET  /api/agents

WS   /ws                  交互式 SSH
WS   /ws/pane             服务端持久窗格（断线可回放）
WS   /ws/agents           代理状态与活动流
```

---

## 测试

```bash
npm test              # 端到端冒烟测试
npm run test:ui       # React 界面无头 Edge 测试（ZMODEM、分屏、快捷键…）
npm run test:panes    # 多窗格 / 复制窗格 / 按窗格 SFTP
npm run test:real     # 真实主机回归（连接、命令、rz/sz）
npm run test:detect   # 代理状态识别规则
```

---

## 已知限制

- 只支持 Windows 打包（Electron 产物为 Windows x64）
- ZMODEM 只支持 lrzsz 的 `sz` / `rz`，不支持 XMODEM / YMODEM
- 不支持端口转发、X11
