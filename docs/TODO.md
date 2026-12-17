# 待办与交接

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

- 多个 agent 同时跑时，提示会连着弹；可以合并成「2 个 agent 在等你」这种汇总提示
- 系统通知需要用户授权（`Notification.requestPermission`），首次要引导一下
- 「前台」按钮还没在真机点过（会真的 attach 进 tmux）

## 2026-12-16 交接记录

## 明天继续（按优先级）

### 1. 代理中心包成对话框
- `AgentCenter.jsx` / `AgentDetail.jsx` 代码还在，但侧边栏删除后**没有任何入口**（原来命令面板调 `setSidePanel('agents')`，已移除死链）
- 计划：用 `DialogShell` 包一层，命令面板恢复「代理中心…」入口
- 需要确认：它和「Hermes 工作区」是否重叠（前者扫远端进程，后者管 tmux 会话），是否合并成一个 Agent 面板

### 2. 通知 / 未读标记验证
- `Hermes.jsx` 已实现：状态跃迁到 `blocked`/`errored` 时 `toast` + 系统通知 + 行上「有更新」徽标
- 未验证：需要真实状态跃迁才能触发
- 可测路径：起一个 tmux 会话跑 hermes，在 CLI 里让它进入等待输入，观察面板

### 3. 真机验证「前台」全流程
- 现在点「前台」= 当前标签页右侧开新窗格 → `tmux has-session || tmux new -d -s hermes-<name>` → `tmux attach`
- 需要确认：窗格正常出现、CLI 可用、关掉客户端后 tmux 会话仍在、再次「前台」能接回
- 注意：会真的在远端启动一个 hermes agent

### 4. 自动重连断言修正
- SIGKILL 服务端后现象：`RC-MARK` 计数 `1 → 0 → 1`，说明**重连成功且重新执行了启动命令**
- 之前的测试断言写成「次数 > 1」所以误判失败；应改为「终端被重置后又出现启动标记」

### 5. 小项
- 命令面板分组名「代理」现在只剩主机密钥/快捷键/关于/帮助/偏好设置，建议改名「其他」
- README 补：`Ctrl+滚轮` 调字号、`Alt+1..9` 切窗格、SFTP 8MB 分块不限大小、Hermes 工作区

## 已知待确认

- 跨平台 Release：workflow 已就绪（windows/macos-13/ubuntu 矩阵），但**还没有打过 tag 触发过**；macOS 是 ad-hoc 签名，首次打开需右键
- `deploy-electron.mjs` 目前只处理 Windows（LOCALAPPDATA + 桌面快捷方式）

## 常用命令

```powershell
# 环境（node 不在 PATH 时）
$nodeDir = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin'
$env:PATH = "$nodeDir;$env:PATH"

node scripts/build-web.mjs        # 构建界面
node scripts/build-electron.mjs   # 打包 dist/MySSH-electron
node scripts/deploy-electron.mjs  # 部署到 %LOCALAPPDATA%\MySSH-app + 更新桌面快捷方式

npm test            # 冒烟
npm run test:ui     # 界面（无头 Edge）
npm run test:panes  # 多窗格 / 按窗格 SFTP
npm run test:real   # 真机回归
```

## 仓库

- GitHub：https://github.com/ziyoo0830/myssh （public，main）
- 本地 git：`C:\Users\Administrator\AppData\Local\MinGit\cmd\git.exe`（便携版，不在 PATH）
- 已设置 `http.schannelCheckRevoke=false`（否则 push 报证书吊销检查失败）
- 发布：推 tag `v1.0.0` 触发 `.github/workflows/release.yml`，三平台产物自动挂到 Release
