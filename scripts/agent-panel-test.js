/**
 * Agent 面板测试：分组置顶、问题摘要、一键审批、发消息、启动配置。
 * 用伪造的 /api/agents/scan 驱动，POST 动作只记录不真正执行。
 */
import puppeteer from 'puppeteer-core';
import { startDemoServer } from './demo-server.js';
import { startServer } from '../server/index.js';

const DEMO_PORT = 2222;
const APP_PORT = 53121;
const once = (e, n) => new Promise((r) => e.once(n, r));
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
await page.setViewport({ width: 1200, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });

const calls = [];
const base = (id, name, state, extra = {}) => ({
  id: `hermes:${name}`,
  provider: 'hermes',
  kind: 'hermes',
  name,
  label: `hermes-${name}`,
  tmuxSession: `hermes-${name}`,
  running: state !== 'offline',
  pid: 100 + Number(id),
  cpu: state === 'working' ? 12 : 0,
  state,
  preview: 'some output',
  ...extra,
});

const blockedScreen = [
  '│ ▸ 确认执行吗？将运行：mkdir -p /tmp/demo │',
  '│ ❯ 1. 确认执行 (Recommended)              │',
  '│ 2. 取消                                  │',
].join('\n');

const agents = [
  base(1, 'agent2', 'blocked', {
    question: '确认执行吗？将运行：mkdir -p /tmp/demo',
    choices: [
      { index: 1, label: '确认执行', selected: true },
      { index: 2, label: '取消', selected: false },
    ],
    preview: blockedScreen,
  }),
  base(2, 'agent3', 'working'),
  base(3, 'agent4', 'idle'),
  base(4, 'hermes', 'offline', { running: false, pid: null }),
];

await page.setRequestInterception(true);
page.on('request', (req) => {
  const url = req.url();
  if (url.includes('/api/agents/scan')) {
    return req.respond({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ providers: [{ id: 'hermes', label: 'Hermes', count: 4 }], agents, sessions: [], raw: '' }),
    });
  }
  if (url.includes('/api/agents/')) {
    calls.push({ url: url.split('/api/agents/')[1], body: JSON.parse(req.postData() || '{}') });
    return req.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  }
  return req.continue();
});

await page.evaluateOnNewDocument(() => {
  try { localStorage.setItem('myssh.agentIntroShown', '1'); } catch { /* ignore */ }
});
await page.goto(`http://127.0.0.1:${APP_PORT}/`, { waitUntil: 'networkidle0' });
await page.waitForSelector('#welcome .welcome-session');
await page.evaluate(() => document.querySelector('#welcome .welcome-session').click());
await page.waitForSelector('.pane .xterm-screen', { timeout: 20000 });
await sleep(2500);

// 窗格可能还没连上（拦截器让加载变慢），多试几次
for (let i = 0; i < 8; i += 1) {
  await page.evaluate(() => {
    document.activeElement && document.activeElement.blur();
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyK', key: 'k', ctrlKey: true, bubbles: true }));
  });
  await sleep(1500);
  const snap = await page.evaluate(() => ({ rows: document.querySelectorAll('.hermes-row').length }));
  const ok = snap.rows > 0;
  if (ok) break;
}
await page.waitForSelector('.hermes-row', { timeout: 20000 });
await sleep(800);

console.log('[1] 分组置顶');
const groups = await page.$$eval('.hermes-group', (els) =>
  els.map((e) => ({
    id: e.className.replace('hermes-group ', '').trim(),
    title: e.querySelector('.hermes-group-title').textContent.trim(),
    count: e.querySelector('.hermes-group-count').textContent.trim(),
    rows: [...e.querySelectorAll('.hermes-row .hermes-name')].map((n) => n.textContent.trim()),
  }))
);
console.log('   分组:', JSON.stringify(groups.map((g) => `${g.title}(${g.count}):${g.rows.join(',')}`)));
check('第一组是「需要你」', groups[0] && groups[0].title === '需要你');
check('需要你里是 blocked 的 agent2', groups[0] && groups[0].rows.includes('hermes-agent2'));
check('第二组是「进行中」', groups[1] && groups[1].title === '进行中');
check('有「未启动」分组且含 hermes-hermes', groups.some((g) => g.title === '未启动' && g.rows.includes('hermes-hermes')));

console.log('[2] 问题摘要 + 一键审批');
const question = await page.$eval('.hermes-question', (e) => e.textContent.trim()).catch(() => '');
check('显示要执行什么', question.includes('mkdir -p /tmp/demo'), question);
const choices = await page.$$eval('.hermes-choices .btn', (els) => els.map((e) => e.textContent.trim()));
check('确认框选项变成按钮', choices.length === 2, JSON.stringify(choices));

console.log('[3] 点「确认执行」');
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.hermes-choices .btn')].find((b) => b.textContent.includes('确认执行'));
  if (btn) btn.click();
});
await sleep(1200);
const answerCall = calls.find((c) => c.url === 'answer');
check('调用了 /api/agents/answer', Boolean(answerCall), JSON.stringify(answerCall && answerCall.body));
check('提交的是选项 1', answerCall && answerCall.body.index === 1);

console.log('[4] 发消息');
await page.evaluate(() => {
  const row = [...document.querySelectorAll('.hermes-row')].find((r) => r.textContent.includes('hermes-agent3'));
  const btn = [...row.querySelectorAll('.hermes-actions .btn')].find((b) => b.textContent.trim() === '发消息');
  if (btn) btn.click();
});
await sleep(600);
await page.type('.hermes-compose textarea', '先别改函数签名');
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.hermes-compose .btn')].find((b) => b.textContent.trim() === '发送');
  if (btn) btn.click();
});
await sleep(1200);
const sendCall = calls.find((c) => c.url === 'send');
check('调用了 /api/agents/send', Boolean(sendCall), JSON.stringify(sendCall && sendCall.body));
check('消息内容正确', sendCall && sendCall.body.text === '先别改函数签名');

console.log('[5] 启动配置');
await page.evaluate(() => {
  const row = [...document.querySelectorAll('.hermes-row')].find((r) => r.textContent.includes('hermes-hermes'));
  const btn = [...row.querySelectorAll('.hermes-actions .btn')].find((b) => b.textContent.trim() === '启动');
  if (btn) btn.click();
});
await sleep(600);
const fields = await page.$$eval('.hermes-field span', (els) => els.map((e) => e.textContent.trim()));
check('有工作目录和权限两项', fields.includes('工作目录') && fields.includes('权限'), JSON.stringify(fields));
await page.type('.hermes-field input[type="text"]', '~/proj/demo');
await page.select('.hermes-field select', 'yolo');
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.hermes-compose .btn')].find((b) => b.textContent.trim() === '启动');
  if (btn) btn.click();
});
await sleep(1200);
const launchCall = calls.find((c) => c.url === 'launch');
check('调用了 /api/agents/launch', Boolean(launchCall), JSON.stringify(launchCall && launchCall.body));
check('带上工作目录', launchCall && launchCall.body.cwd === '~/proj/demo');
check('带上权限模式', launchCall && launchCall.body.permissionMode === 'yolo');


console.log('[6] 弹窗最大化 / 最小化');
const winBtns = await page.$$eval('.dialog .dlg-win', (els) => els.map((e) => e.getAttribute('aria-label')));
check('标题栏有最小化和最大化按钮', winBtns.includes('最小化') && winBtns.includes('最大化'), JSON.stringify(winBtns));
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.dialog .dlg-win')].find((b) => b.getAttribute('aria-label') === '最大化');
  if (btn) btn.click();
});
await sleep(400);
const maxState = await page.evaluate(() => {
  const d = document.querySelector('.dialog');
  return { cls: d.className, h: Math.round(d.getBoundingClientRect().height), vh: window.innerHeight };
});
check('最大化铺满窗口', maxState.cls.includes('dialog--max') && maxState.h > maxState.vh * 0.9, JSON.stringify(maxState));
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.dialog .dlg-win')].find((b) => b.getAttribute('aria-label') === '还原');
  if (btn) btn.click();
});
await sleep(400);
const restored = await page.evaluate(() => document.querySelector('.dialog').className);
check('点还原回到普通大小', !restored.includes('dialog--max'), restored);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.dialog .dlg-win')].find((b) => b.getAttribute('aria-label') === '最小化');
  if (btn) btn.click();
});
await sleep(400);
const minState = await page.evaluate(() => ({
  body: document.querySelectorAll('.dialog .dialog-body').length,
  cls: document.querySelector('.dialog').className,
}));
check('最小化只留标题栏', minState.cls.includes('dialog--min') && minState.body === 0, JSON.stringify(minState));

check('全程无页面错误', errors.length === 0, errors.slice(0, 1).join(''));

console.log(`\n${passed}/${passed + fails.length} 通过`);
await browser.close();
app.close();
demo.close();
process.exit(fails.length ? 1 : 0);
