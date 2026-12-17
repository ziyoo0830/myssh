/** 验证「窗格内提示条」：agent 干完活后，在它自己的窗格里弹出提示。 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import puppeteer from 'puppeteer-core';

const tmp = path.join(os.tmpdir(), 'myssh-notice');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
fs.writeFileSync(
  path.join(tmp, 'sessions.json'),
  JSON.stringify({
    folders: [],
    sessions: [
      {
        id: 'sess_notice',
        name: 'hermes-agent2',
        host: '127.0.0.1',
        port: 2222,
        username: 'demo',
        auth: { method: 'password', password: 'demo' },
      },
    ],
  }),
  'utf8'
);

process.env.MYSSH_DATA_DIR = tmp;
const demo = (await import('./demo-server.js')).startDemoServer({ port: 2222, quiet: true });
const { startServer } = await import('../server/index.js');
const app = startServer({ port: 53073 });
await Promise.all([new Promise((r) => demo.once('listening', r)), new Promise((r) => app.once('listening', r))]);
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
p.on('console', (m) => { if (m.text().includes('[monitor]')) console.log('[page]', m.text()); });

// 伪造扫描结果：先干活，然后干完
let step = 0;
const frames = [
  { state: 'working', preview: '⠋ 反思... · 3s', cpu: 12 },
  { state: 'working', preview: '⠋ 反思... · 8s', cpu: 12 },
  { state: 'idle', preview: 'agent2 ❯ 输入 / 浏览命令，或按 Ctrl+P 打开命令面板', cpu: 0 },
  { state: 'idle', preview: 'agent2 ❯ 输入 / 浏览命令，或按 Ctrl+P 打开命令面板', cpu: 0 },
];
await p.setRequestInterception(true);
let scanHits = 0;
p.on('request', (req) => {
  if (req.url().includes('/api/agents/scan')) {
    scanHits += 1;
    const f = frames[Math.min(step, frames.length - 1)];
    step += 1;
    const body = {
      providers: [{ id: 'hermes', label: 'Hermes', count: 1 }],
      agents: [
        {
          id: 'hermes:agent2',
          provider: 'hermes',
          kind: 'hermes',
          name: 'agent2',
          label: 'hermes-agent2',
          tmuxSession: 'hermes-agent2',
          inTmux: true,
          attached: false,
          running: true,
          pid: 42,
          cpu: f.cpu,
          uptimeSeconds: 120,
          state: f.state,
          preview: f.preview,
        },
      ],
      sessions: [],
      raw: '',
    };
    return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  }
  return req.continue();
});

await p.evaluateOnNewDocument(() => { try { localStorage.setItem('myssh.agentIntroShown', '1'); } catch { /* ignore */ } });
await p.goto('http://127.0.0.1:53073/', { waitUntil: 'networkidle0' });
await p.waitForSelector('#welcome .welcome-session');
await p.evaluate(() => document.querySelector('#welcome .welcome-session').click());
await p.waitForSelector('.pane .xterm-screen', { timeout: 20000 });

let notice = null;
for (let i = 0; i < 20; i += 1) {
  await sleep(1500);
  notice = await p.evaluate(() => {
    const el = document.querySelector('.pane-notice');
    return el ? { kind: el.className, text: el.textContent.replace(/\s+/g, ' ').trim() } : null;
  });
  if (notice) break;
}
console.log('扫描请求次数:', scanHits);
console.log('窗格提示:', JSON.stringify(notice));
const ok = Boolean(notice && notice.text.includes('干完了'));
console.log('页面错误:', errs.slice(0, 2));
console.log(ok ? '✅ 窗格内提示通过' : '❌ 没弹窗格提示');

await b.close();
app.close();
demo.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
