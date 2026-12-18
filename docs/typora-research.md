# React 能仿制 Typora 吗？——基于本机 v9.2.0 二进制的逆向调研

> 调研对象：`C:\Program Files\Typora` v9.2.0（Electron）
> 方法：静态拆包分析（asar 解包、符号统计、CSS 规则、官方文档），未运行程序
> 结论分级：**[观测]** = 直接从文件读出；**[推断]** = 基于观测的工程判断

---

## 一句话结论

**能仿，但「仿个能用的」和「仿到 Typora 级」差一个数量级。**

真正的壁垒**不是**"把 Markdown 渲染成好看的 HTML"（这是开源库十分钟的事），而是两件被严重低估的事：

1. **往返保真**——用户写什么，存盘就还是什么，一个空格都不能自作主张；
2. **混合视图揭示机制**——同一份 DOM 既是渲染结果、又保留语法标记，靠 CSS 在光标处"变出" `**` `[](url)`。

Typora 为此手写了一整套节点树 + 自定义撤销栈 + 手写 DOM 操作，**没有用任何现成 markdown 编辑器框架**。

---

## 一、Typora 的真实架构（观测）

### 1.1 包结构

`resources/app/` 下：

| 路径 | 大小 | 内容 |
|---|---|---|
| `atom.asar` | 170 KB | 主进程：`DocumentController.js`、`FilesOp.js`、`Setting.js`、`menu.js`、`WindowController.js` |
| `lib.asar` | 6.1 MB | MathJax(SVG)、mermaid(`diagram.min.js` 1.18 MB)、CodeMirror 5、jimp、pdf-lib、aws-sdk |
| `app/window/frame.js` | **1.5 MB** | 渲染进程全部 UI + **整个编辑器**（压缩成 2 行） |
| `app/editor/EmojiSearchMap.js` | 50 KB | emoji 表 |
| `window.html` | 76 KB | 单文件巨型模板，`#write` 是编辑区 |
| `setting-dist/` | — | **React** (CRA 构建) 偏好设置页 |
| `style/themes/` | — | 纯 CSS 主题 |
| `node_modules/` | — | chokidar、spellchecker、vscode-ripgrep、fswin、electron-dl |

**[观测]** `frame.js` 1.5 MB 压缩后代码，粗估未压缩 4–5 MB / 8–12 万行，且**编辑器核心就活在这一个文件里**。

### 1.2 编辑器核心：不是"预览"，是"带标记的渲染 DOM"

`window.html` 里：

```html
<div id="write" contenteditable="false" spellcheck="true" tabindex="-1"><p>&nbsp;</p></div>
```

`contenteditable="false"` —— 主编辑区**默认不可编辑**。编辑权限由 JS 动态下放到**当前获得焦点的那个块**（`_a.prototype.setUneditable`、129 处 `contentEditable` 操作）。这是"块级编辑"模型，不是整篇 contenteditable。

**关键 trick —— 语法标记靠 CSS 隐藏/揭示**（`style/base-control.css`）：

```css
.md-expand .md-content, .md-expand .md-meta { display: inline; opacity: inherit }
.md-expand-on-selection .md-meta { display: inline }
.md-expand > img { display: none }
```

`frame.js` 里 `.md-before` / `.md-after` / `.md-pair-s` 成对存在，构造方式：

```js
var n = document.createElement("SPAN");
n.classList.add("md-before");   // 或 md-after
n.textContent = i;              // i 就是 "**"、"["、"](" 这些原始标记
```

> **[观测]** Typora 渲染出来的每个 `**加粗**` 节点里，`**` 是**真实存在的 DOM 文本节点**，被 `.md-meta` 类隐藏；光标进入时给块加 `.md-expand`，CSS 立刻把标记显示出来。
>
> **[推断]** 这就是"所见即所得"的全部魔法——**不是渲染完再反查源码，而是渲染时就地保留源码碎片**。

### 1.3 节点树 + 自定义撤销栈

`frame.js` 中的节点类型（switch case 实证）：

- **块级**：`paragraph` `heading` `fences` `blockquote` `list` `list_item` `table` `hr` `math_block` `meta_block` `html_block` `toc` `def_link` `footnote` `code`
- **行内**：`strong` `em` `del` `code` `link` `image` `inline_math` `emoji` `html_inline` `br`

核心 API：`nodeMap`、`getClosetBlock()`、`upStream()`、`isType()`、`toHTML()`（114 处）。

撤销**不用浏览器原生栈**：

```js
d.undo = d.undo.concat(u.command.undo)
d.redo = d.redo.concat(u.command.redo)
```

`buildReplaceUndo` 出现 **149 次** —— 每个编辑操作都手工构造对应的反向操作。**[推断]** 这是为了保证"撤销粒度 = 用户心智里的一个动作"，浏览器 execCommand 的撤销栈做不到。

### 1.4 双向序列化

每个节点同时具备两条输出路径：

- `toHTML()` → 屏幕渲染
- `getMarkdown()` → 存盘（`wordCount` 里 `File.sync(...); this.editor.getMarkdown()`）

**[推断]** 同一棵节点树、两种投影。这是"所见即所得"和"文件干净"能同时成立的根本原因。

### 1.5 多窗口/多实例增量同步

```js
t.syncChange([{ type: "sync", id: n.cid, cmChanges: i }])
```

`cid` 是节点唯一 id。变更按**节点 id 粒度**广播，主进程 `DocumentController.syncChange()` 转发给同文档的其它窗口，对端执行 `File.editor.applyChange(...)`。

配套的崩溃恢复：`snap` / `nodeMap` / `srcHist` / `lastSync` + 文件 mtime 比对 → 判定内存快照是否还有效（`isSnapValid()`），失效才回读磁盘。

### 1.6 第三方依赖清单（这是"哪部分能买、哪部分必须自研"的分界线）

| 能力 | 用了什么 | 说明 |
|---|---|---|
| 数学公式 | **MathJax**（SVG 输出） | 现成，直接换 KaTeX 也行 |
| 图表 | **mermaid**（flowchart/sequence，1.18 MB） | 现成 |
| 代码高亮 | **CodeMirror 5** 的 mode | 注意：**没有** highlight.js / prism / Shiki |
| Markdown 解析 | **无**（markdown-it 0 处、marked 仅 jQuery 内部噪声） | **解析器是自己写的** |
| Markdown 序列化 | **无** | **自己写的** |
| 编辑框架 | **无**（ProseMirror/Lexical/Slate 全部 0 处） | **自己写的** |
| 图片处理 | jimp | 粘贴图片、缩放 |
| PDF 导出 | pdf-lib + pdf-designer | |
| 图床上传 | aws-sdk（S3 兼容） | |
| 文件监听 | chokidar | |
| 全库搜索 | vscode-ripgrep | |
| 拼写检查 | spellchecker（原生模块） | |
| UI 底座 | **jQuery + Bootstrap**（老派） | |

> **[观测]** Typora 自己的**偏好设置页是 React 写的**（CRA 产物，400 处 React API 命中）。
> 也就是说：**作者本人认为 React 适合写外围 UI，但正文编辑器他选择手写 DOM**。这不是"React 做不到"，而是 2015 年的技术选型 + 对输入法/光标/撤销栈的极致控制欲。

---

## 二、React 侧的四条可行路线

| 路线 | 代表库 | 与 Typora 的接近度 | 主要代价 |
|---|---|---|---|
| **A. ProseMirror 系** | Tiptap、ProseMirror | ★★★★☆ | schema 强约束，"保留原始标记文本"要绕路（Decoration + widget）；Markdown 往返需 remark 双栈 |
| **B. Milkdown** | Milkdown（ProseMirror + remark） | ★★★★★ | 原生 Markdown 双向、插件化最省事；社区主题/组件生态偏小 |
| **C. Lexical** | Meta Lexical | ★★★☆☆ | 性能与可控性最好，但 Markdown 支持要自己从头搭 |
| **D. CodeMirror 6 + 装饰器** | CM6（= Obsidian Live Preview 路线） | ★★★★☆ | 保真度最高（源码就是真相），但"排版"能力弱于真 WYSIWYG |

**推荐：B（Milkdown）做主干，A（Tiptap）做备选。**
理由：Typora 的本质是"节点树 ↔ Markdown 双向"，Milkdown 的 remark 管线天然对齐；而 ProseMirror 的 `NodeView` 正好对应 Typora 的"原子块 + 内部子编辑器"（表格、代码块、数学块）。

**不推荐**从零手写（D 之外的第五条路）：`frame.js` 那 1.5 MB 就是这条路的代价。

---

## 三、真正的难点排序（按吃掉的工时）

| # | 难点 | 为什么难 | 相对权重 |
|---|---|---|---|
| 1 | **Markdown 往返保真** | 表格对齐方式、列表缩进 2/4 空格、引用块空行、尾随空格、换行风格……用户会逐字节比对 | ★★★★★ |
| 2 | **混合视图揭示** | 光标进入才显示 `**`，且光标位置要在"显示标记"和"不显示标记"间保持稳定 | ★★★★★ |
| 3 | **中文/IME 输入** | 拼音候选期间不能触发重排；`compositionstart/end` 与节点重建必须隔离 | ★★★★☆ |
| 4 | **表格编辑** | 增删行列、拖拽调宽、对齐方式、单元格内换行 | ★★★★☆ |
| 5 | **原子块** | 代码块/数学块/图表块内部是独立编辑器（Typora 就是嵌 CodeMirror） | ★★★☆☆ |
| 6 | **大文件性能** | Typora 有"文件太大不渲染"的降级（`ty-oversize-body`） | ★★★☆☆ |
| 7 | **多窗口同步 + 崩溃恢复** | 节点级 diff 广播、快照校验、mtime 冲突 | ★★★☆☆ |
| 8 | **导出** | PDF（分页/字体嵌入）、HTML、图片 | ★★★☆☆ |
| 9 | **主题系统** | **最简单**——纯 CSS 文件，用户目录里 `my.css` `my1.css` `whitebox.css` 就是证据 | ★☆☆☆☆ |

---

## 四、工作量估算 [推断，非观测]

| 目标档位 | 覆盖能力 | 人力估算 |
|---|---|---|
| **L1 能写** | GFM 渲染、标题/列表/引用/代码块、存盘、主题 | **2–4 人月** |
| **L2 日常可用** | + 混合视图、表格编辑、图片粘贴、查找替换、大纲 | **6–10 人月** |
| **L3 对标 Typora** | + 往返保真、数学/图表、PDF/图片导出、多窗口同步、崩溃恢复、图床 | **1.5–3 人年** |
| **L4 生态级** | + 主题市场、插件 API、Pandoc 互转、多语言 | 另算 |

参照系：`frame.js` 单文件 ≈ 8–12 万行，这是 Typora 团队近十年的累积。**[推断]** L3 是"重写一遍"的量级，不是"加个功能"。

---

## 五、对 MySSH 项目的具体建议

现有栈（`package.json` 已确认）：

```
Electron + React 19 + esbuild 打包 + 无 HTTP 服务（全程 IPC）
```

**好消息**：`react@19.3.1` / `react-dom@19.3.1` / `esbuild` 已在 `devDependencies`，`ui/src` 是现成 React 工程，构建链路 `build-ui → build-electron → deploy` 已跑通。加一个 Markdown 模块**几乎零基础设施成本**。

**建议路线**：

1. **先做 L1 原型（1–2 周）**：Milkdown + `remark-gfm` + `katex`，塞进现有 `ui/src/components/` 作为一个新 Tab 类型。
2. **验证三个致命点再决定投入**：
   - 粘贴一段含表格/公式的 Markdown，存盘再打开，**字节级比对**是否一致；
   - 中文输入法连续输入 200 字不丢字、不跳光标；
   - 10 万字符文件滚动是否卡顿。
3. **主题直接复用 Typora 生态**：Typora 主题就是 `.css`，`%APPDATA%\Typora\themes\*.css` 可读，做一层变量映射即可"白嫖"整个主题库（**注意授权，不要打包分发**）。
4. **不要碰的**：自研解析器、自研撤销栈、自研光标模型——这三样是 Typora 的全部技术债来源。

**定位建议**：MySSH 已有 SSH + agent 面板 + SFTP。Markdown 笔记如果做成"**远程服务器上的笔记**"（直接读写远端 `~/.notes`），就和现有 SFTP/SSH 能力形成合力，而不是做一个"又一个本地 Typora 替代品"。

---

## 附：证据索引

| 结论 | 证据位置 |
|---|---|
| 主编辑区块级可编辑 | `window.html` → `<div id="write" contenteditable="false">` |
| 标记靠 CSS 揭示 | `style/base-control.css` → `.md-expand .md-meta { display: inline }` |
| 标记是真实 DOM 节点 | `frame.js` → `classList.add("md-before") / ("md-after")` |
| 自研节点树 | `frame.js` → `nodeMap`、`getClosetBlock`、`case a.paragraph/heading/fences/table/...` |
| 自研撤销栈 | `frame.js` → `buildReplaceUndo` ×149、`command.undo.concat(...)` |
| 双投影 | `frame.js` → `toHTML()` ×114、`getMarkdown()` |
| 节点级同步 | `frame.js` → `syncChange([{type:"sync", id:n.cid}])`；`atom/DocumentController.js:36-44` |
| 无编辑框架 | 全文统计：ProseMirror 0、markdown-it 0、highlight.js 0、prism 0 |
| 设置页是 React | `setting-dist/static/js/1.304e4a41.chunk.js` → 400 处 React API |
| 主题即 CSS | `%APPDATA%\Typora\themes\*.css`（github/newsprint/night/pixyll + 用户自建 6 个） |
| 大文件降级 | `window.html` → `#ty-oversize-body`「The file is too large to render in Typora」 |

---

*调研工具：Node.js 手写 ASAR 解析器（`data/research/typora/asar.js`）；解包产物在 `data/research/typora/extract/`*
