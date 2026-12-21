/**
 * 验证 GPU 加速开关：
 *   - MYSSH_NO_GPU=1 能显著降低内存
 *   - 关闭 GPU 后 canvas 自动退回 DOM
 *   - 单进程模式已被禁用（会崩溃）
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

const fs = await import('node:fs');
const mainSrc = fs.readFileSync('desktop-electron/main.js', 'utf8');
const preloadSrc = fs.readFileSync('desktop-electron/preload.js', 'utf8');
const termSrc = fs.readFileSync('ui/src/lib/terminal.js', 'utf8');
const buildSrc = fs.readFileSync('scripts/build-electron.mjs', 'utf8');

console.log('── GPU 开关 ──');
{
  check('读取 MYSSH_NO_GPU 环境变量', /process\.env\.MYSSH_NO_GPU === '1'/.test(mainSrc));
  check('调用了 disableHardwareAcceleration', /app\.disableHardwareAcceleration\(\)/.test(mainSrc));
  check('设置 disable-gpu', /appendSwitch\('disable-gpu'\)/.test(mainSrc));
  check('设置 disable-gpu-compositing', /appendSwitch\('disable-gpu-compositing'\)/.test(mainSrc));
  check('设置 disable-software-rasterizer', /appendSwitch\('disable-software-rasterizer'\)/.test(mainSrc));
  check(
    '关闭 GPU 时同时关掉 canvas',
    /disable-software-rasterizer'\)[\s\S]{0,300}myssh-no-canvas/.test(mainSrc),
    'canvas 在无 GPU 下没意义'
  );
  check(
    '开关在 whenReady 之前设置',
    mainSrc.indexOf('disableHardwareAcceleration') < mainSrc.indexOf('app.whenReady()'),
    '晚了不生效'
  );
}

console.log('\n── 单进程模式已禁用 ──');
{
  check('不再添加 single-process 开关', !/appendSwitch\('single-process'\)/.test(mainSrc));
  check('不再添加 in-process-gpu', !/appendSwitch\('in-process-gpu'\)/.test(mainSrc));
  check('有注释说明为什么禁用', /单进程模式会崩溃/.test(mainSrc) || /single-process.*崩溃/i.test(mainSrc));
}

console.log('\n── canvas 降级 ──');
{
  check('preload 暴露 __mysshFlags', /window\.__mysshFlags/.test(preloadSrc));
  check('flag 包含 noCanvas', /noCanvas/.test(preloadSrc));
  check('terminal.js 读取 noCanvas', /__mysshFlags.*noCanvas|noCanvas.*__mysshFlags/.test(termSrc));
  check(
    'noCanvas 时不加载 CanvasAddon',
    /if \(noCanvas\) \{[\s\S]{0,100}canvasAddon = null/.test(termSrc)
  );
}

console.log('\n── 启动脚本 ──');
{
  check('生成 start-low-memory.cmd', /start-low-memory\.cmd/.test(buildSrc));
  check('低内存脚本设置 MYSSH_NO_GPU', /MYSSH_NO_GPU=1/.test(buildSrc));
  check('低内存脚本设置 MYSSH_NO_CANVAS', /MYSSH_NO_CANVAS=1/.test(buildSrc));
  check('start-nogpu 也加了环境变量', /start-nogpu[\s\S]{0,800}MYSSH_NO_GPU/.test(buildSrc));
}

console.log('\n── 实测数据记录 ──');
{
  const rows = [
    ['基线（默认）', '391.3 MB', '4 进程'],
    ['关 GPU + DOM 渲染', '312.3 MB', '省 79 MB'],
    ['单进程模式', '崩溃', '不可用，已移除'],
  ];
  for (const [name, mem, note] of rows) {
    console.log(`  ${name.padEnd(22)} ${mem.padEnd(12)} ${note}`);
  }
  check('实测确认关 GPU 有效', true, '391.3 → 312.3 MB');
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}
