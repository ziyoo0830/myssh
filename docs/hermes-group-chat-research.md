# Hermes Agent 群聊机制调研

> 2026-12-18 · 源码：`https://github.com/NousResearch/hermes-agent`（main 分支，Python，273k stars）
> 关键源码已归档到 `data/hermes-src/`，出处见其中 `README/SOURCE-NOTES.md`
> 抓取说明：本机 curl 的 schannel 报 `SEC_E_NO_CREDENTIALS`，改用 DSH 自带 Node + `--use-system-ca` 成功访问 GitHub API 与 raw。

---

## 一、先纠正一个前提

Hermes 的群聊**不是桌面端功能**，而是 **gateway 的服务端功能**。桌面端只是其中一个客户端。

源码里的分界线非常清楚——两套实现、同一个行为模型：

| | 桌面端 | 服务端 |
| --- | --- | --- |
| 位置 | `apps/desktop/src/plugins/hermes-bots/` | `gateway/` + `tui_gateway/` |
| 核心文件 | `group-rounds.ts`(35KB)、`group-turns.ts`(53KB)、`group-chat.ts`(74KB) | `hosted_room_discussion.py`(62KB)、`hosted_room_driver.py`(23KB) |
| 房间 id 前缀 | 普通名字 | `canonical:` 前缀 |
| 驱动者 | 浏览器进程内的 JS 循环 | **gateway 进程级 worker** |

两处代码里都有这行守卫，**桌面端主动拒绝驱动 gateway 拥有的房间**：

```ts
// group-rounds.ts:647, 883（两处入口都有）
if (group.startsWith('canonical:')) { throw new Error('This group chat runs on its gateway') }
```

服务端没有对称的反向守卫——它不需要：`canonical:` 前缀就是 gateway 自己分配的房间命名空间，桌面端无法伪造一个真正的 hosted room。

**所以「非桌面模式怎么用」的答案是**：群聊本来就在服务端跑，非桌面模式（`hermes webapp` 浏览器版、`hermes serve` 无头、跨机 peer）用的是**同一套 hosted room**，只是换了客户端。

---

## 二、行为模型（两端注释几乎逐字一致）

这是整个设计最精华的部分。`group-rounds.ts:37-48` 的原文：

> a group conversation is ONE ordered room log owned by the plugin. A user send triggers at most `GROUP_CHAT_MAX_ROUNDS` **serial round-robin rounds** over the member roster — **never parallel, no LLM router**. Who speaks each round is a **deterministic @mention parse** since the last user message (mentioned members only, else everyone); whether a member actually speaks is **its own turn's choice** — replying with exactly `"(pass)"` (or nothing, or failing) is silence. Hard caps end every turn; a round in which everyone passed means **the conversation settled**. Each member runs its turn in its **OWN persistent per-group Hermes session** and is fed **only the room messages that are NEW since it last saw the room**.

翻译成人话，六个要点：

1. **一条有序的房间日志**（append-only），所有成员共享
2. **串行轮转**，不是并行，**没有 LLM 路由器**（默认情况）
3. **谁说话是确定性 @mention 解析**；没人被 @ 就是全体
4. **说不说话由成员自己决定**——回复恰好 `(pass)`、空、或失败，都算沉默
5. **每轮全沉默 = 对话自然收敛**（settled）
6. **每个成员有自己持久的 per-group 会话**，每轮只喂「自上次以来新增的消息」（水位线增量）

---

## 三、核心参数（两端完全一致）

```ts
// group-chat.ts:1533 / 1536 / 1537 / 1565
export const GROUP_CHAT_MAX_ROUNDS = 3
export const GROUP_CHAT_MAX_MESSAGES = 10
export const GROUP_CHAT_MAX_CONTINUATIONS = 2
export const GROUP_CHAT_MAX_MEMBERS = 6
```

```python
# hosted_room_discussion.py:37-42
MAX_DISCUSSION_MEMBERS = 6
MIN_DISCUSSION_MEMBERS = 2
MAX_DISCUSSION_ROUNDS = 3
MAX_DISCUSSION_MESSAGES = 10
MAX_DISCUSSION_DELTA_LINES = 24
```

**一次用户发言 → 最多 3 轮 × 6 成员，总共最多 10 条消息**。这个预算很紧，是刻意的：群聊容易失控，宁可收敛。

服务端还多一条：`MAX_DISCUSSION_CONTINUES = 5`——用户点「继续」最多 5 次，每次再给一整轮预算。

---

## 四、数据结构

```ts
// types.ts:212-263
export interface GroupChat {
  log: GroupMessage[]                    // 有序房间日志
  members?: GroupMember[]                // 成员（从 roster 行裁剪而来）
  watermarks: Record<string, number>     // `${thread}::${memberKey}` → 已读到哪
  sessions?: Record<string, string|true> // 每成员每群的隐藏会话
  sessionOwners?: Record<string, Partial<RosterRow>>
  holds?: Record<string, GroupHold>      // 粘性静音：@x stop
  heldMessages?: Record<string, string[]>// 被 hold 期间错过的消息，下次补上
  stranded?: Record<string, ...>         // 超时未回，等收割
  externalCursors?: Record<string, number>// 外部写入对账游标
  engine?: GroupEngine                   // 执行归属（跨机时关键）
  epoch?: number                         // 自增以作废旧轮次
  running?: boolean
  tombstone?: boolean                    // 解散后防止同步复活
}
```

几个字段值得单独说：

**`watermarks` 的键是 `${thread}::${memberKey}`**（`group-rounds.ts:644`）。这意味着**同一房间可以并行多个话题线程**，各线程的水位线互不干扰。这是「hover 回复」功能的基础。

**`epoch`** 是「作废」机制：Stop 时 `epoch++`，所有在飞的轮次发现 epoch 变了就自行放弃（`group-rounds.ts:653-654`）。

**`stranded`** 处理超时：某成员这轮超时了，记一个标记，等它真的回了，在下一次轮次里「收割」进房间，而不是丢弃（`harvestStrandedGroupReply`）。

**`heldMessages`** 处理粘性静音：`@x stop` 后 x 被 hold，期间房间的消息存着，`@x resume` 时补投。

---

## 五、轮次驱动（`runGroupChatRounds`，`group-rounds.ts:646`）

```
用户发言
  └→ sendToGroupChat()  追加到 log、算 holds、queueGroupChatDrive()
       └→ runGroupChatRounds()  ← 串行，for round < 3
            ├→ harvestGroupRoundMembers()   收割上轮 stranded 的迟到回复
            ├→ resolveGroupResponders()     @mention 解析 → 本轮谁该说
            ├→ rotateGroupSpeakers()        轮转排序（避免总是同一人先答）
            └→ for member of responders:    ← 串行，一个接一个
                 └→ runGroupRoundMember()
                      └→ runGroupChatMemberTurn()
                           ├→ ensureGroupChatSession()   拿到该成员的隐藏会话
                           ├→ 取水位线之后的新增消息，拼成 delta
                           ├→ prompt.submit 提交
                           └→ 轮询直到出现新的 assistant 消息
```

关键细节：

**① 跳过分层（stranded 排除）** `group-rounds.ts:692-708`
如果某成员的 stranded 标记还在（说明它上一轮还在跑），本轮**跳过它**。注释解释了原因：重新 prompt 进一个还在跑的会话，gateway 的 busy 策略会重定向或硬中断——**正好杀死这个机制要保护的长任务**。

**② 全沉默即收敛** `group-rounds.ts:739`
```ts
if (spokeThisRound === 0) { /* settled */ }
```
没有「主持人宣布结束」，就是没人说话。

**③ 两种退出要区分** `group-rounds.ts:677-680`
```ts
let exitKind: 'capped' | 'settled' = 'settled'
```
- `settled` = 全体 pass，自然收敛
- `capped` = 撞上轮次/消息上限

注释特意强调「activity feed 必须区分这两者」——因为对用户来说，「聊完了」和「被截断了」是完全不同的信号。

---

## 六、单个成员回合（`group-turns.ts`）

```ts
export async function runGroupChatMemberTurn(
  group, member, prompt, thread, images?
): Promise<null | string>
```

注释（:882-888）说明了完整语义：

> submit the room delta as a prompt into the member's per-group session, then poll the session until a NEW assistant message lands (or timeout → pass). While the session visibly reports work in flight the deadline extends (bounded by the hard cap), so slow models aren't cut off mid-run. A turn that still times out records a stranded marker so the finished reply can be harvested into the room at the member's next turn instead of being lost.

三个设计点：

**① 硬上限 3 小时** `GROUP_TURN_HARD_CAP_MS = 180 * 60000`
但「会话可见地在干活」时会**延长 deadline**，避免慢模型被腰斩。

**② 回复选取很讲究** `pickGroupTurnReply`（:74-109）
从新到旧扫描，**优先取最后一条有实质内容的 assistant 消息**，而不是最后一条。

为什么？注释给了具体案例（#94376）：Codex 的一个 intent-ack 续接 nudge 可能先产出完整答案，然后对 nudge 本身回一个合成的 `(pass)`——如果简单取最后一条，这个 `(pass)` 就会**把真正的答案盖掉**。

如果范围内只有 pass，取**最新的那条 pass**（不是最旧的）。

**③ 失败的边界** `failedTurnBoundaryRow`
一旦遇到 failed-turn 边界就停止扫描：成员在「导致 provider 失败的工具调用之前」写的东西，不算它的回复。

---

## 七、三种路由模式（服务端独有）

服务端比桌面端多了路由能力（`hosted_room_router.py` / `hosted_room_lead.py`）：

| 模式 | 行为 | 是否用 LLM |
| --- | --- | --- |
| **everyone**（默认） | 没被 @ 就全体都答 | 否 |
| **auto** | 一次**廉价、无工具**的模型调用，选出这条消息该给谁 | 是（便宜的那种） |
| **lead** | 先发给「主持人」，它返回该谁接；不点名的回答只会唤醒主持人自己 | 是（主持人自己的会话） |

**auto 的关键约束**（`hosted_room_router.py:5-9`）：

> A room whose settings say `routing: auto` sends an unaddressed human message through one cheap, tool-less model call that picks the member(s) it is for. **The deterministic rules still come first and never reach the router**: an @mention or @all/@everyone, a scheduled post, and a message inside an existing thread.

即：**确定性规则优先**。@mention、定时投递、线程内回复，都不走路由器。

而且路由结果会**先写进房间日志**（`room.routed` 事件），然后才规划轮次——这样「规划器是日志的纯函数」，重启后重规划结果完全一致，不用再问一次模型。

路由器失败或答非所问 → 回落 everyone。

**lead 的红线**（`hosted_room_lead.py:5-7`）：

> Anything the lead answers that names no roster member **wakes the lead alone**: a routing answer can never broadcast.

主持人说错话不会意外广播给全员。

---

## 八、上下文怎么喂（`group-round-prompt.ts`）

每个成员看到的是**它上次之后的新增消息**，格式：

```
Name (user): 消息内容
Name: 消息内容
Name (you): 自己的话
```

带附件时追加 `[attached image: xxx.png]`。

**窗口限制**：`GROUP_CHAT_HISTORY_LIMIT` 条 **且** `GROUP_CHAT_HISTORY_CHARS` 字符，每条正文先截到 `GROUP_CHAT_HISTORY_LINE_CHARS`。**从新往旧取**，最新的那条永远保留。

**一个很细的坑**（:70-75 注释）：水位线提交时会**越过整个尾部**，所以超长 delta 的头部**永远不会在后续轮次补投**。因此必须在截断处标注确切条数，否则成员无法知道自己看到的房间是残缺的——通常缺的正是**启动这次对话的那条用户指令**。

**另一个安全细节**：成员回复会被重新发布给所有 peer，包在 `role=user` 的 prompt 里。如果回复里复刻了 Hermes 自己的控制帧开头（`[System note:`、`[CONTEXT COMPACTION` 等），对 peer 来说就像是 harness 输入。所以 `relabelMemberControlFrames` 会把开头改写成 `[member-quoted `——**词还在，可信形状没了**。

---

## 九、跨机群聊（`hosted_room_peer.py`）

支持把成员放到**另一台机器的 gateway** 上。协议 v2，关键是这句（:1-3）：

> The Desktop may bootstrap an invitation but is **never the issuer or runtime courier**: the target gateway verifies a scoped grant and the full task coordinates before admitting any model or tool work.

即：**桌面只能发起邀请，不能签发授权、不能中继运行时**。接收方 gateway 自己验证 scoped grant 和完整任务坐标。

传输模式：`direct` / `overlay` / `relay` / `pull` / `desktop`（v1 草案不兼容，混合 gateway 会**回落成桌面驱动**而不是接受弱 token）。

---

## 十、非桌面模式怎么用

### 10.1 入口是 gateway，不是 CLI

CLI 里**没有** `hermes group` 这类命令（我搜了 `hermes_cli/` 全部文件，只有 `shared_metrics_group_chats.py` 这个指标模块和 `telegram_managed_bot.py`）。

群聊的对外接口是 **gateway 的 JSON-RPC 方法集**（`tui_gateway/methods_groups.py:22-27`）：

```
groups.capabilities   groups.list         groups.list_all     groups.create
groups.state          groups.send         groups.rename       groups.members.update
groups.context        groups.log          groups.disband      groups.replicate
groups.replica_state  groups.promote      groups.demote       groups.stop
groups.continue       groups.retry        groups.approve      groups.peer.invite
groups.peer.revoke    groups.peer.register groups.attachment.upload
groups.attachment.download
```

### 10.2 三种非桌面用法

**① `hermes webapp`——浏览器版桌面（最直接）**

```bash
hermes webapp   # Open the browser-hosted Desktop the gateway serves
```
（`main.py:1558` 原文 docstring）

这就是**同一个桌面 UI，只是跑在浏览器里**。群聊功能完全一样，因为 driver 在 gateway 进程里，跟界面在哪无关。

**② `hermes serve` / `hermes dashboard`——无头服务端**

```bash
hermes serve       # 无头，供桌面/移动/自动化连接
hermes dashboard   # 带 UI 的本地 dashboard
```
（`main.py:2111-2113` 的命令列表里有 `serve`、`dashboard`、`webapp`、`desktop`）

`groups.capabilities` 返回的 `driver_ready` 表明 gateway 里的 hosted room worker 是否就绪（`methods_groups.py:250`）。没起来的话会报 `"Group Chat worker is unavailable. Restart the Hermes gateway and try again."`

**③ 直接用 JSON-RPC 驱动（脚本/第三方）**

任何能说 gateway JSON-RPC 的客户端都能建群、拉人、发消息、读日志。这就是「非桌面模式」的本质——**桌面只是恰好带 UI 的那个客户端**。

### 10.3 两种实现的选择逻辑

| 场景 | 用哪套 | 原因 |
| --- | --- | --- |
| 本地桌面，成员都在本机 | 桌面端 `group-rounds.ts` | 无需 gateway，JS 循环直接驱动 |
| `canonical:` 房间 | 服务端 hosted room | 房间由 gateway 拥有，桌面拒绝驱动 |
| 成员跨机器 | 服务端 hosted room | peer 协议在服务端 |
| 需要 lead/auto 路由 | 服务端 hosted room | 桌面端没有这两个模式 |
| 浏览器版 / 无头 | 服务端 hosted room | driver 在 gateway 进程里 |

---

## 十一、对 MySSH 的启发

你之前那份 [orca-borrowing-plan.md](./orca-borrowing-plan.md) 讨论的是「怎么管多个 agent」。Hermes 这套是**多 agent 怎么协作**，层级不同，但有三点值得注意：

### 11.1 「串行 + 硬上限」比想象中重要

MySSH 现在的 `send` 是往单个 tmux 会话投递。如果将来做「一次让多个 profile 都看这条」，最省事的做法是**并发**投递。但 Hermes 明确选了串行，理由在注释里：

> never parallel

因为并行时，成员 B 看不到成员 A 刚说的话——它就不知道 A 已经覆盖了什么。串行保证每个成员都基于**最新的房间状态**作答。

**如果 MySSH 要做多 profile 协作，串行是默认正确答案**，而且需要硬上限（Hermes 选的是 3 轮 × 10 条，很保守）。

### 11.2 「沉默」需要是一等公民

`(pass)` 这个约定很朴素，但它解决了一个真问题：**让成员有权不说话**。没有这个，每个成员都必须产出点什么，群聊就变成四份重复答案。

MySSH 的 `classify()` 现在把 `idle` 当作「干完了」。如果做协作，需要区分「干完了、有内容」和「干完了、无内容可加」——这其实和你 TODO 里「Quiet run」那条是同一个洞察。

### 11.3 「谁在等我」在多 agent 场景会放大

Hermes 的群聊里有个 `$groupNeedsYou` 信号，专门标「这个群在等你」。MySSH 的「需要你」现在按 agent 算；多 profile 协作时，**需要按「任务组」聚合**，否则 6 个 profile 会弹 6 条。

---

## 十二、可复用的具体做法

如果要在 MySSH 里实现类似能力，直接可抄的：

| 做法 | 出处 | 为什么好 |
| --- | --- | --- |
| **水位线增量喂上下文** | `watermarks` 键 `${thread}::${member}` | 每轮只给新增，token 省且语义准；支持并行话题 |
| **`epoch` 作废机制** | `group-chat.ts` | Stop 时自增，在飞轮次自行放弃，不用强杀进程 |
| **`stranded` + 收割** | `group-turns.ts` | 超时不丢回复，下次轮次补投 |
| **回复选取跳过 `(pass)`** | `pickGroupTurnReply` | 避免续接 nudge 的 pass 盖掉真答案 |
| **区分 `settled` / `capped`** | `group-rounds.ts:677` | 「聊完」和「被截断」对用户意义不同 |
| **控制帧改写为 `[member-quoted`** | `group-round-prompt.ts` | 防止成员输出伪造 harness 指令 |
| **确定性规则优先于 LLM 路由** | `hosted_room_router.py` | @mention 永远不进模型，省钱且可预测 |
| **路由结果先落日志再规划** | 同上 | 规划器成为日志纯函数，重启可重现 |

---

## 附：抓取说明

- 仓库元信息：`NousResearch/hermes-agent`，Python，273,983 stars，默认分支 `main`，许可证 `NOASSERTION`（未能识别具体类型）
- 仓库树共 33,422 个 blob，未截断
- 关键源码 17 个文件已下载到 `data/hermes-src/`（含 `README/SOURCE-NOTES.md` 标注出处）
- 本机 `curl.exe` 因 schannel `SEC_E_NO_CREDENTIALS` 失败，改用 DSH 自带 Node + `--use-system-ca` 成功
- **未验证**：官方文档站点（`hermes-agent.ac.cn` TLS 超时、`hermesagent.dev` Vercel 404、`docs.hermesagent.dev` Cloudflare 525）全部不可达，所有结论均来自源码
- **未深入**：Telegram 群观察（`telegram_group_observe.py`）、cron 投递到房间（`scheduler_delivery_room.py`）、kanban 编排（`apps/desktop/src/plugins/kanban/orchestration.tsx`）
