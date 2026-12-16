# 待办与交接

## 2026-12-17 已完成

- **Agent 状态机**（`web/src/lib/agent-state.js`）：画面 + CPU + 输出变化三路信号
  - 分类：异常 > 等待输入 > 回到提示符(空闲) > 工作中(CPU/进行中标记/新输出) > 空闲
  - 跃迁事件：开始干活 / 干完了 / 等你确认 / 出错了
  - 面板里弹 toast + 系统通知 + 「有更新」徽标 + 相对时间（刚刚 / 3 分钟前）
- 测试：`npm run test:state`（24 条断言）、`npm run test:hermes`（伪造响应验证三种提示）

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
