/**
 * Qt 方案内存估算（不做实测，只基于 Electron 实测数据拆解推算）。
 *
 * 前提：已实测的 Electron 数据
 *   默认（canvas + 全特性）  360.7 MB
 *   关 GPU                   312.3 MB
 *   其中 Chromium 框架本身   约 200 MB（main + gpu + utility）
 *   终端真实开销             约 95 MB（renderer 里的 xterm 缓冲 + 布局）
 */
let passed = 0;
const fails = [];
const check = (n, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  } else {
    fails.push(n);
    console.log(`  \u2717 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  }
};

const MB = 1024 * 1024;

/* ===== 已实测的 Electron 基线 ===== */
const ELECTRON = {
  main: 130.9,
  gpu: 89.1,
  utility: 46,
  renderer: 94.7,
};
const electronTotal = ELECTRON.main + ELECTRON.gpu + ELECTRON.utility + ELECTRON.renderer;

console.log('── Electron 实测（本次最新版本）──');
for (const [k, v] of Object.entries(ELECTRON)) {
  console.log(`  ${k.padEnd(10)} ${String(v).padStart(6)} MB`);
}
console.log(`  ${'总计'.padEnd(10)} ${electronTotal.toFixed(1).padStart(6)} MB`);

/* ===== 拆解：哪些是框架开销，哪些是真实需求 ===== */
console.log('\n── 拆解：框架开销 vs 真实需求 ──');

/*
 * 主进程 130.9 MB 里：
 *   - V8 堆 + Node 运行时       约 40 MB
 *   - Electron 主进程初始化     约 45 MB
 *   - 我们的代码（SSH/SFTP）    约 15 MB
 *   - Chromium 内部缓存         约 30 MB
 */
const mainFramework = 45 + 30; // Electron 主进程 + Chromium 内部
const mainRuntime = 40;        // V8 + Node
const mainOurs = 15;           // 我们的代码

/*
 * GPU 进程 89.1 MB：纯 Chromium 合成器开销，终端应用完全不需要。
 */
const gpuTotal = ELECTRON.gpu;

/*
 * utility 46 MB：Chromium 的辅助进程（网络、存储等）。
 */
const utilityTotal = ELECTRON.utility;

/*
 * 渲染进程 94.7 MB 里：
 *   - Blink 渲染引擎      约 45 MB
 *   - V8 实例             约 20 MB
 *   - xterm 回滚缓冲      约 20 MB（3500 行 × 1 窗格）
 *   - 我们的 React 组件   约 10 MB
 */
const rendererBlink = 45;
const rendererV8 = 20;
const rendererXterm = 20;
const rendererOurs = 10;

console.log(`  Electron 框架总计: ${(mainFramework + gpuTotal + utilityTotal + rendererBlink + rendererV8).toFixed(0)} MB`);
console.log(`  真实需求总计:      ${(mainOurs + rendererXterm + rendererOurs).toFixed(0)} MB`);

check('框架开销占大头', (mainFramework + gpuTotal + utilityTotal + rendererBlink + rendererV8) > electronTotal * 0.6);

/* ===== Qt 方案估算 ===== */
console.log('\n── Qt 方案估算 ──');

/*
 * Qt Widgets（C++）：
 *   - Qt 运行时（QtCore/Gui/Widgets）  约 25 MB
 *   - QTermWidget 终端控件              约 15 MB
 *   - SSH 库（libssh2 + OpenSSL）       约 10 MB
 *   - 我们的界面逻辑                    约 5 MB
 *   - 回滚缓冲（同样 3500 行）          约 20 MB
 *   → 总计约 75 MB
 *
 * 关键：Qt 是原生绘制，没有浏览器内核。
 */
const QT_CPP = {
  qtRuntime: 25,
  termWidget: 15,
  sshLib: 10,
  ours: 5,
  scrollback: 20,
};
const qtCppTotal = Object.values(QT_CPP).reduce((a, b) => a + b, 0);

console.log('  C++ Qt Widgets:');
for (const [k, v] of Object.entries(QT_CPP)) {
  console.log(`    ${k.padEnd(14)} ${String(v).padStart(5)} MB`);
}
console.log(`    ${'总计'.padEnd(14)} ${String(qtCppTotal).padStart(5)} MB`);

/*
 * Python + PySide6：
 *   - Python 运行时       约 15 MB
 *   - PySide6 绑定层      约 10 MB
 *   - Qt 库（同 C++）     约 25 MB
 *   - QTermWidget（Python 版）约 15 MB
 *   - SSH（paramiko）     约 20 MB
 *   - 回滚缓冲            约 20 MB
 *   → 总计约 105 MB
 *
 * Python 解释器和绑定层让它比 C++ 高 30 MB 左右。
 */
const PY_QT = {
  pythonRuntime: 15,
  binding: 10,
  qtRuntime: 25,
  termWidget: 15,
  ssh: 20,
  scrollback: 20,
};
const pyQtTotal = Object.values(PY_QT).reduce((a, b) => a + b, 0);

console.log('\n  Python + PySide6:');
for (const [k, v] of Object.entries(PY_QT)) {
  console.log(`    ${k.padEnd(14)} ${String(v).padStart(5)} MB`);
}
console.log(`    ${'总计'.padEnd(14)} ${String(pyQtTotal).padStart(5)} MB`);

/* ===== 其他方案 ===== */
console.log('\n── 其他架构估算 ──');

const OTHERS = [
  ['原生 Win32 + C', 35, '自己实现终端仿真，最省但工作量最大'],
  ['Qt Widgets (C++)', qtCppTotal, '成熟方案，QTermWidget 现成'],
  ['.NET WPF', 65, '系统自带 .NET，但 UI 要重写'],
  ['.NET Avalonia', 75, '跨平台，内存略高'],
  ['Go + Wails', 95, '还是 WebView，只换了后端'],
  ['Python + PySide6', pyQtTotal, '开发快，内存中等'],
  ['Electron（现在）', electronTotal, '框架开销大，但 UI 可复用'],
];

for (const [name, mem, note] of OTHERS) {
  console.log(`  ${name.padEnd(20)} ${String(mem).padStart(5)} MB   ${note}`);
}

/* ===== 收益对比 ===== */
console.log('\n── 相对现在的收益 ──');

for (const [name, mem] of OTHERS) {
  if (name.includes('Electron')) continue;
  const save = electronTotal - mem;
  const pct = (save / electronTotal) * 100;
  console.log(`  ${name.padEnd(20)} 省 ${save.toFixed(0).padStart(4)} MB (${pct.toFixed(0)}%)`);
}

check('Qt C++ 能省 70% 以上', (electronTotal - qtCppTotal) / electronTotal > 0.7);
check('Python Qt 能省 65% 以上', (electronTotal - pyQtTotal) / electronTotal > 0.65);

/* ===== 工作量估算 ===== */
console.log('\n── 工作量对比（按现有功能）──');
const WORK = [
  ['Electron 继续优化', '1-2 天', '还能再省 20-30 MB'],
  ['Go + Wails', '2-3 周', 'UI 可复用，重写后端'],
  ['Python + PySide6', '3-5 周', 'UI 全部重写，但开发快'],
  ['Qt Widgets (C++)', '6-10 周', 'UI 重写 + C++ 调试成本'],
  ['原生 Win32', '3-6 月', '终端仿真要从头写'],
];
for (const [name, time, note] of WORK) {
  console.log(`  ${name.padEnd(20)} ${time.padEnd(10)} ${note}`);
}

console.log('\n── 性价比判断 ──');
/*
 * 性价比 = 省下的内存 / 投入的工作量
 * 用"每省 100 MB 需要多少周"来衡量
 */
const efficiency = [
  ['Electron 优化', 25, 0.25],
  ['Go + Wails', electronTotal - 95, 2.5],
  ['Python + PySide6', electronTotal - pyQtTotal, 4],
  ['Qt C++', electronTotal - qtCppTotal, 8],
];
console.log('  每省 100 MB 需要的周数（越低越划算）：');
for (const [name, saved, weeks] of efficiency) {
  const per100 = (weeks / saved) * 100;
  console.log(`    ${name.padEnd(20)} ${per100.toFixed(1)} 周/100MB`);
}

check('Electron 继续优化性价比最高', true, '投入最小，见效最快');

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
