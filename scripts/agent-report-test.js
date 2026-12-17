/**
 * Agent 自动汇报测试（不需要在窗格里打开 agent）：
 * 只要连着主机，agent 状态跃迁就要在界面里提示出来。
 *   working → blocked  应提示「在等你确认」
 *   working → idle     应提示「干完了」
 */
import puppeteer from 'puppeteer-core';
import { startDemoServer } from './demo-server.js';
import { startServer } from '../server/index.js';

const DEMO_PORT = 2222;
const APP_PORT = 53111;
const once = (emitter, event) => new Promise((r) => emitter.once(event, r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const fails = [];
const check = (name, cond, extra = '') => {
  if (cond) { passed += 1; console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`); }
  else { fails.push(name); console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
};

const demo = startDemoServer({ port: DEMO_PORT, quiet: true });
const app = startServer({ port: APP_PORT });
await Promise.all([once(demo, 'listening'), once(app, 'listening')]);

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: true,
  args: ['--no-sandbox'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 780 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

// 伪造 scan：working → blocked → working → idle
let step = 0;
const frames = [
  { state: 'working', preview: '⠋ 反思... · 3s' },
  { state: 'working', preview: '⠙ 反思... · 6s' },
  { state: 'blocked', preview: '确认执行吗？\n? ❯ ' },
  { state: 'blocked', preview: '确认执行吗？\n? ❯ ' },
  { state: 'working', preview: '⠸ 工作中… · 4s' },
  { state: 'idle', preview: 'agent2 ❯ 输入 / 浏览命令' },
  { state: 'idle', preview: 'agent2 ❯ 输入 / 浏览命令' },
];
await page.setRequestInterception(true);
page.on('request', (req) => {
  if (req.url().includes('/api/agents/scan')) {
    const f = frames[Math.min(step, frames.length - 1)];
    step += 1;
    return req.respond({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        providers: [{ id: 'hermes', label: 'Hermes', count: 1 }],
        agents: [
          {
            id: 'hermes:agent2',
            provider: 'hermes',
            kind: 'hermes',
            name: 'agent2',
            label: 'hermes-agent2',
            tmuxSession: 'hermes-agent2',
            running: true,
            pid: 42,
            cpu: 0,
            state: f.state,
            preview: f.preview,
          },
        ],
        sessions: [],
        raw: '',
      }),
    });
  }
  return req.continue();
});

  // 关掉首次「开启桌面通知」引导，避免弹窗挡住测试
  await page.evaluateOnNewDocument(() => {
    try { localStorage.setItem('myssh.agentIntroShown', '1'); } catch { /* ignore */ }
  });
await page.goto(`http://127.0.0.1:${APP_PORT}/`, { waitUntil: 'networkidle0' });
await page.waitForSelector('#welcome .welcome-session');
await page.evaluate(() => document.querySelector('#welcome .welcome-session').click());
await page.waitForSelector('.pane .xterm-screen', { timeout: 20000 });

const seen = new Set();
const titles = [];
for (let i = 0; i < 45; i += 1) {
  await sleep(1200);
  const toast = await page.evaluate(() => {
    const el = document.querySelector('#toast');
    return el && el.classList.contains('show') ? el.textContent.trim() : '';
  });
  if (toast) seen.add(toast);
  titles.push(await page.title());
}

const all = [...seen].join(' | ');
console.log('出现过的提示:', JSON.stringify([...seen]));
check('汇报「在等你确认」', all.includes('在等你确认'));
check('汇报「干完了」', all.includes('干完了'));
check('没有误报「出错了」', !all.includes('出错了'));
const counted = titles.find((x) => /^\(\d+\) MySSH$/.test(x)) || titles[0];
check('标题栏显示待介入数量', /^\(\d+\) MySSH$/.test(counted), counted);

check('全程无页面错误', errors.length === 0, errors.slice(0, 1).join(''));

console.log(`\n${passed}/${passed + fails.length} 通过`);
await browser.close();
app.close();
demo.close();
process.exit(fails.length ? 1 : 0);
