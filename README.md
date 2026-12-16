# MySSH（Web 版）

独立运行的 SSH 客户端：无边框窗口、欢迎页会话列表、分屏终端、⌘K 命令面板。后端使用 Node.js + [ssh2](https://github.com/mscdex/ssh2) 实现真实 SSH2 协议，前端为 **React + xterm.js**（`web/src`，由 esbuild 打包到 `public/app`）。

![已连接](screenshots/02-connected.png)

## 功能

- **终端风格界面**：无边框窗口、会话列表、分屏终端、右键菜单、⌘K 命令面板。
- **React 前端**：界面由 React 组件实现，构建产物是静态文件，独立运行，不依赖任何桌面壳或外部框架。
- **分屏终端**：左右分屏、上下分屏、嵌套分屏，拖动分隔条调整比例；每个窗格独立 SSH 连接与代理状态。
- **⌘K 命令面板**：Ctrl+K 搜索并执行所有操作（新建会话、快速连接、分屏、SFTP、帮助…）。
- **Apple 风格**：macOS 交通灯、毛玻璃表面、SF 字体、浅色 / 深色 / 跟随系统主题。
- **真实 SSH 连接**：SSH2 协议、PTY 伪终端、窗口尺寸同步、keepalive 心跳。
- **认证方式**：密码、公钥（OpenSSH / PEM 私钥，可带口令）、键盘交互、SSH Agent、自动尝试。
- **主机密钥 TOFU**：首次连接自动记录 SHA256 指纹；密钥变化时提示并允许手动信任，可在「主机密钥管理器」中删除记录。
- **会话管理**：文件夹 / 会话树、新建、编辑、复制、删除、过滤、持久化到 `data/sessions.json`。
- **SFTP 文件传输**：浏览远程目录、上传、下载、新建目录、重命名、删除（单文件上限 64 MB）。
- **ZMODEM（lrzsz 的 `sz` / `rz`）**：服务器安装 lrzsz 后，终端里的 `sz file` 自动下载、`rz` 选择文件上传。
- **代理中心**：把已保存的 SSH 会话当作机器，远程扫描该机器上的 AI 代理（Claude Code、Codex、DSH、OpenCode、Aider、Gemini 等），查看工作状态和实时活动流。
- **窗格代理状态（Herdr 风格）**：每个窗格右上角用图标显示其中代理的状态（工作中 / 等待 / 完成 / 空闲），鼠标悬停可看代理名称；支持 OSC 7501 上报与屏幕内容识别。
- **OSC 7501 状态协议**：兼容 Herdr 的代理状态上报，终端标签页显示「工作中 / 等待 / 完成 / 空闲」徽标。
- **服务端持久窗格**：终端运行在服务端，关闭页面、刷新浏览器或换设备后，窗格与代理继续运行，重新打开自动附加并回放历史输出。
- **代理自动化**：HTTP API + `hc` 命令行（列出窗格、读写、发送按键、提交提示、等待状态），供脚本和其他代理调用。
- **屏幕状态检测**：对 Claude Code、Codex、OpenCode、Gemini 等，结合屏幕内容与 OSC 7501 判断 idle / working / blocked。
- **会话日志**：按标签页开关，写入 `data/logs/主机_端口_时间.log`。
- **终端体验**：xterm.js 256 色、6 套配色（Traditional / Classic 绿字黑底 / Solarized / Monokai / Ubuntu / Monochrome）、字体缩放、查找、可点击链接、复制粘贴、右键菜单。

| 欢迎页 | 已连接 |
| --- | --- |
| ![欢迎页](screenshots/01-welcome.png) | ![已连接](screenshots/02-connected.png) |

| 分屏（右上角显示连接信息与代理状态） | 会话属性 |
| --- | --- |
| ![分屏](screenshots/121-pane-host.png) | ![会话属性](screenshots/06-properties.png) |

| ZMODEM 传输 | 代理活动流 |
| --- | --- |
| ![ZMODEM](screenshots/13-zmodem.png) | ![活动流](screenshots/10-agent-feed.png) |

## 快速开始

需要 Node.js 18+。

```bash
cd myssh
npm install          # 或 pnpm install
npm run build:web    # 构建 React 界面到 public/app
npm start            # 默认 http://127.0.0.1:52700
```

浏览器打开 `http://127.0.0.1:52700`。

### 桌面版（Electron 单进程，推荐）

`dist/MySSH-electron/` 是**完全独立的桌面程序**：双击 `MySSH.exe` 即可，不需要浏览器、不需要单独启动后端、不需要 Node.js。

- SSH / SFTP / 代理后端跑在 Electron 主进程里，界面通过 `app://` 自定义协议加载，**不监听任何本地端口**（没有 `http://127.0.0.1:xxxxx`）；
- 会话、主机密钥、日志存放在 `resources\app\data\`，主进程日志在 `%APPDATA%\MySSH\logs\main.log`；
- 关闭窗口即退出，没有常驻服务。

重新构建：

```bash
npm run build:web
node scripts/build-electron.mjs
```

> 若环境变量 `ELECTRON_RUN_AS_NODE=1`（某些工具链会设置），Electron 会以纯 Node 启动而立刻退出；包内 `start.cmd` 已自动清除该变量，也可以手动 `set ELECTRON_RUN_AS_NODE=`。

### 界面布局

界面按「右侧全是终端」来排：窗口没有系统标题栏，底部状态栏默认隐藏，整屏高度都留给 SSH 窗格。

**窗口**

- 无边框窗口，没有系统标题栏，整屏都留给终端；
- 打开后是欢迎页：已保存的会话列表（点一行即连）+ 快速连接 / 新建会话 / 退出；
- 界面里没有侧边栏，其他操作统一走 `Ctrl+K` 命令面板。

**分屏**

在终端里右键：

| 菜单项 | 作用 |
| --- | --- |
| 左 / 右 / 上 / 下新建窗格 | 开一个空白窗格，显示和启动页一样的欢迎页（已保存会话 + 快速连接 + 新建会话），选一个会话就在该窗格连接；不想要了点右上角 × |
| 左 / 右 / 上 / 下 clone | 复制当前窗格的会话到新窗格 |
| SFTP 窗口 | 打开**这个窗格自己的** SFTP 面板，多个窗格可以同时开、互不影响 |
| 复制 / 粘贴 / 关闭窗格 | — |

关闭正在连接的窗格会弹确认框。

**文件传输**

终端里执行 `rz` 会弹出选择文件对话框，选好后开始上传；`sz` 直接下载到系统「下载」文件夹。传输时右下角显示 SecureCRT 风格的传输对话框（文件名、已传输、已用时间、传输速率、剩余时间、进度条、取消）。

**外观**

配色跟随系统深浅色；终端固定 SecureCRT 的 Traditional（白字黑底），字体 JetBrains Mono（缺失时回退 Cascadia Mono / Consolas）。状态栏默认关闭。

完整说明按 `Ctrl+K` 打开命令面板，搜索 **帮助…**。

### 连接真实主机

1. 点击工具栏「快速连接」，或「文件 → 快速连接…」（`Alt+Q`）。
2. 填写主机、端口、用户名，选择认证方式并填写密码 / 私钥路径。
3. 勾选「保存会话」可把会话保存到左侧会话管理器。

公钥认证的私钥路径是**运行本应用那台机器**上的路径（后端读取），不是浏览器所在机器。

## ZMODEM 文件传输（lrzsz `sz` / `rz`）

服务器安装 lrzsz 后，直接在该客户端的终端里使用：

- **下载**：远端执行 `sz 文件名`。客户端自动识别 ZMODEM 的 ZRQINIT，接收完成后保存到浏览器下载目录。
- **上传**：远端执行 `rz`。客户端显示「ZMODEM 上传：选择要发送的文件」提示条，点击「选择文件…」选择本地文件发送（受浏览器安全限制，必须由用户点击触发）。
- 传输数据走 SSH 终端流，ZMODEM 二进制通过 base64 在 WebSocket 上传输，兼容 lrzsz。

`sz 文件名` 会把文件下载到系统「下载」文件夹；`rz` 会弹出选择文件对话框，选好后上传到远端当前目录。

限制：不支持 XMODEM/YMODEM 回退；全屏应用（如 Claude Code）中的 `sz`/`rz` 需要先退出全屏界面回到 shell。

## 代理中心（远程代理监控）

参考 Herdr 的“多机器代理”思路：把已保存的 SSH 会话当作机器，连接后远程扫描机器上的 AI 代理，并查看它们的实时活动。

### 使用

1. 按 `Ctrl+K` 打开命令面板，选择「代理中心」。
2. 选择一台已保存的 SSH 机器，点击「监控」。
3. 左侧列出该机器上的代理（Claude Code、Codex、DSH、OpenCode、Aider、Gemini、Qwen、Cursor Agent、Goose、Amp）。
4. 点击代理查看最近活动（消息、工具调用、工具结果），每 3 秒自动刷新。

### 工作原理

- 通过 SSH exec 执行只读探测脚本：`ps` 进程列表、`/proc/<pid>/cwd`、最近 12 小时内 `~/.claude`、`~/.codex`、`~/.dsh`、`~/.local/share/opencode`、`~/.gemini` 等目录里的会话文件。
- 状态判断：会话文件 90 秒内有更新 → 工作中；否则空闲；进程已退出但会话文件较新 → 已结束。
- 活动流：`tail` 最近 120 行会话文件，解析 Claude Code / Codex 的 JSONL 事件（用户消息、助手消息、工具调用、工具结果）。
- DSH 的 `.jsonl.zstd` 会话：远端有 `zstd` 时自动解压，否则显示原始内容。

### OSC 7501 状态协议

终端支持 Herdr 使用的 OSC 7501 协议，代理只需输出：

```sh
printf '\033]7501;state=working:app=claude\007'
```

窗格右上角会显示「工作中 / 等待 / 完成 / 空闲」状态图标。

## 窗格代理状态（Herdr 风格）

参考 [Herdr](https://github.com/herdrdev/herdr) 的“每个窗格里跑一个代理”的交互：左侧「窗格」面板列出当前打开的终端窗格，显示其中的代理类型与生命周期状态，标签页和状态栏同步显示。

| 状态 | 颜色 | 含义 |
| --- | --- | --- |
| 空闲 idle | 绿 | 代理停在输入框，等待下一条指令 |
| 工作中 working | 黄 | 代理正在思考或执行工具 |
| 等待 blocked | 红 | 出现审批、权限或提问 UI，需要你确认 |
| 完成 done | 蓝 | 本轮结束，查看该窗格后回到空闲 |

检测顺序（与 Herdr 一致）：

1. **OSC 7501 上报优先**：代理输出 `ESC ] 7501 ; state=working:app=claude BEL` 时直接采用；30 秒内不被屏幕识别覆盖，用户开始输入后立即让位给屏幕识别。
2. **屏幕规则**：读取终端当前可见底部（不是回滚历史）的 40 行，按内置规则匹配。`blocked` 只在出现明确的审批 / 提问 / 权限 UI 时触发；已知代理没有命中规则时回退为 `idle`。
3. **完成转换**：`working → idle` 且用户尚未查看该窗格时显示 `done`；切到该标签页后回到 `idle`。

内置规则覆盖 Claude Code、Codex、GitHub Copilot CLI、Cursor Agent CLI、OpenCode、Pi、Droid、Devin CLI、Kimi Code CLI、Kilo Code CLI、Hermes Agent、Qoder CLI、Qwen Code、Letta Code、Grok CLI、Antigravity CLI、Amp、Kiro CLI、Maki、Gemini CLI、Cline、Aider、Goose、DeepSeek Harness 等；其他代理显示为通用 `Agent`。

附加交互：

- **桌面通知**：在「窗格」面板点击「通知」授权后，后台窗格的代理进入 `blocked` / `done` 时会弹系统通知；标签页标题会显示 `(N) MySSH` 计数，全部查看后恢复。
- **重命名代理**：双击代理名称或点击 ✎，可给该窗格里的代理起显示名（会同步到服务端）。
- **标记已读**：`done` 状态的窗格可点「已读」直接回到 `idle`。

命令行 / API：

```bash
hc report <paneId> --state blocked --agent claude --source custom
hc explain <paneId>
```

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/agents/:id/report` | 上报代理状态（Herdr report-agent 风格） |
| GET | `/api/agents/:id/explain` | 查看当前状态与检测依据 |

屏幕内容识别可识别 Claude Code、Codex、OpenCode、Gemini 等 CLI 的输出。

### 限制与路线图

- 当前为只读监控：不向代理发送输入，也不接管其 PTY。
- 后续计划：向代理发送指令、多机器并排视图、移动端布局（服务端持久窗格已实现，见下文）。

## 会话持久化与代理自动化

对齐 [Herdr TUI 文档](https://herdr.dev/zh-cn/tui/docs/) 中的「会话状态与恢复」和「智能体自动化」：

### 服务端持久窗格

- 终端不再绑定浏览器标签页，而是运行在服务端 `pane-manager` 中。
- 关闭页面、刷新浏览器后，重新打开 `http://127.0.0.1:52700` 会自动附加到仍在运行的窗格，并回放历史输出。
- 关闭标签页才会真正结束该窗格进程。

### HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/panes` | 列出窗格（状态、代理、主机） |
| POST | `/api/panes` | 新建窗格（host/port/username/auth） |
| GET | `/api/panes/:id/read?lines=80` | 读取窗格文本 |
| POST | `/api/panes/:id/input` | 发送文本 |
| POST | `/api/panes/:id/keys` | 发送按键（esc/enter/ctrl+c…） |
| POST | `/api/panes/:id/close` | 关闭窗格 |
| GET | `/api/agents` | 列出带代理状态的窗格 |
| POST | `/api/agents/:id/prompt` | 提交提示，可 `wait` |
| POST | `/api/agents/:id/wait` | 等待代理状态 |
| POST | `/api/agents/:id/keys` | 向代理发送按键 |

### hc 命令行

```bash
# 新建窗格
node scripts/hc.js open --host 127.0.0.1 --port 2222 --user demo --password demo --name demo

# 查看窗格与代理状态
node scripts/hc.js panes
node scripts/hc.js agents

# 读取 / 发送
node scripts/hc.js read pane_ab12cd34 --lines 60
node scripts/hc.js prompt pane_ab12cd34 "修复登录模块的错误处理"
node scripts/hc.js keys pane_ab12cd34 esc

# 等待代理进入等待输入状态
node scripts/hc.js wait pane_ab12cd34 --until blocked --timeout 120000
```

`hc` 默认访问 `http://127.0.0.1:52700`，可用 `CRT_URL` 覆盖。

### 与 Herdr TUI 的对应关系

| Herdr TUI | 本项目 |
| --- | --- |
| 窗格 / 标签页 | ✅ 标签页 + 服务端窗格（分屏窗格尚在计划中） |
| 分离并重连、历史回放 | ✅ 关闭页面 / 刷新后自动附加并回放输出 |
| 智能体状态（idle/working/blocked） | ✅ OSC 7501 + 屏幕内容检测 |
| 多机器 SSH | ✅ 会话管理器作为机器列表，代理中心远程扫描 |
| `herdr agent prompt/wait/read/send-keys` | ✅ `hc prompt/wait/read/keys` + HTTP API |
| 工作区、窗格分屏、插件、会话快照 | ⏳ 后续实现 |

## Hermes 多 agent 工作区

按 `Ctrl+K` 打开命令面板，选 **Hermes 工作区…**，可以看到当前主机上所有 hermes agent 的状态，并一键接入。

- **自动发现**：远端 `~/.local/bin` 下名为 `hermes`、`agentN` 的可执行文件都会列出来，后期新增 agent 不用改代码；
- **保活方式**：每个 agent 跑在 tmux 会话 `hermes-<name>` 里，SSH 断开、关掉客户端都不影响它继续工作；
- **状态判断**：结合 tmux 会话、进程和 `tmux capture-pane` 最近 14 行画面，区分工作中 / 空闲 / 等待输入 / 异常 / 未启动；
- **前台**：点「前台」会在新窗格里执行 `tmux has-session || tmux new -d -s hermes-<name> …` 再 `tmux attach`，第一次会自动创建会话；
- 面板每 5 秒自动刷新一次。

```bash
sudo apt install tmux      # 远端需要 tmux（Debian/Ubuntu 一次即可）
```
## 常用快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+N` / `Alt+Q` | 新建会话 / 快速连接 |
| `Ctrl+W` | 关闭当前标签页 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 切换标签页 |
| `Ctrl+1…9` | 跳转到第 N 个标签页 |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | 复制 / 粘贴 |
| `Ctrl+F` | 在终端中查找 |
| `Ctrl+Shift+S` | 打开 SFTP 面板 |
| `Ctrl+Shift+L` | 开始 / 停止会话日志 |
| `Ctrl+=` / `Ctrl+-` | 放大 / 缩小字体 |
| `F11` | 全屏 |

## 目录结构

```
myssh/
├─ server/
│  ├─ index.js        HTTP 静态服务 + REST API + WebSocket 入口
│  ├─ ssh.js          SSH 会话、认证、PTY、SFTP、主机密钥、日志
│  ├─ ssh-auth.js     认证与主机密钥校验（会话与代理监控共用）
│  ├─ agents.js       代理远程探测、状态与活动流解析
│  ├─ pane-manager.js 服务端持久窗格、SFTP、代理自动化 API
│  └─ store.js        会话与 known_hosts 持久化
├─ public/
│  ├─ index.html      React 页面入口（加载 /app/app.js）
│  ├─ app/            esbuild 构建产物（app.js / app.css）
│  └─ vendor/zmodem.js  ZMODEM 协议实现（浏览器端）
├─ desktop-electron/  Electron 单进程外壳（main / preload / app:// 协议 / WS 桥）
├─ web/
│  └─ src/
│     ├─ main.jsx        React 入口
│     ├─ App.jsx         界面骨架与布局
│     ├─ store.js        前端状态、动作、对话框与标签页管理
│     ├─ styles.css      界面样式（沿用经典终端布局）
│     ├─ components/     React 组件（终端、会话树、菜单、对话框、SFTP、代理中心等）
│     └─ lib/            终端、SFTP、代理、主题、图标、Herdr 检测规则
├─ scripts/
│  ├─ build-web.mjs   esbuild 构建 React 界面
│  ├─ demo-server.js  测试用模拟 SSH 服务器（shell + SFTP）
│  ├─ smoke-test.js   端到端冒烟测试
│  ├─ ui-test.js      React 界面无头 Edge 测试
│  ├─ multi-pane-test.js  多窗格 / 多 clone / 按窗格 SFTP 测试
│  ├─ real-test.js    真实主机回归测试（连接、命令、ZMODEM 上传下载）
│  ├─ agent-detect-test.js  代理状态识别规则测试
│  ├─ build-electron.mjs 打包 dist/MySSH-electron
│  ├─ deploy-electron.mjs 部署到 %LOCALAPPDATA% 并更新桌面快捷方式
│  ├─ hc.js           代理自动化 CLI
│  └─ dev.js          同时启动应用与测试服务器
└─ data/              运行时生成：sessions.json、known_hosts.json、logs/
```

## 安全说明

- 服务默认只监听 `127.0.0.1`。**不要**直接暴露到公网：应用本身没有登录认证，任何能访问该端口的人都能发起 SSH 连接。
- 保存的会话（包括密码、私钥口令）以明文存放在 `data/sessions.json`，与专业终端的加密存储不同；请不要把该目录提交到版本库或共享。
- 主机密钥采用 TOFU（首次使用即信任）策略，指纹保存在 `data/known_hosts.json`；密钥变化时会二次确认。
- 如需修改监听地址/端口：`HOST=0.0.0.0 PORT=8080 npm start`（仅在可信网络中这样做）。

## 已验证

`npm test` 会启动演示 SSH 服务器和 Web 应用，验证：

- HTTP 页面 / API 正常；
- SSH 握手、密码认证、PTY、命令执行、UTF-8 输出、窗口尺寸调整、心跳；
- 主机密钥记录与 `known_hosts` 持久化；
- SFTP 目录列举、上传/下载往返、新建目录、重命名、删除；
- 连接失败时的友好错误提示；
- 会话数据保存。
- 代理远程扫描（进程发现、会话关联）、活动流事件解析；
- 服务端窗格创建 / 分离 / 重新附加 / 历史回放；
- 窗格读取、代理提示、自动化 API。
- ZMODEM 下载（sz）与上传（rz）往返。
- 代理状态识别规则（`npm run test:detect`，覆盖 Claude Code / Codex / Gemini / DSH 的 working / blocked / idle 与完成转换）。

浏览器端使用无头 Edge 做交互测试（`npm run test:ui`，需要本机安装 Edge）：菜单快速连接、终端命令、会话属性、OSC 7501 状态徽标、窗格徽标、ZMODEM 下载与上传、取消上传后回到 shell、刷新页面后窗格恢复，页面无 JavaScript 错误。

多窗格与按窗格 SFTP（`npm run test:panes`）：四方向 clone、新建空窗格与关闭、命令只在被点中的窗格执行、两个窗格同时开 SFTP 且互不影响。

真实主机回归（`npm run test:real`）：读取 `%APPDATA%\MySSH\data` 里保存的会话，验证连接、命令、rz 上传、取消、sz 下载、进度条与终端无乱码。

## 已知限制

- SFTP 通过 WebSocket 以 base64 传输，单文件限制 64 MB。
- 暂不支持端口转发、X11、脚本自动化（菜单中为占位项）；ZMODEM 仅支持 lrzsz 的 `sz` / `rz`，不支持 XMODEM / YMODEM 回退。
- 不支持 SSH 证书认证与硬件密钥。
