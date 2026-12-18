# Orca / T3 借鉴方案 —— 针对「SSH 连接 + Hermes 使用」的评估报告

> 2026-12-18 · 对 [orca-borrowing-plan.md](./orca-borrowing-plan.md) 的二次评估
>
> **评估前提**：你的实际用法是「SSH 连远端 + 跑 hermes」。凡是服务于「本地 IDE 拥有 runtime」
> 的场景（worktree、diff、编辑器、浏览器）一律不采纳。本报告只挑**直接改善 SSH + hermes
> 日常使用**的项，并标注哪些已经过时（原文档写于回退前，部分功能已不在代码里）。
>
> **本次新增实测**：原文档第十二节「必须先验证 hermes 的 `-p <profile>` 到底切换什么」，
> 已在 `192.168.18.128` 上实测完成，结论见第二节。这直接改变了 4.3.2 / 4.3.3 / 4.3.4 的可行性判断。

---

## 一、结论速览

原文档列了 14 条。按「对 SSH + hermes 的实际价值」重新分级后：

| 档 | 项 | 为什么值得做 |
| --- | --- | --- |
| **必做** | 记住 lastCommand | 现在重启会丢参数，是 bug |
| **必做** | 停止要可验证 | `\|\| true` 把失败当成功 |
| **必做** | 快速命令 + 提示词 | 同一提示词发给多个 profile 的核心操作 |
| **必做** | profile 身份卡（含实测数据） | hermes 原生支持，白拿 |
| **值得做** | Quiet run（安静轮次不提醒） | 直接治通知刷屏 |
| **值得做** | Snooze 三态 | 面板不会越用越长 |
| **值得做** | `send` 区分 answer / task | 语义错误，改起来便宜 |
| **值得做** | OSC 52 剪贴板 | tmux 里复制不出来是高频痛点 |
| **可选** | 按机器静音 / 用量分列 / 退出码 0/1/2 / 重置终端 / kitty 键盘 | 有余力再做 |
| **不做** | worktree、diff 批注、Monaco、Chromium、编排五元模型、hibernation、MCP | 与定位无关 |

**与原文档的主要差异**：
1. **profile 身份卡从「★★★ 需先实测」升为「必做」** —— 实测发现 hermes 原生提供 `profile show`
   和 `usage`，几乎不用自己造。
2. **用量分列从「★★ 需实测」降为「可选」** —— 你的 provider 是 `custom`，**没有用量端点**，
   查不到配额。做了也是空的。
3. **多路由择优、主机密钥时机**降级 —— 你只有一台远端主机，收益不成立。
4. 补充了原文档**漏掉的一条**：hermes 的 profile 有 `description` 字段，可以直接显示"这个
   profile 是干嘛的"，比 profile 名字更有信息量。

---

## 二、实测发现（原文档第十二节的答案）

在 `192.168.18.128` 上只读探测，未改动远端任何文件。

### 2.1 `-p <profile>` 是真正的身份隔离

```
~/.hermes/profiles/agent2/   33 项  ← 独立目录
~/.hermes/profiles/agent3/   33 项
~/.hermes/profiles/agent4/   33 项
```

每个 profile 目录内都有：

| 文件 | 含义 |
| --- | --- |
| `config.yaml`（30 KB） | 该 profile 的完整配置 |
| `auth.json` | **独立凭据** |
| `sessions/` | **独立会话历史**（agent2 有 181 个，agent3 有 63，agent4 有 20） |
| `profile.yaml` | 描述、曾用名 |
| `.env` | 环境变量 |
| `SOUL.md` | 该 profile 的人格/系统提示 |

**结论：profile = 独立账户，不只是"另一个进程"。** 原文档的判断正确，而且比预想的更彻底——
连 SOUL.md（人格）都是分开的。

### 2.2 hermes 原生提供管理接口

```bash
hermes profile list      # 表格：名称/模型/gateway 状态/别名
hermes profile show <p>  # 路径/模型/Skills 数/别名/是否有 .env 和 SOUL.md
hermes profile describe  # 读写描述（给 kanban 编排用）
hermes usage [--json]    # 账户限额（Codex 5h/周、Anthropic OAuth、OpenRouter）
```

`profile show agent2` 实际输出：

```
Profile: agent2
Path:    /home/y3138/.hermes/profiles/agent2
Model:   sensenova-6.8-flash-lite (custom)
Gateway: running
Skills:  187
.env:    exists
SOUL.md: exists
Alias:   agent2 → hermes -p agent2  (/home/y3138/.local/bin/agent2)
```

`profile.yaml` 实际内容：

```yaml
description: 股票/ETF 分析、网格交易、邮件报告（个人投资域）
description_auto: false
previous_names:
  - personal
```

### 2.3 用量查询对你不适用

```
$ hermes -p agent2 usage
No account usage available for provider 'custom': the provider has no usage endpoint.
```

你的模型走的是 `custom`（OpenAI 兼容端点），**hermes 查不到配额**。所以原文档 4.3.4
「用量按 profile 分列」在你这里**做不出真实数据**——顶多显示本地累计 token。

**建议改为**：不做用量，改做「profile 身份卡」（见 3.1）。数据都是现成的。

### 2.4 配置有锁和备份，说明并发是常态

`config.yaml.lock`、`auth.lock`、`.checkpoints.lock` 以及 `config.yaml.bak.quota-20261210-155132`
这类带时间戳的备份文件，说明 hermes 自己就在防并发写配置。**MySSH 不要去写这些文件**。

---

## 三、必做项

### 3.1 记住 lastCommand ★★★★

**问题**：`AgentStatus.jsx:454` 的 `restart()` 只恢复 `cwd` + `permissionMode` + `worktree`，
**没记住用户实际敲的完整命令行**。你如果手动加过 `--model`、`--provider` 之类，重启后就没了。

**Orca 的做法**：首次启动时捕获启动命令、参数、私有环境变量，休眠恢复时原样重放。

**落地**：

1. 服务端 `PROBE_SCRIPT` 加一段读 `/proc/<pid>/cmdline`（已有类似逻辑，`agent-providers.js:54`
   已经在读 cmdline 了，只是只用来匹配 profile 名）
2. agent 对象加 `cmdline` 字段
3. `restart()` 优先用它，取不到才回退到 `launchCfg`

```js
// agent-providers.js 里已有：
'  C=$(tr "\\000" " " < /proc/$p/cmdline 2>/dev/null)',
// 把完整 cmdline 也带出来，不只是 profile 名
```

**收益**：重启后行为和重启前一模一样，不再"看起来正常但参数丢了"。

### 3.2 停止要可验证 ★★★

**问题**：`agent-providers.js:562`

```js
const out = await execOn(session, `tmux kill-session -t '${name}' 2>&1 || true`);
```

`|| true` 意味着 kill 失败也返回成功。面板显示"已停止"，但 agent 可能还在跑。

**落地**：kill 之后回读一次。

```js
const after = await execOn(session, `tmux has-session -t '${name}' 2>/dev/null && echo ALIVE || echo GONE`);
if (after.includes('ALIVE')) throw new Error('停止失败：会话仍然存在');
```

Orca 的语义值得记住：**「沉默、超时、无法验证都不构成退出证明」**。

### 3.3 快速命令 + 可复用提示词 ★★★

**为什么对你特别有价值**：你有 4 个 profile，同一句「检查一下 xxx」要发给多个 agent 是常态操作。
现在只能一个个点「发消息」再手打。

**落地**：
- 右键菜单加「快速命令」子菜单（常用命令，一键发送）
- 保存"提示词"而不仅是命令——一条提示词可以一次发给多个选中的 agent
- 存 localStorage，跟 `myssh.agentLaunch` 同套

原文档 10.3.2 的判断是对的，而且对多 profile 场景比原文档预估的更有价值。

### 3.4 profile 身份卡 ★★★（实测后升级）

**原来判断**：★★★，需先实测。
**现在**：实测完成，**数据全都有，做起来很轻**。

**面板上现在显示**：`hermes-agent2`（一个字符串）
**可以显示**：`股票/ETF 分析 · sensenova-6.8-flash-lite · 187 skills`

**落地**：探测脚本加两段。

```bash
echo @@PROFILE_META
for p in $PROFILES; do
  f=~/.hermes/profiles/$p/profile.yaml
  d=$(sed -n 's/^description: *//p' "$f" 2>/dev/null | head -1)
  echo "P $p|$d"
done
```

面板行小字显示 `description`，悬停显示完整路径和模型。

**不要做**：不要读 `config.yaml`（30 KB，解析成本高，且格式可能变）；不要调
`hermes profile show`（会启动进程，拖慢扫描）。只读 `profile.yaml` 的前几行。

---

## 四、值得做项

### 4.1 Quiet run：成功但没内容不提醒 ★★★★

**问题**：多个 agent 同时跑时，一个只回了「OK」也算"干完了"，通知刷屏。

**落地**（`server/agent-state.js` 的 tracker）：`working → idle` 的 `finished` 事件里判断输出
是否有实质内容——只有 `OK`、空 diff、行数少于阈值 → 标 `finished-quiet`，面板归档但**不弹通知**。

这是原文档 5.3.1 的判断，同意，而且它是"少弹几条"的合并通知的更进一步：
合并通知解决"弹太多"，quiet 解决"这条不该弹"。

### 4.2 Snooze 三态 ★★★★

**问题**：现在只有「已完成」一个收纳态。「已完成」和「暂时别烦我」是两件事——
agent 在跑长任务，我知道，别占地方；但一旦 block 必须弹回来。

| 态 | 语义 | 现状 |
| --- | --- | --- |
| Settle | 暂完，新消息可复活 | ✅ 已有 |
| Snooze | 隐藏但**后台继续干活**；遇审批/提问/报错**提前唤醒** | ❌ 缺 |
| Archive | 移出列表，拒绝新消息 | ❌ 缺 |

**落地**：新增 `myssh.snoozedAgents`（跟 `settledAgents` 同套 localStorage）；
`GROUPS` 加一档「已静默」；**关键规则**：静默中若 `blocked`/`errored`，强制移回「需要你」
并重置 `since`。改动集中在 `AgentStatus.jsx` 的 `grouped` useMemo。

### 4.3 `send` 区分 answer / task ★★★

**问题**：`sendToAgent` 只是 `send-keys -l` + Enter，语义上是"往终端打字"。
用户看到「等待输入」，点「发消息」，其实是想**回答那个问题**，但实现和"派新任务"没区别。

**落地**：`POST /api/agents/send` 加 `mode` 字段：

- `mode: 'answer'`（state === 'blocked' 时默认）→ 投递后**不重置**「需要你」计数
- `mode: 'task'` → 投递后立即从「需要你」移出

UI 上 blocked 行的按钮文案区分「回答」和「派新任务」。

### 4.4 OSC 52 剪贴板 ★★★

你的场景里 tmux 是标配，在 TUI 里选中复制不出来是高频痛点。OSC 52 让 tmux / Neovim 的复制
直接进系统剪贴板。

**注意**：这是 P1 做过的功能，随回退丢了。要恢复的话是重新实现，不是从备份取（备份里的版本
依赖已被移除的代码）。

---

## 五、可选 / 降级项

| 原文档项 | 原优先级 | 现评估 | 理由 |
| --- | --- | --- | --- |
| 4.3.4 用量按 profile 分列 | ★★ | **降为不做** | 实测：`custom` provider 没有用量端点，查不到 |
| 8.3.2 多路由择优 | ★★ | **降为不做** | 你只有一台远端主机，没有"择优"场景 |
| 8.3.3 主机密钥拒绝时机 | ★★ | **降为不做** | TOFU 已能用，时机差异不影响日常 |
| 3.3.1 后台创建不阻塞 | ★★ | **可选** | `launchAgent` 确实同步等 1 秒，但只在慢主机上感知明显 |
| 9.3.1 退出码 0/1/2 | ★★★ | **可选** | 只有在做飞书远程审批时才需要 |
| 10.3.3 重置终端 | ★★ | **可选** | 实用但低频 |
| 10.3.4 kitty 键盘协议 | ★★ | **可选** | TUI 里 Shift+Enter 是真需求，但改动要碰 xterm 事件 |
| 5.3.2 按机器静音 | ★★★ | **可选** | 单主机场景用不上 |
| 5.3.3 补看界面（事件流） | ★★ | **可选** | 面板是当前快照，缺历史；但加了面板会更长 |
| 4.3.5 配置漂移检测 | ★★ | **可选** | 有 `.bak` 文件说明 hermes 自己在管，MySSH 别插手 |
| 7.3.1 权限档位重命名 | ★★★ | **可选** | 纯文案，但 `--yolo` 这个名字已经够直白 |
| 8.3.4 端口转发 | ★★ | **可选** | README 已知缺口；但 P1 做过，回退丢了 |

---

## 六、明确不做

原文档第十三节的判断全部同意，补充一条：

| 项 | 为什么不做 |
| --- | --- |
| worktree 管理 | MySSH 是 SSH 客户端，不做本地仓库管理 |
| diff 查看器 / 批注回传 | 同上 |
| Monaco / Chromium / 设计模式 | 编辑器是 IDE 的活 |
| 编排五元模型 | 是给智能体用的 API，不是给人的 UI |
| MCP 双向开放 | 先把前面几条做完 |
| **Orca 式 hibernation** | tmux 已保活，PTY 在远端，本地不占内存 |
| **写 hermes 的 config.yaml** | 实测发现 hermes 自己有锁和 `.bak`，MySSH 插手会冲突 |
| **解析 30 KB 的 config.yaml** | 格式可能变，成本高；`profile.yaml` 足够 |

---

## 七、建议的实施顺序

按「投入 / 收益」，前三条一天内能落地：

| 顺序 | 项 | 预计改动 | 收益 |
| --- | --- | --- | --- |
| 1 | 记住 lastCommand | 服务端读 cmdline + agent 字段 + restart 用它 | 修 bug |
| 2 | 停止要可验证 | kill 后回读 has-session | 消除"假成功" |
| 3 | profile 身份卡 | 探测读 profile.yaml + 面板显示 | 一眼看出在跑什么 |
| 4 | Quiet run | tracker 里加判断 | 治通知刷屏 |
| 5 | 快速命令 + 提示词 | 右键菜单 + localStorage | 多 profile 并行核心操作 |
| 6 | `send` 区分 answer/task | API 加字段 + 按钮文案 | 修语义 |
| 7 | Snooze 三态 | grouped + 新分组 | 面板清爽 |
| 8 | OSC 52 | xterm handler | tmux 复制痛点 |

---

## 八、对原文档的修正建议

原文档整体质量高，但有四处需要更新：

1. **第十二节可以删掉**，答案已实测（见本文第二节），把结论并入 4.2 节。
2. **4.3.4（用量分列）应标注「对你不可行」**，因为 provider 是 `custom`。
3. **4.3.2（身份卡）可从 ★★★ 升为必做**，且明确指出只需读 `profile.yaml`，不用碰 `config.yaml`。
4. **补充一条**：`profile.yaml` 的 `description` 字段是现成的"这个 profile 干什么"文案，
   直接显示比 profile 名字有信息量得多。

---

## 附：实测方法与清理

所有探测均为**只读**命令（`ls` / `cat` / `--help` / `usage`），未修改远端任何文件，
未创建或删除任何 tmux 会话。探测脚本用完即删。
