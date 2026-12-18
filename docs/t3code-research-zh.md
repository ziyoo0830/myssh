# T3 Code 功能调研（中文要点清单）

> 抓取时间：2026-12-18。来源：https://t3.codes/zh 、https://t3.codes/ 、https://t3.codes/docs 及其子页面（官方 User Guide）。
> 抓取说明：`https://t3.codes/zh` 首页 200；`https://t3.codes/zh/docs` **404**（文档只有英文 `/docs` 一套，不随语言前缀本地化）；`https://t3.codes/docs` 及下列子页面均 200。首页文案与文档均取自官方站点，未做推断补充。

## 0. 抓取结果一览

- 成功：`/zh`（中文首页）、`/`（英文首页）、`/docs`（总览）、`/docs/install`、`/docs/thread-sidebar`、`/docs/composer`、`/docs/permission-modes`、`/docs/diffs`、`/docs/source-control`、`/docs/activity-log`、`/docs/subagents`、`/docs/portable-handoffs`、`/docs/terminal`、`/docs/browser`、`/docs/tools`、`/docs/project-settings`、`/docs/t3-json`、`/docs/multi-repo-projects`、`/docs/workflows`、`/docs/keybindings`、`/docs/keyboard-focus`、`/docs/remote-access`、`/docs/mobile-notifications`、`/docs/home-screen-widgets`、`/docs/guest-links`、`/docs/outside-agents`、`/docs/usage`、`/docs/managed-policy`、`/docs/cli`、`/docs/html-renders`、`/docs/faq`。
- 失败：`https://t3.codes/zh/docs` → HTTP 404（站点提示 "This page does not exist"，并给出正确入口 `/docs`）。
- 未抓（仅从目录看到标题）：`/docs/devices`、`/docs/snap-shot`、`/docs/voice-input`、`/docs/prompt-links`、`/docs/secrets`、`/docs/background-service`、`/docs/updating`、`/docs/diagnostics`、`/docs/telemetry`、`/docs/providers-*` 各 provider 页、`/docs/appearance`、`/docs/text-generation`、`/docs/custom-frontends`、`/docs/t3-connect-troubleshooting`、`/docs/thread-migration`、`/docs/welcome-page`。

## 1. 定位与总体架构：控制面（control plane），不是 harness

- **一句话定位**：T3 Code 是"编程智能体的开源控制中心 / control plane"，为已经装在本机或服务器上的智能体（Claude Code、Codex、Grok Build、Google Antigravity、OpenCode、Kiro、Pi、Muse Code、fx、任意 ACP agent）提供统一的桌面 / Web / 手机界面。
- **明确不是 harness**：FAQ 首条即回答 "Is T3 Code a harness? No."。harness 负责把 LLM 变成 agent（工具、执行循环、结果），T3 Code 只驱动这些 harness；**没有安装任何 agent 时无法工作**。
- **Host（Environment）与 Client 分离**：server 跑在持有代码和 provider CLI 的机器上（笔记本 / 工作站 / VPS），桌面 App、浏览器、手机都是 client，可同时连多个 environment。
- **Project**：指向 environment 上一个文件夹，可以是单个 Git 仓库、多仓文件夹（multi-repo）或普通文件夹；也可以开"无项目"的 scratch 线程。
- **代码不经过 T3 服务器**：代码与 prompt 从本机直连 provider。用 T3 Connect 时走 Cloudflare tunnel（`cloudflared` 在本机），T3 的中继只协调链路、不代理 HTTP/WebSocket 会话。
- **自带订阅（BYO subscription）**：不转售 token，也不设额度上限；用现有凭据接入（`claude auth login` / `codex login` / `opencode auth` / `muse login` / Google 登录等）。
- **前提条件**：host 必须保持唤醒；Git 可选但解锁分支、worktree、turn diff、一键 PR；不主打本地模型（仅可用 OpenAI 兼容端点如 Ollama 做线程标题这类轻量文本生成）。
- **客户端形态**：桌面（Electron）、Web（`app.t3.codes` 或本地）、iOS/Android；CLI `t3` 可起服务、做远程、跑后台服务。

## 2. 线程 / 会话管理模型（最核心的一套设计）

- **一任务一线程（thread）**：每个任务一个 thread，可在项目主 checkout 里跑，也可选 **New worktree** 给它独立分支和工作目录，让多个 agent 并行互不干扰。共享 checkout 的线程共用分支，因此有线程在跑时 T3 Code 会**阻止切分支**。
- **侧边栏分区**：Pinned / Active / Settled / Snoozed 四段，可拖动排序、可 pin；自定义顺序跨设备同步。
- **Working 区（beta，默认开启）**：未 pin 且正在运行、或在等 subagent / 被监视的 PR / monitor 的线程，会折叠进 Active 下方的 **Working** 区；结束、失败或需要你输入时回到 Active 顶部。
- **Thread groups（beta，Labs）**：按"共同目标"把线程分组，组内线程可跨项目、跨机器；agent 启动的新线程会自动加入发起者所在的组；subagent、side chat、委派任务、workflow step **不**进组。agent 可读写分组、给组选图标。
- **按项目分组（beta）**：`Settings → Labs → Boring sidebar (group by project)`，把 active 线程收进可折叠的项目文件夹；此模式下 Working 区和拖动排序被禁用。
- **Settle / Snooze / Archive 三态**（关键差异见官方表格）：
  - **Settle**：任务暂告完成 → 移到 Settled，仍可搜索，任何新消息会重新激活；会关闭空闲终端，并停掉 `stopOnSettle: true` 的 action。
  - **Snooze**：推迟到唤醒时间，**线程在后台继续干活**；遇到审批、提问、报错或新消息会提前唤醒；支持自定义预设、`Custom…`、`Indefinitely`。
  - **Archive**：移出侧边栏和搜索，进入 `Settings → Archive`，**拒绝新消息（含 agent 和定时任务）**直到取消归档。
  - 官方提示：定时任务指向的线程应 **settle 而非 archive**，归档会导致定时运行失败。
- **自动 settle**：默认 **7 天不活动**、或**关联 PR 合并/关闭**时由 server 自动 settle；应用全关也会执行。进行中的工作、待审批/待回答、agent 正在等待的后台任务会阻止自动 settle。可在 `Settings → Threads` 配置（含 "Keep threads with a PR"），单线程可用 `Auto-settle behavior → Never` 豁免。
- **拖动批量 settle**：从某线程的 Settle/Un-settle/Wake 按钮按住上下拖，选中连续区间批量操作（`Esc` 取消）。
- **离线操作**：离线时的 settle/snooze 先在本地排队（Pending / Waiting to sync），重连后同步；若期间远端已变更，以远端为准。
- **收件箱式入口**：`Cmd/Ctrl+K` 命令面板跨所有已连 environment 搜索线程（标题、分支、PR、项目、消息内容，支持 `"精确短语"`）；thread details 卡片显示 usage limits、subagents、运行中的 dev server 端口。
- **Side chat**：`/side <问题>` 或 `/btw <问题>`（或右侧面板 `+` → Side chat）开一个继承父线程上下文/目录/模型/权限的旁支问答，不污染主历史；结果可 `Add to chat` 或在父线程里 `@` 提及。
- **多开**：subagent、side chat、linked machine 的线程默认在右侧面板以 tab 打开（`Cmd/Ctrl`+点击或中键改为主视图）；桌面端可 **pop out** 成独立窗口（Labs，`thread.popout`）。
- **移动同一台机器**：idle 线程菜单 `Move to project…`，保留会话与链接，下一条消息在目标目录执行。

## 3. 多智能体支持与切换（Providers）

- **支持清单**：Codex、Claude、Grok Build、Antigravity、OpenCode、Kiro、Pi、Muse Code、fx，以及 ACP Registry agent（如 GitHub Copilot）。首页称"每周都有新的智能体接入"。
- **线程内切模型**：可在**线程进行中**切换 provider/model；`t3 thread configure` 保存后"当前 turn 保持原模型，下一个 turn 用新模型"，有 turn 运行时禁止换 provider。
- **模型选择器**：`mod+shift+m` 打开；`mod+shift+up/down` 在 picker 内切换 provider；`mod+shift+e` 选 effort（`ctrl+shift+,` / `ctrl+shift+.` 直接降/升）。
- **同一 prompt 跑多个模型**（Web/桌面，Git 项目）：在新建线程的模型选择器里 **Shift 多选**模型，发送后为每个模型各起一个线程 + 各自 worktree。
- **自定义模型**：`Settings → Providers → Models` 添加未列出的模型（Antigravity 除外，它用账号目录）；可在 server 的 `userdata/settings.json` 用 `providerInstances.<driver>.config.customModels` 重命名内置模型（全客户端生效）。
- **多实例/多账号**：同一 provider 可加多个 instance（不同账号、API key、自定义端点）；Claude 用 `CLAUDE_CONFIG_DIR`、Codex 用 CLI/shadow-home 支持多账号。官方**刻意不做自动多账号轮换**以免触发 provider TOS 封禁，但支持工作/个人双账号。
- **provider 能力差异**：各 provider 的权限模式、compaction、MCP OAuth、图片生成等能力不同，权限一节有对照。
- **会话重启**：新增/修改 skills、plugins、MCP server 后，需从命令面板执行 **Restart agent session** 才会生效。

## 4. 权限分级（Permission modes）

- **四档，按线程设置**：从 composer 的 `mod+shift+a` 或模型选择器的 **Permissions** 菜单切换：
  - **Supervised**：命令和文件改动都要审批。
  - **Auto-accept edits**：自动批准文件编辑，命令等其它动作仍可能询问。
  - **Auto**：用 provider 的自动审查批准常规动作，风险动作仍询问。
  - **Full access**：不再弹审批，直接跑命令和改文件。
- **默认值**：新线程默认 **Full access**（`Settings → Threads → New threads → Permissions`），项目可覆盖；管理员可用 managed policy 的 `maxRuntimeMode` 封顶。
- **权限模式不会阻止 agent 提问**：澄清性问题任何时候都会问。subagent 的审批请求会带名字冒泡到父线程，无需切线程。
- **记住审批**：Codex 请求运行 T3 Code 内置工具（如启动 delegate）时，可选 **Always allow in this project**，同项目新线程复用；在 `Settings → Tools → T3 Code tools` 撤销。
- **低于 Full access 的 push hook 提示**：agent 用内置 PR 工具开 PR 且 push 会执行本地 Git hook（`pre-push`、`reference-transaction`、`hook.<name>.command`）时，**每次都提示**并列出分支与 hook 文件/命令；**没有"总是允许"**，拒绝即取消 push。
- **provider 差异（重要限制）**：Auto 模式支持 Codex/Claude/Grok Build/Antigravity（视账号，可能回落 Supervised）/Muse Code/fx；**OpenCode 无等价能力会回落为询问**；fx 与 Muse Code **没有 Auto-accept edits**；**Kiro 只有 Supervised 与 Full access**；Antigravity 在 Full access 下仍可能弹原生审批；Codex 的组织 `requirements.toml` 若禁用 `danger-full-access`，Full access 不可用且已设的线程会以 Supervised 运行。
- **子智能体上限**：被委派的 subagent **永远不能超过父线程的权限模式**；linked machine 上的 agent 也不超过链路的 access level 或自身线程模式。
- **审批中的回复**：Claude 有待批审批时，直接打字回复会"拒绝并附反馈"给该 agent/subagent。

## 5. Subagent / 子智能体与委派

- **两类 subagent**：
  - **T3-delegated**：agent 调用 `delegate_task` 启动，**可指定另一个 provider/model、独立 git worktree、或 linked machine**；有**自己的 composer，可交互**；审批在子线程里发生并同时冒泡到父线程。
  - **Provider-native**：由 Claude、Codex、Grok Build、Antigravity、fx、Pi 内部派生；**只读**，要沟通只能给父线程发消息；审批带 subagent 名字冒泡到父线程。
- **指定委派模型**：prompt 里打 `@` + 模型名（如 `@opus` 或 `@opus:opencode`）即可指定委派目标，**不改变当前线程模型**。
- **追踪**：展开 work duration 选某个 subagent 看时间线（`Show more` / `Show less`）；移动端点折叠时长旁的 agent 数进 **Agents**；Web/桌面可用 **Lineage** 或右面板 **Subagents** tab（开启主动面板时新 subagent 会自动打开）。
- **停止与归档**：父线程 **Stop** 会同时停掉委派的 subagent；归档父线程前要等或取消活跃的委派任务。
- **PR 监视限制**：**subagent 不能 watch PR**，由父线程 watch。
- **跨机委派**：委派到 linked machine 会在那台机器上跑一个普通线程，完成后唤醒父线程；可只读实时围观而无需直接配对。

## 6. 工作区与 Git 管理（worktree / 多仓 / PR）

- **每线程一 worktree**：`New worktree` 给线程独立分支 + 工作目录；分支命名可选静态前缀（默认 `t3/`）、模型选语义前缀（`feat/`、`fix/`）或自定义指令，生成失败/冲突时回落到临时分支名。
- **worktree 细节**：submodule 递归/top-level/skip；sparse checkout（`worktreeSparsePatternsPath`，非 cone 语法，Git 2.35+）；worktree 存放位置可按机器设绝对路径；macOS 有 **Fast worktree checkout**（APFS copy-on-write，Labs beta）。
- **磁盘清理**：`Settings → Worktrees → Cleanup`（默认关闭，启动时/变更时/每小时跑）；触发条件含不活动天数、settle 后天数、PR 已合并、settled/archived 且无超出默认分支的提交；**活动会话与共享 worktree 永不删除**；"Keep worktrees with local changes" 默认保护未提交改动与未跟踪文件；可 `Delete now` 手动跑并查看删/留/孤儿项。
- **settle 时清理脚本**：`t3.json` 的 `"runOnSettle": true`（如 `cargo clean`）在线程 settle 时于其 worktree 执行，回收磁盘；服务端串行执行，成功关终端、失败保留。
- **多仓项目（multi-repo）**：项目文件夹本身不必是 Git 仓库；自动发现一层（及非仓库文件夹下再一层）的仓库；可用 `ignoreRepositories` 排除；外部目录可 `Add folder` / `.code-workspace` / `t3 project add <path> --track <folder>`（每机最多 128 个，删除不删文件）。
- **自定义 worktree 布局**：`t3.json` 的 `worktreeLayout.create/remove` 脚本，注入 `T3_PROJECT_ROOT`、`T3_WORKTREE_ROOT`、`T3_WORKTREE_PROJECT_PATH`、`T3_WORKTREE_BRANCH`、`T3_WORKTREE_BASE`、`T3_WORKTREE_REPOSITORIES`；必须用 `git worktree add` 创建、必须幂等；**命令串首次需人工批准**，agent 永远不能自行批准，且需 Full access 才能触发。
- **源码托管接入**：GitHub、GitLab、Forgejo/Gitea、Bitbucket、Azure DevOps、GitCafe、Cursor Origin、TanStack Source；issue 侧接 Linear、Jira Cloud。
- **PR 全流程**：从线程 Git actions 一键 commit → push → 开 PR，标题/描述/更新日志可 AI 生成（风格可配 Repository conventions / Custom instructions）；支持 draft PR、stack PR、amend PR，沿用现有 GitHub 授权。
- **PR 审阅**：Pull requests 页看 diff、评论、checks、commits、指派 reviewer；行内草稿评论提交前只在本地；有新提交时需 `Load new commits`；文件可勾选 viewed 并与 GitHub 同步。
- **PR watch / babysit**：server 每 **2 分钟**轮询，失败 checks、必需 checks 通过、他人新评论/评审、冲突、merge-queue 掉落、合并/关闭时唤醒 agent；被 watch 的线程留在 **Working** 且**永不自动 settle**；连续 10 次仅评论唤醒或 8 次读失败会自动停止。
- **Review guides（beta）**：让 Claude/Codex 在临时只读 checkout 里读 PR，产出"按顺序的导览"，标出 Look closely，机械性改动归到末尾；可 Rewrite guide。
- **GitHub stacks**：Merge stack（连同下方所有开放层一起合）、Rebase stack（自底向上更新远端分支，不改本地 checkout，可能重写历史并重跑 checks）。
- **跨环境 PR 共享**：默认关闭，可让可信 environment **Read PRs** 或 **Read and act**，凭据不离开本机。
- **重写（rewind）**：`Edit from here` 可只回退会话，或 **Revert files too**（恢复工作区到该消息前的 checkpoint，仅限 worktree 线程且无其他线程/会话共享该目录）。

## 7. 界面：分屏、diff、编辑器、终端、浏览器、设备

- **右侧面板（分屏核心）**：`+` 可开 Browser、Terminal、Files、Diff、Pull request、Linked items、Device、Side chat 等 tab；`Cmd/Ctrl+点击`/中键可在主视图打开；`mod+shift+t` 按顺序重开最近关闭的面板 tab。
- **Diff 面板**：来源选择器支持 **Turn changes**（仅该 turn 的编辑/提交/冲突解决，排除 pull/merge/rebase 带入的无关文件）、**Uncommitted**、**Changes**（对 base 分支全量比较）、**Commits**（最近 100 个本地提交逐个看）；`mod+f` 在 diff 内搜索（自动展开命中的文件）；多仓项目有 repository picker。
- **工作区文件**：从 agent 文件链接、文件选择器或 Diff 面板打开，可就地编辑（远程连接编辑需 `filesystem:write`）；支持语法高亮、Markdown/HTML/CSV/TSV 渲染与原样、PDF 预览、ZIP 浏览；**工作区外文件只读**。
- **行内评审评论**：在 diff 或文件里选中行留下评论，评论以 inline chip 挂到 composer，可跨多文件收集后一条消息发给 agent。
- **Diff 设置**：统一/分栏布局、色盲友好配色、隐藏空白改动、默认展开/折叠、turn 结束后主动打开 PR/变更面板、在 T3 Code 内打开 PR 链接（`Cmd/Ctrl+Click` 仍走外部浏览器）。
- **终端**：跑在 environment 主机上，重连后保留 scrollback；每个终端保留 **5,000 行 / 8 MiB**；`T3CODE_TERMINAL_SHELL` 覆盖默认 shell（不影响 agent 命令与项目脚本）；`Shift+PageUp/PageDown`、`Cmd/Ctrl+Shift+Home/End`、`Cmd+Shift+]`/`Ctrl+Alt+]` 切终端；Linux 主机上终端里打开的网页会落到内置浏览器 tab。
- **内置浏览器**：右侧面板 Browser，或点线程 **Servers** 里的 dev server；桌面本地环境原生跑，Web/移动/远程环境从主机 headless Chromium 流式传输（一次性下载约 **120 MB**）；可配 profile（可从 Chrome/Safari/Firefox/Zen/Helium 导入 cookie）、viewport（fill/freeform/手机平板预设+旋转）、缩放、明暗。
- **元素拾取与录制**：在页面上拾取元素或框选区域，作为 inline chip 进 composer；可从 tab 工具栏录屏（可配帧率、是否显示按键/鼠标点击）。
- **agent 浏览器能力**：`preview_*` 工具让 agent 开 tab、导航、点击、输入、读 accessibility snapshot、截图；`Settings → Browser → Agent browser access` 可关（关闭后也不再自动开启 Claude in Chrome）；agent 开的 tab 默认浮在聊天上，人要先点 **Take control** 才能操作。
- **视觉回复 / MCP Apps**：agent 可渲染自包含 HTML（图表、示意图、表格、图片拼贴、mockup）在回复上方，随明暗主题适配并在沙箱里跑；支持 MCP Apps 标准的 server 可在工具调用下方渲染交互 UI（Codex 与 Claude Code 2.1.301+），非只读操作、发消息、开链接、存文件前会询问。
- **Devices**（目录中）：iOS Simulator、Android Emulator、实体 Android、SSH device host、Simlock 池。

## 8. 消息输入与上下文（composer）

- **长度与粘贴**：单条最多 **120,000 字符**；粘贴 ≥32 KiB 会自动转成文本文件附件（`Cmd/Ctrl+Shift+V` 强制内联）。
- **附件**：每消息最多 **100 个文件**；图片每个 ≤10 MiB、总计 ≤80 MiB（HEIC/HEIF 转 JPEG，超大自动缩放）；其他文件（含视频）每个 ≤50 MiB，本机/直连 Tailscale 的 environment 可达 **2 GiB/个**；桌面端可直接把文件夹拖进 composer（只加路径、不上传、无大小限制）。
- **边跑边发（queue vs steer）**：`Settings → Chat → Follow-up behavior` 选默认 **Queue**（服务端留到下个 turn）或 **Steer**（注入正在跑的 turn，provider 支持时）；`mod+Enter` 执行相反动作；`Ctrl+Enter` / `mod+Shift+Enter` 立刻发最早排队消息；`Option/Alt+Up` 编辑最近排队的消息。
- **斜杠命令与 skills**：`/` 选命令、`$` 选 skill，`:skill-name` 当文本展开器把 skill 指令插入草稿；`/compact` 压缩上下文；`/clear` 在同线程开新 provider session（上方留 **New session** 分隔线）；`/usage-limits` 看当前模型配额快照。
- **`/goal` 目标模式**：Codex、Claude、OpenCode 2.2.5+ 支持 `/goal <criteria>`（如"packages/api 下所有测试通过"），agent 会跨 turn 持续工作直到达成；支持 `/goal clear`，Codex/OpenCode 还有 `pause`/`resume`。
- **上下文引用**：`@` 引线程（同 server 或 linked machine）、引项目路径、引模型；`#` 引当前仓库的 PR（数字匹配或文本搜索）；文件、终端片段、diff/文件评审评论、preview 标注、PR、线程都以 inline chip 出现在光标处，复制粘贴与 stash 都保留。
- **引用与引述**：选中 assistant 消息或计划里的文字点 **Cite**，可给 chip 加注释，点击跳回原文（计入长度上限）。
- **召回与编辑**：空 composer 按 `ArrowUp` 召回历史 prompt（含线程/机器提及），`ArrowDown` 前进；`Edit from here` 回退会话或连文件一起回退。
- **Prompt stash**：`Cmd/Ctrl+S` 暂存草稿+附件，空 composer 再按恢复（多个时打开菜单）；浏览器存储最多 **100 条**，永不过期；带上传文件的 stash 必须在原 environment 恢复，上传 24 小时过期。
- **建议下一条 prompt**：turn 结束后空 composer 显示预测消息（tab complete），`Tab`/`Right` 接受、`Esc` 忽略，移动端空格接受；每次建议消耗一次缓存的计划额度，预测不会调用工具；Codex 需 CLI 0.165+。
- **朗读**：`Read aloud` 支持系统语音、Grok TTS、OpenRouter、ElevenLabs、本地模型（Kokoro 约 220 MB 默认，Qwen3-TTS 1.7B 约 2.8 GB 最自然但需 GPU）；逐词高亮，点任意词从该处继续；本地模型文本不出 environment。
- **语音输入**：`mod+shift+d` 或麦克风按钮，音频留在设备上或只发往你选的 environment/provider。
- **移动端离线**：草稿附件本地留存、可离线排队，重连续传；草稿与排队消息能挺过 App 重启和 T3 Connect 登出（同账号登录后恢复）。

## 9. 通知与推送（桌面 / 手机 / Live Activity / 小组件）

- **前提三条**（缺一不可）：手机与 host 都登录 **T3 Connect**（仅直连/Tailscale 不会送后台推送）；host 的 `Settings → Sharing & access` 开启 **Publish agent activity**；手机 `Settings → Notifications` 开启 **Device Notifications**（Android 需 7.0+ 与 Google Play services）。
- **Live 进度**：iOS 开 **Live Activity Updates**；Android 16+ 开 **Agent Live Updates**（缺失时查 Live Update Settings），更老 Android 用 **Ongoing Agent Activity**；**完成结果最多保留 15 分钟**。
- **Android 静默实时更新（8+）**：保留 **Ongoing agent activity** 同时关掉系统的 **Agent alerts**。
- **iOS 小组件**：主屏/锁屏加 **Agent Activity** 小组件，**打开 T3 时刷新**，未完成项 10 分钟后标记 stale。
- **静音规则**：手机 App 在前台时普通提醒静音，但"在另一台设备上看线程"不会让手机静音。
- **Android 限制**：在系统设置里强行停止 T3 Code 会暂停推送，直到重新打开 App。
- **桌面端侧信号**：窗口标题可前缀 **Working / Needs approval / Needs your input**（`Settings → Chat → Screen reader window title`）；侧边栏折叠的组用"最紧急线程状态"代替计数，移动端用状态点，Working 与等待中的线程优先于未读结果。
- **Home Screen widgets（preview）**：让 agent 做小组件（如"我的开放 PR 和 CI 失败项""今晚比分"），agent 取数据并用文本、仪表、清单排版；在对话里点 **Add to Home Screen**（iOS 需手动加 **Custom Widget** 再按标题选）；支持**按钮**（开网页、给线程发消息、跑定时任务）、**可勾选清单**、**加减计数器**，改动在下次同步时回传主机让 agent 看到；需 `T3CODE_FEATURE_FLAGS=home_widgets` 且需下一版移动 App 才能放置。
- **Usage 小组件**：iOS/Android 可加 **Subscription usage** 小组件监控 Codex / Claude 配额。

## 10. 手机伴侣 App 与远程连接

- **手机是遥控器**：agent 在 host 上跑，**host 必须保持唤醒**；手机 App（App Store / Google Play）通过 T3 Connect 或配对链接连接。
- **T3 Connect（推荐）**：桌面端 `Settings → Sharing & access` 登录并开启；CLI/无头 host 用 `t3 up`（脚本用 `t3 up --connect --lan --yes`），`t3 status [--json]` 查状态；同账号设备自动加入并自连。注意桌面端关掉最后一个窗口会停本地 server，无人值守要用后台服务。
- **免在本机登录地加机器**：`t3 connect --for you@example.com` 打印验证码，7 天内在已登录设备批准（`t3 connect request status/cancel`）。
- **设备审批**：默认同账号任意设备可连；开启 **Require approval for new devices** 后新设备需出示 10 分钟有效的短码，由已有设备或 `t3 auth connect-device approve <code>` 批准，可随时 revoke。
- **多机上限**：免费 T3 Connect 账号最多连 **3 台 host**（手机和浏览器不计）；绑定付费 T3 Chat 后 Pro 提到 **10**、Premier 提到 **100**。
- **LAN / 私有网配对**：桌面开 `Network access` 生成一次性配对链接；CLI 用 `t3 up --lan` / `t3 serve --lan` + `t3 pair` 出二维码/链接（`t3code://pair` 直接唤起桌面端）；`app.t3.codes` 需 HTTPS 端点（T3 Connect 或 Tailscale HTTPS）；配对设备不活动 **30 天**需重新配对。
- **多路由自动切换**：一台 host 可同时有 LAN、Tailscale、VPN、公网、SSH、T3 Connect 多条路由，T3 Code 自动学习 LAN/Tailscale 路由、走最快可用路由，回家后切回高优先级；`Settings → Environments` 可排序/加路由；可对某条路由 **Pair directly** 摆脱 T3 Connect 依赖。
- **Tailscale HTTPS**：两端加入 tailnet 并启用 MagicDNS + HTTPS 证书；桌面开 `Settings → Sharing & access → Tailscale HTTPS`，CLI 用 `t3 serve --tailscale-serve` 或 `t3 pair --tailscale`。
- **负载均衡**：Web/桌面连 2+ 机器时可开 `Settings → Environments → Load balancing`，给每台设 **Prefer / Normal / Less often / Manual only**；常离线的机器（多数日子在线 <22 小时，用两天后判定）只在没别的机器能接时才被选中。
- **桌面托管 SSH**：`Settings → Environments → Add environment → SSH` 填 host 或 SSH alias，T3 Code 会把运行时下到远端 `~/.t3/runtime`、起/复用 server 并自动做端口转发；provider CLI 必须在**非交互登录 shell 的 PATH** 上。
- **跨机接力**：`Continue on another machine` 把线程连会话和代码（未 push 的提交、未提交改动、新文件）一起搬过去，在目标机新建同仓 worktree；`.env` 等被忽略文件留在原机，>50 MB 会要求先 push 分支；搬完原处变只读。也可让 agent 发起，但**只有你能确认**那张卡片。
- **Linked environments**：两台机器互联后，一边的 agent 可启动/发消息/委派/管理另一边的线程；链路**单向**（可勾选反向）、**不级联**、**30 天不活动过期**，可 revoke；访问边界受链路 access level 与线程自身模式双重限制。
- **只读围观**：打开 linked machine 上的任务或线程链接可在右面板实时只读跟随，点 **Connect to interact** 才配对操作。
- **Guest links**：把单个线程分享给队友（**无需账号**，一个浏览器、24 小时过期）；访客消息以 **Request** 形式出现，你点 **Send** 才会按其当前权限模式执行；访客**看不到** diff、文件浏览器，不能切模型/分支/回滚/回答审批；每条消息最多 4 个附件、共 10 MB。
- **scoped tokens**：`t3 pair` / `t3 auth pairing create` / `t3 auth session issue` 支持 `--scope`（如 `orchestration:read`、`source-control:write`、`filesystem:read`、`filesystem:write`、`terminal:operate`、`relay:configure`）。
- **桌面端纯远程模式**：关掉 `Settings → Environments → Local environment`，不起本地 server/WSL 后端/入站连接，只驱动远端 host。

## 11. MCP 外部接入（从 Claude Code / Codex / ChatGPT 访问线程）

- **能力**：把外部 agent（终端里的 Claude Code / Codex、ChatGPT、任意支持 OAuth 的 MCP 客户端）通过 MCP 连到你的 T3 environment，读项目/线程、启动与发消息、监控事件。
- **快速配置**：命令面板 `Cmd/Ctrl+K` → **Use T3 Code in another app (MCP)**（或 `Settings → Sharing & access`），选 App 按提示走；云助手（ChatGPT/Claude）要求 environment 已开 **T3 Connect**。
- **端点**：`https://<environment-address>/mcp`；无头 host 用 `t3 mcp url`（`--json` 可看是否走 T3 Connect）；`Settings → Sharing & access → MCP URL` 可复制裸端点。**OAuth 要求 `https://` 或 `localhost`**，纯 `http://` 的 LAN/Tailscale 地址无法完成 OAuth。
- **客户端命令**：Claude Code `claude mcp add --transport http t3 https://<addr>/mcp` + `claude mcp login t3`；Codex `codex mcp add t3 --url https://<addr>/mcp` + `codex mcp login t3`（无头加 `--no-browser`）；ChatGPT 加自定义远程 MCP server 用 OAuth（无需 client id/secret）。
- **授权分级**：首次连接需批准登录页（T3 Connect 账号、已授权浏览器，或 `Settings → Sharing & access` / `t3 auth pairing create` 的一次性配对码）。**Read only** 只能看项目/线程/provider/model；**Supervised → Full access** 还能启停与发消息，上限受授予的模式约束；管理 workflow run 或使用跳过审批的模式需要 **Full access**。登录有效期 **30 天**，可随时 revoke。
- **工具边界（重要）**：充当"运行中 T3 线程"的工具（`delegate_task`、`create_threads`、`request_secret`、`html_render`、`preview_*`、`device_*`、`t3_worktree_handoff`）**只在 T3 Code 内部运行的 agent 可用**；外部 agent 用 `t3_thread_launch` + `t3_thread_wait` / `t3_thread_read`，并需显式传 `projectId`/`threadId`（或 `t3_thread_list` 的 `allProjects: true`）。
- **MCP Events**：`io.modelcontextprotocol/events` 支持 bot 轮询、流式或 HTTPS webhook 订阅 turn、审批、guest、PR watch、workflow 事件；租约最长 1 小时，内存里缓冲最近 **1,000** 个里程碑；本地测试 webhook 需 `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1`。
- **主机脚本（无需 OAuth）**：在 server 本机 `t3 thread start . "..."`、`t3 thread send <id> "..." --wait`、`t3 thread show/configure/list`；支持 `--worktree <base-branch>`、`--title`/`--generate-title`、`--provider/--model`、`--option id=value`（如 `reasoningEffort=high`）、`-` 从 stdin 读；`--wait` 会打印回复，失败/停止退出 **1**，等待用户输入退出 **2**；`t3 thread list` 把提问中的线程标为 `needs input`，`send` 会回答该问题而不是排队新 turn。
- **反向：T3 作为 MCP 宿主**：`Settings → Tools` 可给 environment 的 agent session 加 MCP server（`userdata/settings.json` 的 `mcpServers`，名字小写、≤48 字符）；密钥用 `${NAME}` / `${NAME:-default}` / `${env:NAME}` 引用，标记 **Secret** 的值进 T3 的 secret store 而不落 settings.json；**Found in your agents** 可把 Claude/Codex/Grok Build/Kiro/Antigravity/fx 自己配置里的 server 一键复制过来（T3 从不改那些文件）；`disabledSkills` 可对 agent 隐藏 skill（仅 Claude/Codex/OpenCode 生效）；`projectSettingsOverrides` 可按项目增删/开关 server 与 skill。
- **MCP gateway（Labs）**：开启后由 T3 Code 自己完成 OAuth 登录，所有 agent 通过 T3 访问这些 server，登录信息不进 agent 配置；关闭时只有 Claude 与 Codex 使用 `oauth` 段。

## 12. 自动化：定时任务、Webhook、Workflows

- **定时任务**（`Settings → Scheduled tasks`，Web/桌面/移动）：周期任务用目标 environment 时区，**Once** 用本地时区（离线则重连后补跑）；目标可选 **New thread each run** / **One thread (continue conversation)** / **One thread (fresh session each run)**。
- **投递方式**：**Queue**（等当前 turn 结束，默认）或 **Steer or start**（能接就注入活跃 turn，审批/提问/压缩/队列暂停期间排队）；线程 idle 时两者都会起 turn。
- **Quiet runs**：成功但无回复的运行（如检查没发现问题）直接把线程移到 Settled 且不发完成提醒，但 pinned / snoozed / 关了自动 settle / 正在 watch PR / 等你的线程会保留。
- **Webhook 触发**：任务调度选 **On webhook**，公网 URL 需 T3 Connect 隧道，`Rotate` 可作废旧 URL；prompt 占位符 `{{body.path}}`、`{{headers.name}}`、`{{query.name}}`、`{{body}}`、`{{request}}`。
- **不可信输入防护**：占位符值被包进 `<webhook-data-…>` 标签，且 `$`/`@`/行首 `/` 会被中和，防止 payload 触发 skill 或命令；可开 **Require signature** 验 HMAC（GitHub 用 `x-hub-signature-256`、hex、`sha256=` 前缀）；支持 filter（全条件匹配）、去重键（重复请求忽略 7 天）、合并键（10–3600 s 窗口，默认 120 s，合并后限流 60 次/分 → 429）；离线时可缓冲最多 24 小时；`Deliveries` 可看最近 payload 与渲染后的 prompt。
- **Workflows（Labs）**：可持久化的 TypeScript 脚本，把 agent、代码步骤、定时、webhook、issue/PR 触发、人工审批串成多阶段运行，**每步 checkpoint**，server 重启后从断点续跑；放 `~/.t3/workflows/`（或 `T3CODE_WORKFLOWS`），server 热重载。
- **写法**：`T3`、`Effect`、`Schema`、`Option` 是全局、无需 import；`step`、`ask`、`stop`、`title`、`within`、`every`、`daily` 等；版本化时保留旧版本定义直到其运行结束，靠 bump `version` 并存。
- **并发**：`concurrency: 4` 限整条 workflow；`within("builders", { limit: 4 }, ...)` 做步骤池（`limit: 1` 当锁），等待中显示 Queued 且 FIFO。
- **CLI**：`t3 workflow start <name> --input '<json>' --key <key>`（`--key` 跨重试与版本去重）、`list`、`show`、`resume`、`cancel`、`questions`、`signal`、`withdraw`、`hooks`、`store`（跨运行共享状态）。
- **可靠性限制**：只有启动它的 server 在线时运行才推进；失败代码步骤按 5/20/80 分钟自动重试；失败/超时的 agent 步骤暂停等人工 resume；取消会永久停掉活跃 agent turn 与子运行；每个 workflow 最多保留 500 条被跳过的顶层运行。

## 13. 配置体系与项目级约定

- **两层设置**：**device 偏好**（外观、确认、快捷键偏好、保存的 PR 视图，按浏览器/设备存）与 **server 设置**（Threads、Worktrees、Source control、provider 配置、定时任务，按 environment 存）。
- **继承顺序**：`项目覆盖` → `环境设置` → 仓库内 `t3.json` → `内置默认`；设置页顶部 "Applying settings for …" 可选 **All environments**（批量改，离线环境保持原值，不一致处显示 Mixed）或单个项目；层叠图标可看继承链、跳到覆盖它的项目、`Reset all`。
- **`t3.json`（签入仓库）**：`iconPath`、`defaultThreadEnvMode`（`local`/`worktree`）、`worktreeSubmodules`、`worktreeSparsePatternsPath`、`ignoreRepositories`、`worktreeLayout`、`scripts`（最多 50 条 action）。
- **Project actions（scripts）**：`name`、`command`（在项目根的 T3 终端跑）、`icon`（play/test/lint/configure/build/debug）、`runOnWorktreeCreate`（agent 发起的 worktree 在低于 Full access 时**跳过**）、`async`、`stopOnSettle`、`runOnSettle`、`previewUrl`（桌面端在应用内浏览器打开）、`autoOpenPreview`；可从线程详情、命令面板或键位 `script.<id>.run` 触发。
- **多仓注意**：多仓项目**只读项目文件夹的 `t3.json`**，嵌套仓库的会被忽略。
- **快捷键文件**：`~/.t3/userdata/keybindings.json`，JSON 数组，每条形如 `{ "key": "mod+g", "command": "terminal.toggle", "when": "terminalFocus" }`；启动时补新默认但不覆盖已改；非法规则忽略，整文件解析失败回落默认。
- **`when` 条件**：`terminalFocus`、`terminalOpen`、`previewFocus`、`previewOpen`、`rightPanelOpen`、`modelPickerOpen`、`usagePageOpen`、`composerFocus`、`draftThreadRoute`、`turnRunning`、`composerEmpty`、`editableFocus`、`isMac`、`isWeb`、`isDesktop`；支持 `!`、`&&`、`||` 与括号；未知键为 false。
- **优先级**：`keybindings.json` 里**最后一条匹配的规则胜出**（跨命令也一样），具体规则放后面。
- **上下文便携交接（portable handoffs）**：切 provider、可移植重启、或 fork 一个 provider 无法原生 resume 的线程时，T3 Code 会**预算化**地转移历史；长会话优先保原始需求、近期 turn（含中断 turn 的部分成果）与关键活动；**新 prompt 永不被裁剪**；推理轨迹、原始工具调用状态、附件不复制；被省略的历史会留引用让 agent 按需读取。历史预算 `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` 默认 **16000**（1024–64000），导入历史另有 64,000 字节上限；模型未报容量时按 128k 窗口估算、保守按 1 token/UTF-8 字节、每图 8192 token、每附件 4096 token。

## 14. 快捷键（常用）

> `mod` = macOS 的 `Cmd`，Windows/Linux 的 `Ctrl`。完整清单在 `Settings → Keybindings`，可 `Unassign` 释放默认键。

- **命令面板** `mod+k`；线程内搜索 `mod+f`；`mod+[` / `mod+]` 前进后退页面。
- **新线程** `mod+alt+n`（无项目）；后台起线程 `mod+alt+Enter`；发送并跳到下一条 `mod+Enter`（idle 线程时）；执行相反的 queue/steer 动作 `mod+Enter`（运行中）。
- **模型** `mod+shift+m`（picker 内 `mod+shift+up/down` 切 provider）；**effort** `mod+shift+e`；**权限** `mod+shift+a`；**工作区模式** `mod+shift+x`（`mod+shift+l` 直接复用上一个 worktree）；**Git 分支** `mod+shift+g`；**host/environment** `mod+shift+h`。
- **语音听写** `mod+shift+d`（`Esc` 丢弃）；**引用选中文本** `chat.citeSelection`（默认未绑定）。
- **复制引用** `mod+shift+c`（有 PR 拷 PR URL，否则拷线程 chip 链接）、`mod+shift+k`（拷 PR 的 `#number`）。
- **Usage** `mod+u`；Usage 页内 `C`/`T`/`L` 切成本/Token/限额，`mod+Shift+1..4` 切 24h/7d/30d/90d。
- **停止** `Escape`（`thread.stop`，无对话框/菜单/Find/输入框聚焦时）；**撤销侧边栏操作** `mod+z`（5 秒内，含连续同类操作）。
- **最近线程** `ctrl+tab` / `ctrl+shift+tab`（桌面默认开启；浏览器占用该组合需另绑）。
- **焦点遍历** `F6` / `Shift+F6` 在侧边栏、会话、composer、面板间循环（浏览器里用 `mod+F6`）；侧边栏内 `Tab`/`Up`/`Down`/`Enter`/`Right`/`Left`、`F2` 重命名、`Shift+F10` 开菜单。
- **保留键**：`mod+w`（桌面关终端/面板 tab，Web 被浏览器拦截）、`mod+shift+t`（重开最近关闭的面板 tab）、`sidebar.toggle` 在终端内忽略 `Ctrl+B` 以保留 tmux 前缀。
- **退出确认**：`Cmd+Q`/`Ctrl+Q` 默认 **Hold**（按住 1.2 s 或 500 ms 内按两次），可改 Direct / Double press。
- **iPad/Android 外接键盘**：iPad `Cmd+1..9` 开前 9 个可见线程、`Cmd+K` 命令面板、`Cmd+Shift+H` 切 host；Android 用 `Ctrl` 代替 `Cmd`。

## 15. 用量、隐私与企业管控

- **Usage**：侧边栏 **Usage** / `mod+u`，聚合 Codex、Claude Code、Grok Build、OpenCode、Antigravity、Pi、Muse Code 的历史；显示 token、缓存命中率、按 API 等价费率估算的成本（**不是**你的订阅账单）、Premium 加速附加费、provider 自报的 Other 成本。
- **用量访问与保留**：首次打开会问纳入哪些 agent（`Settings → Providers → Usage access` 可改）；server 默认保留 **92 天**（`usageHistoryRetentionDays` 可改，视图最多看 90 天）。
- **Limits 池化**：`Usage → Limits` 跨 environment 与 hub 池化订阅配额，并对同一账号多机登录去重；`/usage-limits` 可在 composer 里查当前模型快照；可 `Use reset` 兑付 Codex/Claude 的 banked reset credits（macOS Keychain 登录的 Claude 不可用）。
- **自定义价格与映射**：`Usage → Model prices` 设 USD/百万 token（输入/输出/缓存），或用 **Map to** 把预览/别名模型并入目标模型；`usageModelFilter` 的 include/exclude 在 Map 之前生效。
- **Hub 与 HTTP 配额源**：`Settings → Providers → Usage providers` 可接 CLIProxyAPI hub（URL + management key，池化 Codex/Claude/Grok），或接一个返回 `{version, accounts:[{id,label,providerInstanceId,windows:[{id,kind,label,usedPercent,resetsAt}]}]}` 的 GET 端点（`kind` ∈ session/weekly/monthly/other）。
- **遥测**：只发基础产品用量事件（provider、model、token 总数，**不含 prompt 与文件内容**）；用 `T3CODE_TELEMETRY_ENABLED=false` 或 `DO_NOT_TRACK=1` 关闭；可 OTLP 导出。
- **Managed policy（企业）**：JSON 策略经 MDM/GPO 下发（macOS device profile `com.t3tools.t3code` 或 `/Library/Application Support/T3Code/policy.json`；Windows GPO/`HKLM\SOFTWARE\Policies\T3Tools\T3Code` 或 `C:\Program Files\T3Code\policy.json`；Linux `/etc/t3code/policy.json`），**只在启动时加载**；`t3 policy check` 校验、`t3 policy show` 查看、`t3 policy templates <dir>` 生成 mobileconfig/admx/adml。
- **可锁的能力**：`settings.<path>.value/locked`（锁定后覆盖项目覆盖）、`limits.maxRuntimeMode`（封顶权限模式）、`clients`（`desktop`/`local-browser`/`remote` 子集，去掉 `remote` 会只留 loopback 并撤销已配对设备）、`connect: false`、`webhookTasks`、`browserCookieImport`、`previewTunnel`、`worktreeLayoutCommands`、`linkedEnvironments`、`telemetry`、`providers.allowedDrivers`（`codex`/`claudeAgent`/`cursor`/`opencode`/`antigravity`/`fx`/`kiro`/`pi`/`muse`/`acpRegistry`）、`providers.instances`（含 `locked`）、`updates.mode/feedUrl/allowNightly`。
- **策略红线**：策略不可读、非法、含新版本未知键、或与另一策略源冲突时，T3 Code **拒绝启动**；设了 `maxRuntimeMode` 后用户不能再改 provider 启动参数（binaryPath、launchArgs、config home、env），需在策略里钉住。
- **策略不覆盖**：provider CLI 自身设置、WSL（Windows 托管桌面会禁用其 WSL 环境；WSL 内手动起的 server 读该发行版的 `/etc/t3code/policy.json`）、本地管理员改二进制、以及用户用外部工具做端口转发。

## 16. 定价与开源协议

- **T3 Code 本身免费**（"Nothing. You pay your own model/agent providers."），不转售 token、不设额度上限；用你自己的 Claude Code / Codex 等订阅即可（FAQ 明确"可以用 Claude Code 订阅"）。
- **T3 Connect 免费额度**：每个账号最多 **3 台 host**（手机和浏览器不计）；绑付费 T3 Chat 后 Pro → 10 台、Premier → 100 台。也可自托管或用 LAN/Tailscale。
- **协议**：**MIT**，覆盖**源代码**；**不含** T3 Code 的商标、名称、wordmark、logo 与图标。公开 fork 或构建必须使用自己的品牌，并明确声明"非官方、与 T3 Tools, Inc. 无关联"（见 `TRADEMARK.md`）。
- **可 fork 程度**：官方鼓励 fork 改 UI、接自己的工具/模型/工作流、自托管或改名分发；文档还提供 **Custom frontends on desktop**（热重载某个 worktree 或用自己的构建）。
- **规模宣传**：首页称 500,000+ 开发者、GitHub **104k+** stars（属营销口径，非文档事实）。
- **合规立场**：FAQ 称"用订阅不会被封"，T3 Code 保持在 Claude Code、Codex、Google Antigravity、Grok Build 与官方 ACP 绑定的 TOS 之内；并**故意不做**自动多账号轮换以避免封号风险。

## 17. T3 Code 最值得借鉴的 5 个设计

1. **Host/Client 彻底分离的"控制面"定位**：server 只跑在持有代码和 CLI 的机器上，桌面/Web/手机都是瘦客户端，一个 environment 可被多端同时驱动；再叠加多路由自动切换（LAN/Tailscale/T3 Connect/SSH）与"哪条最快走哪条、回家切回直连"的策略。这套抽象让"远程 + 手机"不是附加功能，而是架构的自然结果。
2. **线程三态（Settle / Snooze / Archive）+ Working 区**：把"完成""稍后""收起"拆成三个语义不同的动作——Settle 保留可搜索且可被新消息复活、Snooze 期间后台继续干活并会被审批/提问/报错提前唤醒、Archive 明确拒绝新消息（连 agent 和定时任务都拒）。加上"进行中/等待中折叠进 Working、结束回到 Active 顶部"的排序规则，侧边栏就从列表变成了一个**注意力队列**。
3. **权限模式四档 + 永不越权的委派**：Supervised / Auto-accept edits / Auto / Full access 语义清晰，且明确处理了"子 agent 不能超过父线程模式""跨机链路不能超过链路 access level""低于 Full access 时 push hook 每次都问且没有 always-allow"这些真实越权缝隙；管理员还能用 `maxRuntimeMode` 统一封顶。
4. **把 Git 工作流做成线程的一等公民**：一任务一线程 → 一线程一 worktree（含 submodule/sparse/自定义 layout/APFS COW 加速）→ turn 级 diff 与行内评论 chip → 一键 commit/push/PR（含 draft、stack、merge stack、rebase stack）→ PR watch 每 2 分钟轮询并在 checks 变化时唤醒 agent、期间线程永不自动 settle → settle 时跑 `cargo clean` 回收磁盘。整条链路都围绕"线程"而非"仓库"组织。
5. **用 MCP 双向开放边界**：向外，任何 OAuth 能力的 MCP 客户端（Claude Code、Codex、ChatGPT、bot）都能接管线程，配 read-only→full access 的授权分级、30 天有效期、scoped token，以及"只有 T3 内部 agent 才能用 `delegate_task` 这类特权工具"的明确边界；向内，`Settings → Tools` 统一给所有 agent 注入 MCP server 并把密钥收进 secret store。加上 MCP Events 的 webhook/轮询订阅，等于把"IDE"变成了可编程的编排后端。

---

### 附：可直接引用的官方页面

- 总览与核心概念：https://t3.codes/docs
- 线程模型（Working / groups / settle / snooze）：https://t3.codes/docs/thread-sidebar
- 权限模式与 provider 差异：https://t3.codes/docs/permission-modes
- Subagent 两类模型：https://t3.codes/docs/subagents
- 远程访问与 linked environments：https://t3.codes/docs/remote-access
- MCP 外部接入：https://t3.codes/docs/outside-agents
- 手机推送与 Live Activity：https://t3.codes/docs/mobile-notifications
- 主屏小组件：https://t3.codes/docs/home-screen-widgets
- Workflows：https://t3.codes/docs/workflows
- 企业策略：https://t3.codes/docs/managed-policy
- 快捷键：https://t3.codes/docs/keybindings
- FAQ（定价、协议、隐私）：https://t3.codes/docs/faq
