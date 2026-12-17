# 待办与交接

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

## 尚未做

- 10 飞书远程审批、11 多主机总览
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
