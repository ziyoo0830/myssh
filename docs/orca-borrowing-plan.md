# Orca 调研与 MySSH 借鉴方案（合并版）

> 2026-12-18 · **这是主文档**。合并自 Orca 官方文档全章节调研 + T3 Code 借鉴清单。
> 每条都对着 MySSH 现有代码给出**改动位置**，并标了优先级。
>
> **文档关系**
> - 本文 = 结论与方案（读这一份就够）
> - [orca-research.md](./orca-research.md) = Orca 原始调研存档（细节更多，本文未全收）
> - [t3code-research-zh.md](./t3code-research-zh.md) = T3 Code 原始调研存档（32 页文档）
> - [hermes-group-chat-research.md](./hermes-group-chat-research.md) = Hermes 群聊机制（多 agent 怎么**协作**，与本文互补）
> - [agent-management-research.md](./agent-management-research.md) = 早期 herdr2 / Orca / T3 横向对比
> - 原先的 `borrow-from-orca-t3.md` 已被本文完全吸收并删除

---

## 一、Orca 是什么

Orca 自称 **ADE（Agent Development Environment，智能体开发环境）**，不是模型、不是 Git 替代品、也不是托管 VPS：

> 每个任务 = 一个专属 git 工作树 + 一个专属智能体终端 + 一个专属浏览器标签页。

它解决「**同时跑多个 AI 编程智能体**」：不 stash、不切分支，让 Claude Code / Codex / Cursor CLI 在各自沙盒里并行干活，然后在同一界面里审 diff、批注、提交、开 PR。

**官方明确它不是什么**：不是模型（自带订阅）、不是 Git 替代品（每个工作树都是真实 `git worktree`）、不是托管 VPS（BYO cloud）。

**六大支柱**：

| 支柱 | 一句话 | 关键能力 |
| --- | --- | --- |
| 1. 工作树隔离 | 每个任务是独立磁盘目录 + 独立分支 | git worktree、起始引用、共享目录、自动清理 |
| 2. 多智能体编排 | 30+ CLI 统一入口，并行跑、可监督 | 选择器、状态点、原生聊天、休眠、编排、定时自动化 |
| 3. 以 diff 为中心 | 给 AI 代码加批注并回传，一键提交/PR | 差异查看器、行内批注、代码归属、action recipe |
| 4. 全栈工作台 | 终端/编辑器/浏览器/Diff 同权任意拆分 | Monaco、xterm.js、每工作树 Chromium、设计模式 |
| 5. 远程与算力 | 同一套抽象跑在 4 种算力上 | SSH 工作树、远程服务器、云 VM、移动端 |
| 6. 可编程性 | IDE 本身有 CLI，智能体能操控 IDE | `orca` CLI、编排 API、技能注册表、MCP |

---

## 二、MySSH 现状基线

先把家底摸清，后面的借鉴才有参照。以下全部从代码读出：

| 能力 | 现状 | 位置 |
| --- | --- | --- |
| tmux 保活 | ✅ 关客户端不断 | [agent-providers.js](../server/agent-providers.js) |
| 多 profile 发现 | ✅ `~/.local/bin` 下 `hermes` / `agentN` | [:33](../server/agent-providers.js) |
| 状态判定 | ✅ 画面 + 瞬时 CPU + 输出变化三路 | [agent-state.js](../server/agent-state.js) |
| 状态跃迁汇报 | ✅ 合并通知（5 秒内合成一条） | [agent-monitor.js](../ui/src/lib/agent-monitor.js) |
| 面板分组 | ✅ 需要你 / 进行中 / 空闲 / 未启动 / 已完成 | [AgentStatus.jsx:38](../ui/src/components/dialogs/AgentStatus.jsx) |
| 一键审批 | ✅ 方向键移到目标项再回车 | [:597](../server/agent-providers.js) |
| 工作中追加指令 | ✅ `send` + `steer`（先 Esc 再投递） | [:576](../server/agent-providers.js) |
| 权限预设 | ⚠️ 三档，**只对 launch 生效** | [:619](../server/agent-providers.js) |
| 多主机总览 | ✅ 并发扫描 + 连接池（`用户@主机:端口`，空闲 90s） | [:505](../server/agent-providers.js) |
| 窗格回放缓冲 | ✅ 单窗格 1 MB / 总计 24 MB | [pane-manager.js:16](../server/pane-manager.js) |
| **端口转发** | ❌ 不支持（README 已知限制） | — |
| **worktree 管理** | ❌ 不做（超出 SSH 客户端职责） | — |

**MySSH 的定位差异**：Orca 是「本地 IDE 拥有 runtime」，MySSH 是「SSH 客户端驱动远端」。所以 Orca 的 worktree / 编辑器 / 浏览器那一整块**不是你的战场**——真正该抄的是它怎么管**一个长跑的远端进程**。

---

## 三、工作树隔离 —— 大部分不抄，抄两个细节

### 3.1 Orca 的做法

- 每个仓库有**基准引用**（`origin/main`），每个工作树有**起始引用**
- 每个工作树独立分支、独立文件、专属终端；删除 = 移除目录 + 分支
- **后台创建**：对话框立即关闭，`git fetch` + `git worktree add` 在后台跑，侧边栏显示进度行
- **gitignored 文件三层补全**：共享路径（APFS 克隆/符号链接）→ `orca.yaml` 的 `sharedDirectories` → `.worktreeinclude`（复制而非链接，仅字面量路径）
- **生命周期脚本**：`orca.yaml` 的 `scripts.setup`（创建后）/ `scripts.archive`（删除前）
- **保留分支**：批量删除时若 git 因未合并提交拒绝丢弃，保留分支并提供「审查 N 个分支」

### 3.2 MySSH 的对应

`launchAgent` 已经支持 `--worktree` 标志（[:622](../server/agent-providers.js)），但**只是把 flag 透传给 hermes**，MySSH 自己不知道 worktree 的存在。

### 3.3 可借鉴点

| # | 借鉴点 | 为什么 | 改动 |
| --- | --- | --- | --- |
| 3.3.1 | **后台创建不阻塞** ★★ | 你的 `launchAgent` 现在是 `kill-session` + `new` + `sleep 1` + `has-session` 同步等待，慢主机上会卡面板 | [:626-631](../server/agent-providers.js) 改成先返回、再轮询结果 |
| 3.3.2 | **gitignored 文件补全** ★ | 如果 hermes 的 `--worktree` 新建的目录缺 `.env`/`node_modules`，agent 起来就是残的。可以在 launch 前提示，或读 `.worktreeinclude` 自动补 | 新增轻量函数，不进 worktree 管理 |

**不做**：完整 worktree 管理（你的 TODO 已判断超出职责，同意）。

---

## 四、多智能体接入与 profile —— 主战场

### 4.1 Orca 的做法

**接入**：内置选择器预配置约 40 个 CLI，官方口径「适用于任何 CLI 智能体」——组合框只是在终端里启动一个进程。

**默认权限**：新启动**预填权限绕过标志**（Claude `--dangerously-skip-permissions`、Codex `--dangerously-bypass-approvals-and-sandbox`、Gemini/Cursor/Crush/Kimi/Rovo/**Hermes**/Copilot `--yolo`）。理念是「工作树即沙盒」：一次性 checkout 里随便试，合并前挑或丢 diff。

**多账户热切换**（Codex / Claude Code）：
- 实现是**重写活动凭据指针**，不是重新认证 —— 所以即时
- 运行中的会话保留原账号直到重启
- 托管账户用隔离家目录，`config.toml` 镜像；**源文件损坏时沿用最后一次成功同步的设置**
- 共享 MCP 服务器的登录状态切换后保留

**用量追踪**：状态栏统一展示 **11 类提供商**的 5 小时/日/周窗口、重置时间、>80% 告警、余额、本地价格表估算成本；按**最紧迫度**排序。

**休眠**：8 个条件全满足才停 PTY（done、不在活动工作树、无按键、属于 11 类可恢复智能体、空闲达窗口、无移动端驱动、无未结编排、无残留子智能体）。**保存的是** resume 标志 + **首次启动捕获的启动命令/参数/私有环境变量**。不支持 Cursor CLI、**Hermes**、Copilot、Trae。

### 4.2 MySSH 的对应

你的 profile 是三层映射：

```
~/.local/bin/agent2  →  .../hermes -p agent2 --cli  →  tmux 会话 hermes-agent2
```

**关键判断**：`-p <profile>` 意味着 profile 是**独立身份**（配置、凭据、会话历史），不只是"另一个进程"。这正是 Orca 对 Codex/Claude 做的那件事。MySSH 现在把它当成一个**名字**，可以往上提一层当成**账户**。

### 4.3 可借鉴点

| # | 借鉴点 | 为什么 | 优先级 |
| --- | --- | --- | --- |
| 4.3.1 | **记住 lastCommand** | `restart` 现在只恢复 cwd + permissionMode + worktree（[AgentStatus.jsx:454](../ui/src/components/dialogs/AgentStatus.jsx)），**没记住用户实际用的完整命令行**——这是 bug 级缺口。Orca 在首次启动时捕获启动命令/参数/env | ★★★★ |
| 4.3.2 | **profile 身份卡** | 面板上 `hermes-agent2` 只是字符串，看不出"用哪个配置、哪个账号、配额剩多少"。Orca 的账户切换器有标签（personal/work）+ 套餐 | ★★★ |
| 4.3.3 | **热切换 = 重写指针** | 现在的「启动」总是 `kill-session` + `new`，丢上下文。应拆成「切换 profile（只改指针）」和「重启（用当前指针重开）」 | ★★★ |
| 4.3.4 | **用量按 profile 分列** | 多 profile 往往就是为了**多份配额**。不做这个，多 profile 就只是多个进程 | ★★ |
| 4.3.5 | **配置漂移检测** | 配置文件被删/云同步半下载 → agent 以空配置启动，看着"正常"但行为变了。Orca 的做法是告警 + 沿用最后成功同步的设置 | ★★ |
| 4.3.6 | **per-profile 参数覆盖 + Reset** | `permissionMode`/`worktree`/`cwd` 已 per-agent 存 localStorage，但**没有 Reset**、没有 env 和额外参数 | ★★ |
| 4.3.7 | **钩子端点写盘** | Orca 解决了「重启后钩子往死端口 POST」：端点写盘（`endpoint.env`），**每次调用钩子时重新加载**。你将来接 hermes 结构化事件必须一开始就这么做 | ★★★ |
| 4.3.8 | **长路径预警** | Orca 在 Codex 托管家目录超过守护进程套接字限制时，会关闭该家目录的后台守护进程以便启动（且不改系统 config）。`~/.hermes/profiles/<name>/` 这类深路径在 macOS 上易撞 `SUN_LEN`（unix socket 108 字节）——探测时应**主动检查路径长度**并提示，而不是等启动失败 | ★ |

**不做**：Orca 式 hibernation —— 你有 tmux 保活，PTY 本来就不占本地内存，收益低。但 **4.3.1 的 lastCommand 要抄**，那是另一回事。

### 4.4 4.3.2 的落地示意

```
探测脚本加两段（PROBE_SCRIPT，[agent-providers.js:30]）
  echo @@PROFILE_HOME
  for p in $PROFILES; do
    echo "P $p $(cat ~/.hermes/profiles/$p/home 2>/dev/null || echo $HOME)"
  done
  echo @@PROFILE_USAGE
  # hermes 的用量文件位置需实测确认
```

面板行加一行小字：`~/.hermes/profiles/agent2 · 已登录 · 剩 82%`。

> ⚠️ **先实测** hermes 的 profile 配置落在哪。见第十二节。

---

## 五、状态感知与通知 —— 差异化根基

### 5.1 Orca 的做法

**检测机制**：终端 **OSC 标题序列** + Claude Code / Codex 等发出的**智能体钩子**（Orca 托管，`orca agent hooks on|off|status`）。

> 这是它与「纯终端封装型工具」的核心分野：它**知道智能体是真完成了还是仅仅暂停了**，因此通知才准确。

**状态图标**：旋转=工作 / 琥珀问号=等你（侧边栏「Needs You」同源）/ 翡翠绿勾=完成 / 红点=阻塞失败 / 灰点=空闲 / 无=非识别 CLI。

**通知规则**：
- 触发：**工作态 → 闲置态**
- 例外：结构化聊天中**成功**的一轮只标未读，**不发系统通知**；失败/取消的轮次**不加**未读标记
- 常驻铃铛 + macOS Dock 角标
- **按工作区静音**（仍显示小红点）、**按机器静音**（排除列表，新增机器默认仍通知）
- 智能体动态页：跨工作树事件流，按状态分组、运行中的置顶 —— 定位是「离开一段时间后的**补看界面**」

### 5.2 MySSH 的对应

三路信号（[agent-state.js:107](../server/agent-state.js)）：画面 + 瞬时 CPU + 输出变化。瞬时 CPU 是采样两次 `/proc/<pid>/stat` 算的（因为 `ps -o pcpu` 是生命周期平均值，agent 干完还挂着 20%）。

已经做过合并通知（5 秒内多个变化合成一条，[agent-monitor.js:108](../ui/src/lib/agent-monitor.js)）。

### 5.3 可借鉴点

| # | 借鉴点 | 为什么 | 优先级 |
| --- | --- | --- | --- |
| 5.3.1 | **Quiet run：成功但没内容 → 归档不提醒** | 你的 TODO 记了「多个 agent 同时跑时提示会连着弹」。合并通知是"少弹几条"，quiet 是"这条不该弹"——更治本 | ★★★★ |
| 5.3.2 | **按机器静音** | 你有多主机，某台测试机刷屏时应该能单独静音。Orca 用**排除列表**，新增机器默认仍通知——这个默认值很关键 | ★★★ |
| 5.3.3 | **"补看界面"** | 离开一段时间回来，需要一个按时间/状态的事件流，而不是逐个 agent 点。你的面板是**当前快照**，缺历史 | ★★ |
| 5.3.4 | **钩子端点写盘**（同 4.3.7） | 长期替代 `capture-pane` 猜画面 | ★★★ |

**5.3.1 落地**：在 [agent-state.js:164-169](../server/agent-state.js) 的 tracker 里，`working → idle` 的 `finished` 事件判断输出是否有实质内容（只有 `OK`、空 diff、行数少于阈值）→ 标 `kind: 'finished-quiet'`，面板归档但不弹通知。

---

## 六、会话收纳 —— 从 Orca 的休眠到 T3 的三态

### 6.1 Orca 的休眠（不建议抄）

Orca 休眠的动机是**省 PTY**。你有 tmux 保活，PTY 在远端，本地不占内存。所以这条对 MySSH **意义不大**。

但 Orca 有个工程细节值得记住：**「Destroyed 需要进程已消失的证据；沉默、超时、`unverifiable` 都不构成退出证明」**。你的 `stopAgent` 是 `tmux kill-session || true`——`|| true` 意味着失败也不报错，这和 Orca 的严格语义正好相反。

| # | 借鉴点 | 优先级 |
| --- | --- | --- |
| 6.1.1 | **停止要可验证**：`kill-session` 失败时不该静默成功，应回读 `has-session` 确认 | ★★★ |

### 6.2 T3 的三态（强烈建议抄）

MySSH 现在只有「已完成」一个收纳态（干完自动折叠，开干自动复活）。但**「已完成」和「暂时别烦我」是两件事**：

| T3 三态 | 语义 | MySSH 对应 |
| --- | --- | --- |
| **Settle** | 暂完，仍可搜索，新消息可复活 | ✅ 已有「已完成」 |
| **Snooze** | 隐藏但**后台继续干活**；遇审批/提问/报错**提前唤醒** | ❌ 缺 |
| **Archive** | 移出列表，**拒绝新消息** | ❌ 缺（现在只有「停止」= kill） |

**为什么对 MySSH 特别重要**：你有多个主机、多个 profile，面板容易长。用户想「这个 agent 在跑长任务，我知道，别占地方」，但**一旦 block 必须弹回来**。这跟「已完成」语义完全不同。

| # | 借鉴点 | 优先级 |
| --- | --- | --- |
| 6.2.1 | **Snooze 三态** ★★★★★ | 新增 `myssh.snoozedAgents`（跟 `settledAgents` 同套 localStorage）；分组加一档「已静默」（默认折叠，排在「已完成」上面）；**关键规则**：静默中若 `blocked`/`errored`，强制移回「需要你」且重置 `since`；通知照发（Snooze 不屏蔽通知，只移出列表）。改动集中在 [AgentStatus.jsx:486](../ui/src/components/dialogs/AgentStatus.jsx) 的 `grouped` useMemo |

---

## 七、权限分级

### 7.1 Orca / T3 的做法

**Orca**：默认预填绕过标志，理念是「工作树即沙盒」；可在 Settings → Agents 全局切成手动；**已自定义启动参数的智能体不会被覆盖**。

**T3 四档**（按线程设，默认 Full access）：Supervised / Auto-accept edits / Auto / Full access。
关键红线：**subagent ≤ 父线程模式**、**跨机 ≤ 链路 access level**、**低于 Full access 时 push hook 每次都问且没有 always-allow**。管理员可用 `maxRuntimeMode` 封顶。

### 7.2 MySSH 的对应

三档（默认 / `--yolo` / `--checkpoints`），**只对 `launchAgent` 生效**——已经在跑的 agent 改不了。

### 7.3 可借鉴点

| # | 借鉴点 | 优先级 |
| --- | --- | --- |
| 7.3.1 | **语义对齐重命名**：`默认`≈Supervised、`--checkpoints`≈Auto-accept edits（可回退）、`--yolo`≈Full access。纯文案，但降低理解成本 | ★★★ |
| 7.3.2 | **不越权规则**：多主机天然有"链路"概念，将来跨主机派活时这条是硬约束 | ★★（记住，暂不实现） |
| 7.3.3 | **"自定义参数不被覆盖"**：Orca 明确保留用户自定义过的智能体。你的 `launchCfg` 已 per-agent，但全局切默认时要小心别冲掉 | ★★ |

---

## 八、远程与多主机 —— MySSH 的独有优势区

### 8.1 Orca 的做法

**四种运行方式**，分界线是「**谁拥有 runtime**」：

| 方式 | 谁拥有 runtime | 适用 |
| --- | --- | --- |
| 本地 | 你的桌面 | 默认 |
| **SSH 目标** | **笔记本 Orca 拥有 runtime**，只借远端跑工作树 | 已有 SSH server |
| 远程 Orca 服务器 | 远端拥有完整 runtime | 常驻共享会话 |
| 云 VM | 用完即毁 | 干净隔离 |

**SSH 工作树的关键工程点**：
- 首次连接在主机上安装**受管服务器**（自带固定运行时）→ 错误的 Node 版本不再阻碍
- **远程 PTY 托管在主机上**，关掉桌面端不杀会话
- 断线重连**重放滚动输出**、从已渲染帧恢复全屏应用面板
- **重连期间键入的按键按序恰好投递一次**
- 主机密钥变更/撤销在**索取密码之前**拒绝并给 `ssh-keygen -R` 命令
- 端口标签扫描**工作区所在主机**的端口并一键转发
- **权限边界**：默认 SSH 主机上的 `orca` 只能触达该主机自己的终端

### 8.2 MySSH 的对应

连接池按 `用户@主机:端口` 复用（空闲 90s），扫描 6 秒一次不刷爆登录日志。TOFU 主机密钥校验。多主机总览是**独有优势**（Orca / T3 / herdr2 都是单机视角）。

### 8.3 可借鉴点

| # | 借鉴点 | 为什么 | 优先级 |
| --- | --- | --- | --- |
| 8.3.1 | **按键"恰好投递一次"** | 你的窗格有回放缓冲（1 MB），但断线重连期间的输入是否有去重语义？Orca 明确保证"按序恰好一次" | ★★★ |
| 8.3.2 | **多路由择优** | 会话配置允许多个地址（LAN `192.168.18.128` + Tailscale `100.x` + 公网），按延迟择优。连接池的键是 `用户@主机:端口`，加 `routes: []` 不复杂 | ★★ |
| 8.3.3 | **主机密钥拒绝时机** | Orca 在**索取密码之前**就拒绝变更的密钥并给 `ssh-keygen -R` 命令。检查你的 TOFU 是否也在这个时机 | ★★ |
| 8.3.4 | **端口转发** | README 明确「不支持端口转发、X11」。Orca 的端口标签（扫**工作区所在主机**）是很自然的功能 | ★★ |

---

## 九、可编程性（CLI 与外部接入）

### 9.1 Orca 的做法

**`orca` CLI 不是脚本工具，是「智能体可编程 IDE」的接口面**：
- **选择器**：`active` / `path:/abs` / `branch:name` / `issue:123` / `id:<id>`
- 关键子命令：`terminal wait --for tui-idle`（自动化关键）、`worktree create --agent --prompt`、`workspace cleanup preview|run|report`
- 惯例：一律 `--json`；`terminal send` 只用于 shell/REPL，给智能体发消息用 `orchestration send`

**编排（五元模型）**：Run（协调器收件箱，从不调度）+ Task + **Dispatch（生命周期权威）** + Message + Decision gate。
- 协调器起完 worker 后**结束自己的回合**，worker 报告时 Orca 唤醒
- worker 完成契约：**恰好一次** `worker_done`，同时带 taskId 与 dispatchId（避免陈旧重试完成错误的 dispatch）
- 三态：Settled / Ended / Destroyed

**T3 的 CLI 退出码**：`0=成功、1=失败、2=等待用户输入`。

### 9.2 MySSH 的对应

已经有 `/api/panes/:id/wait`（[:312](../server/api.js)），语义接近 Orca 的 `terminal wait`——**这是个很好的基础**。

### 9.3 可借鉴点

| # | 借鉴点 | 为什么 | 优先级 |
| --- | --- | --- | --- |
| 9.3.1 | **退出码 0/1/2** | 你在做「飞书远程审批」（TODO 未做项 10）。调用方需要区分"干完了"和"在等你批"——**2 就是「在等你」**。现在没有这个约定，脚本无法判断 | ★★★ |
| 9.3.2 | **`send` 区分 answer / task** | 见 9.4 | ★★★★ |
| 9.3.3 | **"恰好一次"的完成信号** | 编排的核心难点就在这。你要做 Handoff 时会遇到 | ★★ |
| 9.3.4 | **MCP 双向开放** | 让飞书/其他 agent 通过 MCP 读「所有主机的 agent 状态」并触发动作，比自建 HTTP 回调更标准。特权工具仅内部可用、授权分级 read-only→full access | ★（P3） |

### 9.4 `send` 的语义问题（最值得改的一条）

**T3 的做法**：`send` 时若线程在 `needs input`，**会回答那个问题**，而不是排新 turn。

**MySSH 现状**：[sendToAgent](../server/agent-providers.js:576) 只是 `send-keys -l` + Enter，语义上是"往终端打字"。用户看到「等待输入」，点「发消息」，其实是想**回答那个问题**——但现在的实现和「派新任务」没有区别。

**落地**：`POST /api/agents/send` 加 `mode` 字段：
- `mode: 'answer'`（state === 'blocked' 时默认）→ 投递后**不重置**「需要你」计数，等状态真正跃迁
- `mode: 'task'` → 投递后立即从「需要你」移出

UI 上：blocked 行的按钮文案区分「回答」和「派新任务」。

---

## 十、终端与界面

### 10.1 Orca 的做法（只列对 SSH 客户端有意义的）

- **布局模型三层**：标签页 → 标签组 → 窗格树；终端/编辑器/浏览器/Diff/PR **五类同权**，任意类型可共存、可嵌套拆分；边界**按工作树保存**
- 终端基于 **xterm.js**（**不是** Ghostty 内核；Ghostty 只用于导入主题/字体/光标）
- **kitty 键盘协议**：真实的 `Shift+Enter`/`Ctrl+Enter`
- **OSC 52 剪贴板写入默认开启**（让 tmux/Zellij/Neovim 复制像本地一样）
- 浮动终端、快速命令（保存常用命令与**可复用提示词**）、重置终端
- **会话恢复**：守护进程持有 PTY，关闭窗口不杀进程；恢复标签/分屏/回滚日志/聚焦状态

### 10.2 MySSH 的对应

xterm.js + 分屏（最多 8 窗格）+ 窗格回放缓冲 + TUI 皮肤 + SecureCRT 配色。

### 10.3 可借鉴点

| # | 借鉴点 | 为什么 | 优先级 |
| --- | --- | --- | --- |
| 10.3.1 | **OSC 52 默认开启** | 你的场景里 tmux 是标配，TUI 里复制不出来是高频痛点 | ★★★ |
| 10.3.2 | **快速命令 + 可复用提示词** | 同一段提示词喂给多个 agent 是并行工作流的核心操作 | ★★★ |
| 10.3.3 | **重置终端**（不重启 shell 就清残留输入模式） | `Shift+Enter` 送不进去时的救命功能 | ★★ |
| 10.3.4 | **kitty 键盘协议** | TUI agent 里 `Shift+Enter` 是真需求 | ★★ |
| 10.3.5 | **"一切皆标签"的同权模型** | 你的窗格是「终端专用」。将来若加 SFTP/日志面板，Orca 的"任意类型可拆分"值得参考 | ★ |

---

## 十一、优先级总表

按「投入 / 收益」排，**前四条一两天内能落地**：

| # | 项 | 来源 | 为什么先做 |
| --- | --- | --- | --- |
| **1** | **Snooze 三态** | T3 | 补上「已完成」之外的收纳语义，面板立刻清爽；规则清晰（blocked 强制唤醒），改动集中在 `grouped` |
| **2** | **Quiet run** | T3 | 直接治"通知刷屏"，比合并通知更治本 |
| **3** | **`send` 区分 answer / task** | T3 | blocked 时点「发消息」语义是错的，改起来只是加个字段 |
| **4** | **记住 lastCommand** | Orca | `restart` 现在丢参数，bug 级缺口 |
| 5 | profile 身份卡 + 用量 | Orca | 多 profile 的价值兑现；**需先实测** |
| 6 | 配置漂移检测 | Orca | 防"静默空配置启动" |
| 7 | 停止要可验证 | Orca | `\|\| true` 掩盖了失败 |
| 8 | 权限三档重命名 | T3 | 纯文案，降低理解成本 |
| 9 | OSC 52 默认开启 | Orca | 高频痛点 |
| 10 | 快速命令 + 提示词 | Orca | 并行工作流的核心操作 |
| 11 | 退出码 0/1/2 | T3 | 飞书审批的前置 |
| 12 | 按机器静音 | Orca | 多主机必需 |
| 13 | 多路由择优 | T3 | SSH 客户端本分 |
| 14 | 端口转发 | Orca | README 已知缺口 |

**明确不做**：

| 项 | 理由 |
| --- | --- |
| Orca 式 hibernation | tmux 已保活，PTY 在远端不占本地内存 |
| 完整 worktree 管理 | 超出 SSH 客户端职责（你的 TODO 已判断，同意） |
| T3 式跨机接力（搬未提交改动） | 依赖 worktree 管理；折中方案就是你的 Handoff（搬 cwd + 最近 N 行上下文） |
| MCP 双向开放 | P3，先把前 4 条做完 |

---

## 十二、必须先验证的一件事

**hermes 的 `-p <profile>` 到底切换什么？**

代码能确认的：
- 包装脚本 `~/.local/bin/agent2` 存在，且是独立的可执行文件
- 真实进程形如 `.../.hermes/bin/hermes -p agent2 --cli ...`
- tmux 会话命名为 `hermes-agent2`

**不能确认**的：profile 是否对应独立家目录/配置/凭据/会话历史。

这决定了 4.3.2（身份卡）和 4.3.4（用量分列）能不能做，也决定了「热切换」到底意味着什么。

```bash
hermes -p agent2 --help
ls -la ~/.hermes ~/.hermes/profiles 2>/dev/null
cat ~/.local/bin/agent2
```

官方文档站点（`hermes-agent.ac.cn` / `hermesagent.dev`）本次抓取**全部失败**（TLS 超时 / Vercel 404 / Cloudflare 525），无法从文档确认。

---

## 十三、Orca 里那些"看着好但不适合你"的

留档，避免以后重复调研：

| 能力 | 为什么不适合 |
| --- | --- |
| **工作树 + 起始引用** | Orca 拥有本地 runtime 才能建 worktree；MySSH 是 SSH 客户端 |
| **diff 查看器 + 批注回传 + 代码归属** | 需要本地仓库 + 编辑器 + LSP；你在远端跑，diff 应该在远端做 |
| **Monaco / 富文本 Markdown / 查看器族** | 编辑器是 IDE 的活，不是 SSH 客户端的活 |
| **每工作树独立 Chromium + 设计模式** | 同上；且 MySSH 无本地 Web 预览需求 |
| **托管平台集成（GitHub/Linear/Jira）** | 属于"项目管理层"，SSH 客户端不该有 |
| **原生聊天（Native Chat）** | 会话状态存 IDE 内部才能做；你驱动的是远端 TUI |
| **三智能体并行竞速** | 这其实是**工作流**不是**功能**——你的多 profile + 多窗格已经能做，缺的只是"一键把同一提示词发给 N 个 agent"（见 10.3.2 快速命令） |
| **编排五元模型** | 它是给**智能体**用的 API，不是给人用的 UI。MySSH 的多主机总览天然是它的超集场景，但要等你有跨主机派活需求再做 |
| **计算机使用 / 技能注册表 / 插件体系** | 与 SSH 客户端定位无关 |

---

## 附：抓取与验证说明

**Orca**
- `orca.org.cn/docs` 全部章节页抓取成功；`cli/reference` 在镜像站被截断，已用规范站 `orca.dev/docs/raw/<path>` 补齐
- `orca.org.cn/enterprise` 重定向到 `orca.dev`
- `github.com/stablyai/orca` 因 TLS 证书错误（`UNABLE_TO_VERIFY_LEAF_SIGNATURE`）无法抓取 —— **许可证类型未验证**
- 「工作树检查点」页**不是** git 快照机制，文档中没有「创建检查点 → 回滚」命令
- 「browser-use 配置」无同名页面，实际对应 Settings → Browser、浏览器使用配置文件、CLI 浏览器自动化三块

**T3 Code**
- `https://t3.codes/zh/docs` 是 **404**（文档只有英文一套，入口 `/docs`）
- 32 个文档子页全部 200 抓到
- 协议 **MIT**（仅源码，商标/名称/logo 不在内）

**MySSH 代码引用**：所有"现状"描述均从仓库源码读出，行号对应当前 HEAD。
