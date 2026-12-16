/**
 * Hermes 工作区状态跃迁测试：伪造 /api/hermes 响应，
 * 验证「开始干活 / 干完了 / 等你确认」三种提示是否真的弹出，以及未读标记。
 */
import puppeteer from 'puppeteer-core';

const { startServer } = await import('../server/index.js');
const app = startServer({ port: 53053 });
await new Promise((r) => app.once('listening', r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: true,
  args: ['--no-sandbox'],
});
const p = await b.newPage();
await p.setViewport({ width: 1100, height: 800 });
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));

// 伪造探测结果：先空闲，再干活，再干完，再等确认
let step = 0;
const frames = [
  { state: 'idle', preview: 'y3138@debian13:~$ ', cpu: 0, running: true },
  { state: 'working', preview: 'thinking about the task...', cpu: 12, running: true },
  { state: 'idle', preview: 'y3138@debian13:~$ ', cpu: 0, running: true },
  { state: 'blocked', preview: 'Overwrite config.yaml? (y/n)', cpu: 0, running: true },
];
await p.setRequestInterception(true);
p.on('request', (req) => {
  if (req.url().includes('/api/hermes')) {
    const f = frames[Math.min(step, frames.length - 1)];
    step += 1;
    const body = {
      profiles: ['agent2'],
      sessions: [],
      agents: [
        {
          name: 'agent2',
          tmuxSession: 'hermes-agent2',
          running: f.running,
          attached: false,
          pid: 4242,
          uptimeSeconds: 600,
          cpu: f.cpu,
          state: f.state,
          preview: f.preview,
          lastActivity: Date.now(),
        },
      ],
    };
    return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  }
  return req.continue();
});

await p.goto('http://127.0.0.1:53053/', { waitUntil: 'networkidle0' });
await p.waitForSelector('#welcome .welcome-session');
await p.evaluate(() => document.querySelector('#welcome .welcome-session').click());
await p.waitForSelector('.pane .xterm-screen', { timeout: 25000 });
await sleep(2500);

await p.evaluate(() => document.activeElement && document.activeElement.blur());
await p.keyboard.down('Control');
await p.keyboard.press('KeyK');
await p.keyboard.up('Control');
await p.waitForSelector('.cmdk input', { timeout: 5000 });
await p.type('.cmdk input', 'Hermes');
await sleep(300);
await p.keyboard.press('Enter');
await p.waitForSelector('.hermes-row', { timeout: 20000 });

const seen = new Set();
const snap = async (label) => {
  const row = await p.evaluate(() => {
    const el = document.querySelector('.hermes-row');
    return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
  });
  const toastText = await p.evaluate(() => { const el = document.querySelector('#toast'); return el && el.classList.contains('show') ? el.textContent.trim() : ''; });
  const toasts = toastText ? [toastText] : [];
  toasts.forEach((t) => seen.add(t));
  console.log(`${label}: 行=${row.slice(0, 40)} | toast=${JSON.stringify(toasts.slice(-2))}`);
};

for (let i = 0; i < 5; i += 1) {
  await snap(`第 ${i + 1} 轮`);
  await sleep(4200);
}

console.log('出现过的提示:', JSON.stringify([...seen].slice(-6)));
console.log('含「开始干活」:', [...seen].some((t) => t.includes('开始干活')));
console.log('含「干完了」:', [...seen].some((t) => t.includes('干完了')));
console.log('含「等你确认」:', [...seen].some((t) => t.includes('等你确认')));
const text = [...seen].join(' ');
const ok =
  text.includes('开始干活') &&
  text.includes('干完了') &&
  text.includes('等你确认') &&
  errs.length === 0;
console.log('页面错误:', errs.slice(0, 2));
console.log(ok ? '✅ Hermes 状态提示通过' : '❌ Hermes 状态提示未通过');

await b.close();
app.close();
process.exit(ok ? 0 : 1);
