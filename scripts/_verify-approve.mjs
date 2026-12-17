/**
 * 真机验收：派任务 → 等确认框 → 面板出现「需要你」+ 选项按钮 → 点确认 → 验证远端真的执行。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import puppeteer from 'puppeteer-core';
import { Client } from 'ssh2';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dataFile = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'MySSH', 'data', 'sessions.json');
const session = JSON.parse(fs.readFileSync(dataFile, 'utf8')).sessions.find((s) => s.host === '192.168.18.128');
const tmux = 'hermes-agent2';

const ssh = new Client();
const run = (cmd) =>
  new Promise((resolve) => {
    ssh.exec(cmd, (err, stream) => {
      if (err) return resolve('');
      let out = '';
      stream.on('data', (d) => { out += d.toString('utf8'); });
      stream.on('close', () => resolve(out));
    });
  });
await new Promise((res, rej) => {
  ssh.on('ready', res).on('error', rej);
  ssh.connect({ host: session.host, port: 22, username: session.username, password: session.auth.password, readyTimeout: 20000 });
});
await run('rm -rf /tmp/myssh-demo');

await run(`tmux send-keys -t ${tmux} C-u`);
await sleep(400);
const task = '请执行 mkdir -p /tmp/myssh-demo，执行前先问我确认。';
await run(`tmux send-keys -t ${tmux} -l ${JSON.stringify(task)}`);
await sleep(600);
await run(`tmux send-keys -t ${tmux} Enter`);
console.log('已派任务');

const b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9377', defaultViewport: null });
const pages = await b.pages();
const p = pages.find((x) => x.url().startsWith('app://')) || pages[0];

const readPanel = () =>
  p.evaluate(() => {
    const dialogs = document.querySelectorAll('.dialog');
    const root = dialogs[dialogs.length - 1] || document.body;
    return {
      dialogs: dialogs.length,
      groups: [...root.querySelectorAll('.hermes-group')].map((g) => ({
        title: g.querySelector('.hermes-group-title').textContent.trim(),
        count: g.querySelector('.hermes-group-count').textContent.trim(),
      })),
      question: (root.querySelector('.hermes-question') || {}).textContent || '',
      choices: [...root.querySelectorAll('.hermes-choices .btn')].map((e) => e.textContent.trim()),
      summary: (root.querySelector('.hermes-summary') || {}).textContent || '',
      title: document.title,
    };
  });

let found = null;
for (let i = 0; i < 30; i += 1) {
  await sleep(4000);
  const s = await readPanel();
  if (i % 3 === 0 || s.choices.length) {
    console.log(`  ${(i + 1) * 4}s`, JSON.stringify(s.groups), 'title=' + s.title);
  }
  if (s.choices.length) { found = s; break; }
}

if (!found) {
  console.log('❌ 没等到选项按钮');
  ssh.end();
  b.disconnect();
  process.exit(1);
}

console.log('\n=== 面板内容 ===');
console.log('分组:', JSON.stringify(found.groups));
console.log('问题原文:', found.question);
console.log('选项按钮:', JSON.stringify(found.choices));
console.log('底部:', found.summary);
console.log('标题栏:', found.title);

const shotDir = 'D:\\deepseek-harness\\default-workspace\\myssh\\screenshots';
await p.screenshot({ path: path.join(shotDir, '210-panel-blocked.png') });

await p.evaluate(() => {
  const btn = [...document.querySelectorAll('.dialog .dlg-win')].find((x) => x.getAttribute('aria-label') === '最大化');
  if (btn) btn.click();
});
await sleep(600);
await p.screenshot({ path: path.join(shotDir, '211-panel-max.png') });
await p.evaluate(() => {
  const btn = [...document.querySelectorAll('.dialog .dlg-win')].find((x) => x.getAttribute('aria-label') === '还原');
  if (btn) btn.click();
});
await sleep(400);

const clicked = await p.evaluate(() => {
  const btn = [...document.querySelectorAll('.hermes-choices .btn')].find((x) => /确认/.test(x.textContent));
  if (!btn) return '';
  const label = btn.textContent.trim();
  btn.click();
  return label;
});
console.log('\n点击:', clicked);

let ok = false;
for (let i = 0; i < 12; i += 1) {
  await sleep(3000);
  if ((await run('ls -d /tmp/myssh-demo 2>/dev/null')).trim()) { ok = true; break; }
}
console.log(ok ? '✅ 远端已创建 /tmp/myssh-demo，一键审批生效' : '❌ 远端没有创建，审批没生效');

ssh.end();
b.disconnect();
process.exit(ok ? 0 : 1);
