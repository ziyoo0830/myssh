# Orca 核心功能点调研

> 2026-12-18 · 来源：官方文档 `https://orca.org.cn/docs`（镜像）与规范站 `https://orca.dev/docs`
> 开源仓库：`stablyai/orca`（约 129k stars，macOS / Windows / Linux，免费开源）

---

## 一、一句话定位

Orca 自称 **ADE（Agent Development Environment，智能体开发环境）**，不是模型、不是 Git 替代品、也不是托管 VPS 产品：

> 每个任务 = 一个专属 git 工作树 + 一个专属智能体终端 + 一个专属浏览器标签页。

它解决的是「**同时跑多个 AI 编程智能体**」这件事：不 stash、不切分支、不打断思路，让 Claude Code / Codex / Cursor CLI 等在自己的沙盒里并行干活，然后在同一个界面里审 diff、批注、提交、开 PR。

**它不是什么**（官方明确）：
- 不是模型 —— 自带订阅，Orca 只做外壳
- 不是 Git 的替代品 —— 每个工作树都是真实 `git worktree`，可以 `cd` 进去用原生 git
- 不是托管 VPS —— 远程算力用你自己的机器和云账户（BYO cloud）

---

## 二、核心功能地图（6 大支柱）

| 支柱 | 一句话 | 关键能力 |
| --- | --- | --- |
| **1. 工作树隔离** | 每个任务是独立磁盘目录 + 独立分支 | git worktree、起始引用、共享目录、自动清理、项目组 |
| **2. 多智能体编排** | 30+ CLI 统一入口，并行跑、可监督 | 智能体选择器、状态点、原生聊天、休眠、编排、定时自动化 |
| **3. 以 diff 为中心的审查闭环** | 给 AI 代码加批注并回传，一键提交/PR | 差异查看器、行内批注、代码归属、action recipe |
| **4. 全栈工作台** | 终端/编辑器/浏览器/Diff 同权任意拆分 | Monaco、xterm.js、每工作树 Chromium、设计模式 |
| **5. 远程与算力** | 同一套抽象跑在 4 种算力上 | SSH 工作树、远程 Orca 服务器、云 VM、移动端遥控 |
| **6. 可编程性** | IDE 本身有 CLI，智能体能操控 IDE | `orca` CLI、编排 API、技能注册表、MCP |

---

## 三、支柱 1：工作树（Worktree）—— 一切的基础

**为什么是它**：并行智能体最大的风险是互相覆盖文件。Orca 用 `git worktree` 在磁盘上给每个任务一份真实仓库副本，**物理隔离**。

### 模型
- 每个仓库有一个 **基准引用（base ref）**，通常是 `origin/main`
- 每个工作树有一个 **起始引用（start-from ref）**，即它基于哪个分支
- 每个工作树有自己的分支、独立文件、专属智能体终端
- 删除工作树 = 移除目录 + 分支（需确认，支持 Force Delete）

### 每个功能的生命周期
```
创建 → 工作 → 审查 → 交付 → 归档/删除
```
1. **创建**：任务名、起始引用选择器、可选关联 GitHub/Linear/Jira/GitLab
2. **工作**：智能体终端、编辑器、浏览器、终端面板全部限定在此工作树内
3. **审查**：与起始引用对比的 diff、标注 AI 差异、代码归属
4. **交付**：提交、推送、开 PR、等检查，全部内联
5. **归档/删除**：一键移除工作树和分支

### 值得注意的设计
- **后台创建**：提交对话框立即关闭，`git fetch` + `git worktree add` 在后台跑，侧边栏显示进度行，不阻塞当前工作
- **起始引用选择器**支持：基准引用（快车道）、任意本地分支、特定 commit SHA、现有远程分支
- **gitignored 文件的三层补全**（这是工程上很实用的一点）：
  1. 设置 → 仓库 → **工作树共享路径**：从主检出具现化（macOS 用 APFS 克隆，否则符号链接）
  2. `orca.yaml` 的 `worktree.sharedDirectories`：提交进仓库的 gitignored 目录（如 `node_modules`、`.cache`），符号链接共享
  3. `.worktreeinclude`：要**复制**而非链接的 gitignored 文件（`.env`、`.vscode/settings.json`），仅支持字面量路径
- **生命周期脚本**：`orca.yaml` 的 `scripts.setup`（创建后跑）/ `scripts.archive`（删除前跑），全团队生效
- **项目组 + 文件夹工作区**：多仓库父文件夹可分组，文件夹工作区把任务源绑定到下方某个仓库
- **自动清理规则**：默认关闭，可预览将删除什么再启用；`orca workspace cleanup preview|run|report`
- **保留分支**：批量删除时若 git 因未合并提交拒绝丢弃，Orca 保留分支并提供「审查 N 个分支」步骤

---

## 四、支柱 2：多智能体编排

### 4.1 智能体接入（30+ 家，开箱即用）

内置选择器预配置，一键启动。文档列出约 40 个，重点几个：

| 智能体 | 集成深度 |
| --- | --- |
| **Claude Code** | 深度：用量、热切换、钩子、子智能体导航 |
| **Codex** | 深度：用量、热切换、每标签独立服务器 |
| **Cursor CLI** | 深度：OSC 状态检测 |
| **Muse Code / Grok / OpenCode / Pi / OMP** | 钩子、状态、原生聊天 |
| **DeepSeek Harness** | 自动设置、钩子、状态、问题、恢复（`dsh-tui` 配置） |
| **GLM-5.2 / MiniMax / Kimi / Copilot / Aider / Goose / Amp / Cline / Trae …** | 自动设置 |

> 官方口径：**「Orca 适用于任何 CLI 智能体」**——组合框只是在终端里启动一个进程。

### 4.2 默认权限：工作树即沙盒
新启动会**预填权限绕过标志**：
- Claude：`--dangerously-skip-permissions`
- Codex：`--dangerously-bypass-approvals-and-sandbox`
- Gemini / Cursor / Crush / Kimi / Rovo / Hermes / Copilot / Command Code：`--yolo`

设计理念：工作树是一次性的，智能体在自己的 checkout 里随便试，合并前挑或丢 diff 即可。
可在 **Settings → Agents → Agent Permissions** 全局切成手动；已自定义启动参数的智能体不会被覆盖。

### 4.3 状态感知（Orca 的差异化根基）

状态图标含义：
| 图标 | 含义 |
| --- | --- |
| 旋转图标 | 正在工作 |
| 琥珀色问号 | 等待你的操作（权限/输入），侧边栏「Needs You」计数同源 |
| 翡翠绿勾/点 | 已完成 / 安静活跃 |
| 红点 | 被阻塞、中断或失败 |
| 灰点 | 空闲 |
| 无指示器 | 普通 Shell，非识别的智能体 CLI |

**检测机制**：终端 OSC 标题序列 + Claude Code / Codex 等发出的**智能体钩子**（Orca 托管钩子，`orca agent hooks on|off|status`）。

> 这是它与「纯终端封装型工具」的核心分野：它**知道智能体是真完成了还是仅仅暂停了**，因此通知才准确。

### 4.4 智能体仪表盘（实验性）
跨工作树的看板，四列：**Needs You**（琥珀）/ **Working** / **Done**（绿）/ **Idle**（默认隐藏，可开）。
支持搜索、按项目/工作区状态/PR 状态多选过滤、窗口内或弹出式、卡片预览最后一条消息、点击直达实时终端。嵌套的 Codex/Claude 子智能体显示为可展开子行。

### 4.5 原生聊天（Native Chat）vs 终端 TUI —— 关键差异

这是 Orca 相对其他 ADE 的重要能力：

| 维度 | 结构化原生聊天 | 终端 TUI |
| --- | --- | --- |
| 会话状态存放 | **Orca 内部**，重启可恢复该标签页及对话 | 只存在于 CLI 进程/终端里 |
| 支持智能体 | 11 个：Claude、Codex、Grok、OpenCode(含2.x)、Pi、OMP、Antigravity、Copilot、Kimi、Cursor、Hermes | 其余全部 |
| WSL / SSH 会话 | 不支持，退回终端聊天 | 支持 |
| 互迁 | 标签页右键或会话历史 → **Resume in New Native Chat / Resume in New CLI**，原对话保持原样 | 同 |

聊天界面关键交互：
- `/fork` 从最新回复分叉、`/btw` 旁支提问、`/plan` 计划模式、`/clear` 同面板新对话、`/compact` 精简上下文、`/mcp` 管理 MCP
- **排队**：智能体工作时回车把消息排成卡片，轮次结束发送；可 Steer 进当前轮次、编辑、删除、拖动排序
- **Rewind to here**：把对话带回某时间点，消息退回编写器
- 后台任务条、Claude `TodoWrite` / Codex `update_plan` 渲染成内联清单、长对话消息轨道

### 4.6 会话历史与恢复（磁盘扫描 + 原生 resume）

**机制**：扫描各 CLI 留在磁盘上的会话记录，点 Resume 即以**相同 cwd、相同 session ID** 执行该 CLI 的原生恢复命令。

- 覆盖 **22 个 CLI**：`~/.claude`、`~/.codex/sessions`、`~/.local/share/muse/sessions`、OpenCode 的 sqlite、`.codebuddy/projects`、`~/.qoder/projects` 等
- 恢复命令按 CLI 定制：`claude --resume <id>`、`codex resume <id>`、`cursor-agent --resume <id>`、`pi --session <file>`、`acli rovodev run --restore <id>`
- 范围 Workspace / Project / All；**远程工作区只能浏览本地历史**，Resume 需在本地执行（可复制恢复命令到远端跑）
- 跨机器索引搜索（Settings → Session History → Search inside sessions），CLI 侧 `orca search`

### 4.7 智能体休眠（实验性）
**动机**：几十个工作树同时开，每个空闲智能体都还占着一个带模型会话的活 PTY。

**8 个条件全部满足才休眠**：done 状态、不在活动工作树、完成后无按键、属于 11 类可恢复智能体、空闲达窗口（默认 30 分钟，1 分钟~24 小时）、无移动端驱动、无未结编排分派、无残留子智能体。

**保存了什么**：只停 PTY，**不删会话记录**；恢复时用与 Session History 相同的 resume 标志 + 首次启动捕获的启动命令/参数/私有环境变量。

**不支持**：Cursor CLI、Hermes、Copilot、Trae（不可恢复类型）保持运行。

### 4.8 多账户热切换（Codex / Claude Code）
- 实现方式是**重写活动凭据指针**，不是重新认证 —— 所以是即时的
- 运行中的会话保留原账号直到重启，新启动的会话用新账号
- 托管账户用隔离家目录，`config.toml` 镜像；源文件损坏时沿用最后一次成功同步的设置
- 共享 MCP 服务器的登录状态在切换后保留

### 4.9 用量与速率限制追踪
状态栏统一展示 **11 类提供商**（Claude Code、Codex、Muse Code、Gemini、Antigravity、OpenCode、Kimi、MiniMax、Cursor、ZCode、GLM Coding Plan）：
- 5 小时 / 每日 / 每周窗口的重置时间
- 用量 > 80% 出现警告
- 余额（提供商报告时）、本地价格表估算成本（标记「inferred pricing」）
- 按**最紧迫度**排序；Detailed / Compact 两种视图

### 4.10 编排（Orchestration）—— 一个主智能体派生多个子工作树

Orca 的**结构化多智能体层**，五元模型：
| 概念 | 职责 |
| --- | --- |
| **Run** | 持久命名空间 + 协调器收件箱，**从不**调度或放置 worker |
| **Task** | 有 spec、依赖、状态：`pending\|ready\|dispatched\|completed\|failed\|blocked` |
| **Dispatch** | 一个任务在某终端上的一次尝试，是 `worker_done` 的**生命周期权威** |
| **Message** | `status` / `dispatch` / `worker_done` / `escalation` / `question` / `heartbeat` |
| **Decision gate** | 协调器拥有、解决前阻塞任务的问题 |

**首选受监督循环**：
```bash
orca orchestration run-create --objective "..."
orca orchestration task-create --spec "..." --task-title "..."
orca orchestration worker-start --task <id> --worktree new-child --name <name> --agent codex --setup run
```
- `--worktree new-child` 让子工作树在侧边栏**嵌套**在你的工作区下
- `--model` / `--effort` 做 per-worker 模型与推理强度覆盖
- 嵌套深度默认 **4**；停一个 worker 会同时停它的 helper

**协调器如何等待**：起完 worker 后**结束自己的回合**；worker 报告/提问/停止时 Orca 唤醒协调器；`orca orchestration check --run <id>` 排空 FIFO 邮件。

**worker 完成契约**（强制）：恰好发一次 `worker_done`，`--body` 写清做了什么/还剩什么，同时带 taskId 与 dispatchId 避免陈旧重试完成错误的 dispatch。

**联邦 worker**：`--on <machine>` 可把子工作树派到另一台电脑或配对服务器。

**三态区分**（工程上很讲究）：
- **Settled**：该 Dispatch 尝试已有结果
- **Ended**：会话休眠而非销毁，记录保留
- **Destroyed**：需要进程已消失的证据；沉默、超时、`unverifiable` **都不构成退出证明**

**权限提示**：worker 卡在权限提示时 escalation 点名该提示，**只有人能批**；用户可授权协调器代批（`approve --dispatch --prompt`）。

### 4.11 定时自动化（Automations）
按计划把一条提示词交给某个智能体，**不需要你手动打开工作树**。

```bash
orca automations create --name "Weekday triage" --trigger weekdays --time 09:00 \
  --prompt "Triage new issues and summarize blockers" --provider codex --repo my-repo --disabled --json
```

- **触发器**：预设 `hourly/daily/weekdays/weekly`，或 cron，或 RRULE（仅支持 `FREQ=HOURLY|DAILY|WEEKLY` + `BYDAY/BYHOUR/BYMINUTE`，其它部分被拒绝）
- **precheck**：`--precheck "gh pr list ..."` 退出码 0 继续，其它跳过（记为 `skipped_precheck`）；**手动 `run` 故意绕过 precheck**
- **会话复用**：`--reuse-session` 在上一个自动化终端里继续，而非每次空白开始
- **per-run 参数**：`--extra-agent-args="--model opus"`（只允许 model/effort 等安全项）
- **跨主机**：桌面 Automations 页汇总本机与已连接 Orca 主机的计划，Host 列标明存放与调度位置

---

## 五、支柱 3：审查与发布（以 diff 为中心）

### 5.1 差异查看器
- 每个工作树内置**与其起始引用对比**的差异视图；可从工具栏切到任意提交/分支/基准引用
- **组合差异**：涵盖已暂存 + 未暂存 + 未跟踪
- **三方视图 + 内联解决的合并冲突 UI**
- **按块或按行暂存**（可视化 `git add -p`）
- 图片差异（并排/滑块/洋葱皮）、HTML 侧边预览
- 快捷键：`j`/`k` 切文件、`n`/`p` 切代码块、`F7`/`Shift+F7` 切更改、`s` 暂存、`c` 评论

### 5.2 批注 AI Diff（最有价值的循环）
在任意 AI 代码行留评论 → 顶部 **Send to agent** 把所有评论组合成**一个带行锚定的单一提示词** → 选智能体或起新智能体。

- 悬停行槽出现 `+`；`Shift` 可扩选多行范围；支持 Markdown
- 评论**跨编辑跟随行**（diff 偏移时仍锚定原行）
- 设计理由：逐条发送会让智能体来回摇摆，批量发送命中率更高
- 复审：点 Resolve 折叠；再次 Send 时**未解决评论**进入下一批

### 5.3 代码归属（Attribution）
- 智能体**通过其工具向文件写入**时记录范围，差异查看器在**行号槽**标记 AI 生成行
- 人工修改后归属**切回人类**
- **只在本地，不提交进 git**；需要持久记录要导出差异元数据
- 价值：知道 PR 哪些部分值得细看，安全/合规审计可区分 AI 与人工代码

### 5.4 提交与推送
- 按块/按文件暂存 → 提交信息（**Generate with AI** 起草）→ Commit（`Cmd/Ctrl+Enter`）
- 预提交钩子照常运行；失败可 **Fix with AI**（智能体只拿到修复提示，不会被要求绕过钩子）
- **Push 落后时绝不静默强推**；重写历史后 `Force push with lease` 是显式独立操作，标签显示被替换提交数
- **Stack this PR above #N**（仅 GitHub）：堆叠 PR，原子堆叠合并失败关闭
- **Action recipe** 驱动所有 AI 文本操作（Settings → Git → Action recipes），模板变量 `{basePrompt}` `{branch}` `{stagedPatch}` `{linkedIssue}` 等

### 5.5 托管平台集成
| 平台 | 深度 |
| --- | --- |
| **GitHub** | 最深：PR、Checks、评论（8 种反应）、Issues、Projects 看板（拖卡片写回状态）、Actions 失败芯片 |
| **GitLab** | MR、Issues、流水线 Checks（含子流水线 trace）、可 Unlink/Link MR |
| **Bitbucket Cloud / Azure DevOps / Gitea** | PR 与 Checks 一起显示，无草稿 PR |
| **Linear** | 抽屉浏览/编辑/关联，**把 issue 内联图片注入智能体上下文**，`orca linear` CLI |
| **Jira** | Cloud + 自托管，多站点，普通词汇搜索（非 JQL），行内改状态/优先级/经办人 |

---

## 六、支柱 4：全栈工作台

### 6.1 布局模型：一切皆标签
```
标签页（Tab）→ 标签组（Tab Group）→ 窗格树（Pane Tree）
```
- **终端、编辑器、浏览器、Diff、PR 五类内容同权**，任意类型可与任意类型共存于同一窗格树
- 拖到窗格右边缘 = 左右拆分；底边缘 = 上下拆分；可嵌套
- 边界固定，缩放窗口不重排；**按每个工作树保存**
- 切换工作树会**整体交换窗格树**
- 终端内部还能再拆（向右/向下拆分终端）

### 6.2 终端
- **基于 xterm.js**（与 VS Code 相同的实现），**不是** Ghostty 内核；Ghostty 只用于首次启动**导入主题/字体/光标配置**
- 智能体终端标签显示身份与实时状态；Claude/Codex 可显示会话名
- **kitty 键盘协议**支持真实的 `Shift+Enter`/`Ctrl+Enter`
- **OSC 52 剪贴板写入默认开启**（让 tmux/Zellij/Neovim 的复制像本地一样）
- 浮动终端 `Cmd+Option+A` 全局呼出
- 快速命令（Quick Commands）：保存常用命令与**可复用智能体提示词**，全局/项目作用域
- 重置终端（不重启 Shell 就清除残留输入模式）
- 拖文件到终端 = 粘贴路径；macOS 截图可拖进 Claude Code 终端

### 6.3 编辑器
- **Monaco**（VS Code 的编辑器），定位是**「编辑器优先而非 IDE 优先」**——类型检查、linter 请在终端里跑
- **自动保存**：失焦 + 短暂空闲后保存，无脏状态圆点
- **保存前磁盘冲突检查**：文件被外部改动则暂停保存并弹横幅（对比/重新加载/保留我的编辑/覆盖）
- 保存时格式化（stdin→stdout 模式）；**SSH 托管文件暂不支持格式化器**
- 按主机隔离编辑器状态（同路径文件各自保留撤销历史）
- Git blame 状态项、Changes 视图模式（标签内 HEAD vs 工作树 diff）
- 语言支持含 Solidity、Twig、Quarto、R Markdown、Nim、Typst

### 6.4 富文本 Markdown
- 默认富文本打开，`Cmd-Shift-M` 切回原始 Monaco
- 斜杠菜单：标题、列表、代码块、**标注（GitHub alert）**、图片、mermaid、**折叠块**（保存为可移植 `<details>`）
- `[[` 触发 wiki 链接自动补全，插入相对链接
- 表格编辑（Tab 下移、Enter 下移、Backspace 删行）
- 选中文本加评审批注，绑定源范围
- **> 600 KB 的文件先开原始编辑器**保键入响应

### 6.5 查看器
HTML（沙盒预览，不暴露本地文件系统）、Mermaid、PDF（缩放跨重启记忆）、图片（**含 image-diff**）、音视频（SSH/远程流式）、**CSV 可就地编辑**（文件始终是唯一真实来源，≥1 MiB 转只读）、**Jupyter 带内核**（Shift+Enter 运行；**SSH 工作树中不能运行**）。

### 6.6 每个工作树独立的浏览器
- 窗格中嵌入的**真正的 Chromium 窗口**，带地址栏、历史、开发者工具
- 标签页作用域限于当前工作树；切换工作树恢复该树的标签与**滚动位置**
- **可一键从 Chrome/Edge 导入 Cookie**（Google 登录不导入，需直接在 Orca 登录）
- **浏览器配置文件**：每个配置文件有独立存储分区（Cookie/本地存储/缓存），配置文件间互不泄露；可配 User-Agent、视口
- 内存节省程序：不可见 4 小时后释放
- 远程工作区：默认**本机渲染**，但 HTTP/WS/DNS/回环流量仍经远程主机；可切 Server (streamed)

### 6.7 设计模式（Design Mode）—— 点 UI 元素提需求
**这是把「UI 元素」与「源码」关联起来的核心机制**：

点浏览器工具栏 **Annotate** → 光标变拾取器，悬停高亮 → 点击元素后捕获**四项**：
1. 该元素的 **HTML**（外部及其周围小范围结构）
2. **计算后的 CSS**（颜色、字体、间距）
3. 该元素的**裁剪截图**
4. **若有开发模式 Source Map 可用，则包含源文件及行号**

上述信息作为**附件发送到活动的智能体终端**，你只需输入想改什么。

- 标注抽屉：可先留多条笔记再一起发送；发送时默认给简短摘要，可选 **Include page details**
- 未发送的文本笔记在重载/重启后恢复
- 闭环：智能体改源码 → 热重载 → 再点选验证
- 智能体也可用 `orca tab annotations` 在你发送前读取

### 6.8 会话恢复
**恢复**：所有打开的工作树、每个工作树的标签与分屏布局（含嵌套）、**运行中的智能体进程**（守护进程持有 PTY，关闭窗口不杀进程，下次启动热重新附加）、终端回滚日志（含 Orca 关闭期间的输出）、聚焦的工作树与标签。

**不恢复**：守护进程随主机死亡 —— 重启、OS 更新、内核恐慌、强制断电会终止所有运行中的智能体。

> 没有「在新会话中打开」模式 —— Orca 总是恢复；要全新开始必须退出前显式关闭工作树。

---

## 七、支柱 5：远程与算力（4 种运行方式）

| 方式 | 谁拥有 runtime | 适用 |
| --- | --- | --- |
| **本地** | 你的桌面 | 默认路径，笔记本够快 |
| **SSH 目标** | **笔记本 Orca 拥有 runtime**，只借远端跑选定工作树 | 已有 SSH server/VPS，不想在机器上装 Orca |
| **远程 Orca 服务器** | **远端拥有完整 runtime**，为桌面/浏览器/移动/自动化保留共享会话 | 要常驻共享 runtime |
| **云 VM（按工作空间环境）** | 用完即毁的 VM/沙箱 | 每个任务要干净隔离 |

**一个安装内可混用**（本地 + GPU 主机 SSH + 类 CI 隔离配方）。

### 7.1 SSH 工作树的关键工程点
- 首次连接在主机上安装**受管 Orca 服务器**（自带固定运行时）——所以错误的 Node 版本或缺失构建工具不再阻碍连接
- **远程 PTY 托管在主机受管服务器上**，关掉桌面端不会杀会话；重开后会话以 attached 状态回到标签页，scrollback 完整
- 断线重连会重放滚动输出、从已渲染帧恢复全屏应用面板；**重连期间键入的按键按序恰好投递一次**
- 主机密钥验证对照 `known_hosts`，变更/撤销在索取密码**之前**拒绝并给 `ssh-keygen -R` 命令
- 端口标签 `Cmd+Shift+I` 扫描**工作区所在主机**的端口并一键转发
- **权限边界**：默认 SSH 主机上的 `orca` 只能触达该主机自己的终端；要允许其创建跨主机工作树需开 **Allow this host's orca CLI to control Orca**

### 7.2 远程 Orca 服务器
- 服务器拥有项目、工作树、终端、标签页、提供商账户、智能体会话；客户端只是 UI
- 最简单配置：两台机器 + Tailscale → 服务器「Share this computer → Another device → Tailscale 地址 → Create link」→ 客户端 Add server
- 无头 Linux：`orca serve --pairing-address <ip>`（Linux 上是 `orca-ide serve`）
- 服务化：`orca serve service install --port 6768`（LaunchAgent / systemd 用户单元），**服务绝不把配对链接写进日志**
- 每个配对客户端有独立**可撤销 token**；公网地址默认拒绝，除非显式 `--allow-public`

### 7.3 移动端伴侣
- iOS/Android，与桌面端**配对**后作为**遥控器**——桌面端拥有智能体会话，它刻意**不是**完整编辑器
- Agents 标签跨所有主机看状态；可回复（`continue`/`yes`/自由文本）、附图、听写
- 可查看改动、暂存、提交、读/加 PR 评论、解冲突、合并
- 推送通知镜像桌面端；可切智能体账户、消耗 Codex 速率限制重置额度
- 浏览器视图可切 Mobile 模式（请求手机尺寸响应式视口）

---

## 八、支柱 6：可编程性（IDE 即 API）

### 8.1 `orca` CLI —— 不是脚本工具，是「智能体可编程 IDE」的接口面
- **选择器**：`active` / `current` / `path:/abs` / `branch:name` / `issue:123` / `id:<id>`；远程 runtime 用 `id:<repoId>::<abs-path>`
- **主机**：`--host local` / `ssh:<target-id>` / `--environment <server-name>`
- **关键子命令族**：
  - `worktree ps|create|current|set|rm`（`--agent` `--prompt` `--setup` `--parent-worktree`）
  - `terminal list|read|send|wait|create|split`，其中 **`terminal wait --for tui-idle`** 是自动化关键
  - `agent installed|launch|list|read|send|wait`
  - `file open|diff|open-changed`
  - 浏览器 snapshot→act→snapshot：`goto` / `snapshot`（返回 `@e1` refs）/ `click --element @e3` / `fill` / `screenshot` / `set device`
  - `workspace cleanup preview|run|report`
  - `ports`、`search`、`linear`、`artifacts`、`emulator`、`skills`、`account`、`automations`
- **惯例**：一律 `--json`；优先用选择器而非解析 UI 文案；`terminal send` 只用于 shell/dev server/REPL，给智能体发消息用 `orchestration send`

### 8.2 工作树检查点（Worktree Checkpoints）
⚠️ **不是 git 快照/回滚机制**。它是**轻量状态注释**：
```bash
orca worktree set --worktree active --comment "fix implemented; running integration tests" \
  --workspace-status in-progress --json
```
状态值：`todo` / `in-progress` / `in-review` / `completed`。
约定：**第一行是动作**（发生了什么、在哪、下一步），写前先 `worktree current --json` 读一遍保留仍有效内容。

### 8.3 技能注册表（Skills）与 MCP
- 技能以**混合发现桩**发布：很短的 `SKILL.md` 只说**何时**用 Orca，真正命令在二进制里 —— **不会与应用版本脱节**
- 8 个技能：`orca-cli`、`orchestration`、`orca-computer-use`、`orca-linear`、`orca-emulator`、`orca-emulator-android`、`orca-per-workspace-env`、`orca-plugin-authoring`
- 载入实时指南：`orca skills get orca-cli` / `orca skills get orchestration --full`
- **自更新**：Orca 自己更新自己的技能，不需要 npx/Git/Node/网络；只重写**未被改动**的副本
- **跨主机共享**：`Skills → Share skills` 发布到未列出可撤销的链接；每个发布版本**不可变**
- **MCP**：Settings → MCP 服务器 添加端点，新会话即可用

### 8.4 计算机使用（Computer Use）
`orca computer` 让智能体控制**原生桌面应用**：列应用、读无障碍树、点击控件、设值、输入、滚动、拖拽、快捷键、截图。

- **snapshot → act → snapshot 是唯一正确循环**；元素索引只对最近一次 `get-app-state` 有效
- **默认拒绝危险快捷键**（`Cmd+Q`、`Alt+F4`、`Win+L` 等）→ `system_shortcut_blocked`
- **后台优先**：macOS 默认不前置应用、不移动指针，你可以继续工作；`--restore-window` 是例外且**必须问用户**
- Wayland 上合成输入到不了原生窗口

---

## 九、通知与「需要人」的工程化

这是 Orca 相对普通终端封装最有价值的设计之一：

- **触发条件**：智能体从**工作态转为闲置态**时 —— 系统通知 + 声音 + 状态标签
- **例外**：结构化聊天中**成功**的一轮只标未读，不发系统通知；失败/取消的轮次**不加**未读标记
- **常驻铃铛**：标题栏显示所有工作树未读数；macOS 上同一未读数以 **Dock 角标**呈现
- **按工作区静音**（仍显示小红点）、**按机器静音**（排除列表，新增机器默认仍通知）
- **智能体动态页（Activity）**：跨工作树、按线程组织的事件流，按状态分组、运行中的置顶 —— 定位是「离开一段时间后的**补看界面**」

---

## 十、官方「杀手锏」：三智能体并行竞速

文档自己称之为 Orca 的杀手锏（`/docs/recipes/parallel-agents`）：

1. 从**同一起始 ref** 建三个工作树：`fix-bug`、`fix-bug-2`、`fix-bug-3`
2. 每个启动**不同**智能体（Claude Code / Codex / Cursor CLI）
3. 把**同一段提示词**粘到三个智能体
4. **拆分面板**同时观察
5. 完成后逐一审查差异，对优胜者用**标注 AI 差异**
6. 从获胜工作树提交、推送、开 PR
7. 单击删除表现差的两个（工作树与分支一并移除）

**官方给的理由**：不同智能体会犯**不同的错误**；并行跑同一任务比顺序重试更便宜，并且把**分歧本身当作信号** —— 三者一致则答案大概率正确，产生分歧处就是难点所在。

**成本**：三份模型额度 + 三份分支与差异需人工裁决。

---

## 十一、平台与生态

| 项 | 内容 |
| --- | --- |
| 平台 | macOS 13.4+（arm64/x64）、Windows（setup.exe）、Linux（AppImage 推荐 / deb / rpm） |
| 安装 | `brew install --cask stablyai/orca/orca`；自动更新跟踪 stable，`Shift+点击` 含 RC |
| 许可 | 免费开源（仓库 `stablyai/orca`）；⚠️ 具体许可证类型未能验证（GitHub 抓取被 TLS 拦） |
| Linux CLI | 命令名为 **`orca-ide`**（避开 GNOME Orca 屏幕阅读器冲突） |
| 插件 | 第三方目录站（主题/编辑器/图标/面板/语言/游戏/VM 配方）；运行代码的插件需同意，**获批后完全访问你的计算机** |
| 遥测 | 可选；PostHog 美国端点；排除文件内容/提示词/响应/终端输出；三种退出方式（设置开关 / `DO_NOT_TRACK=1` / `ORCA_TELEMETRY_DISABLED=1`） |
| 企业版 | SOC 2 **Readiness**（就绪，非认证）；三种部署：本地优先 / 可自托管 / 无中间模型；纯「联系销售」，未公布价格 |

---

## 十二、横向对比与借鉴价值（对 MySSH）

已有的横向调研见 [`agent-management-research.md`](./agent-management-research.md)，这里只补本次挖到的、之前那份文档**没有**的三点：

1. **Orca 的「需要人」不是靠猜画面，是靠钩子 + OSC 标题**
   Orca 托管了智能体状态钩子（`orca agent hooks on|off|status`），并解决了「Orca 重启后钩子往死端口 POST」的问题（端点写盘 + 每次调用重新加载）。MySSH 目前靠 `capture-pane` 猜画面 —— 短期可用，长期天花板明显。

2. **编排（Orchestration）是 Orca 最被低估的部分**
   Run/Task/Dispatch/Message/Gate 五元模型 + 「协调器结束回合、Orca 唤醒、check 排空 FIFO」的驱动方式，是「一个主智能体派生多个子工作树」的正式机制。它不是给人类用的 UI 功能，是给**智能体**用的 API。MySSH 的「多主机总览」天然是它的超集场景。

3. **会话恢复的本质是「守护进程持有 PTY」**
   关窗口不杀智能体、重开热重新附加、连关闭期间的 scrollback 都在。这与 MySSH 用 tmux 保活是同一思路的不同实现 —— 印证了「保活层必须独立于 UI 进程」这个判断。

---

## 附：抓取说明

- `orca.org.cn/docs` 全部章节页抓取成功；`cli/reference` 在镜像站被截断，已用规范站 `orca.dev/docs/raw/<path>` 补齐（两站正文一致，镜像略滞后）
- `orca.org.cn/enterprise` 重定向到 `orca.dev`
- `github.com/stablyai/orca` 因 TLS 证书错误（`UNABLE_TO_VERIFY_LEAF_SIGNATURE`）无法抓取 —— **许可证类型未验证**
- 「browser-use 配置」在文档中无同名页面，实际对应 Settings → Browser、浏览器使用配置文件、CLI 浏览器自动化三块
- 「工作树检查点」页**不是** git 快照机制，文档中没有「创建检查点 → 回滚」命令
