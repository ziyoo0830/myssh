/**
 * 真机端到端：面板完成「发现 → 看问题原文 → 一键审批」。
 * 比之前稳：先等 agent 真的停在提示符，再派任务，并确认输入行被提交。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import puppeteer from 'puppeteer-core';
import { Client } from 'ssh2';

const dataFile = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'MySSH',
  'data',
  'sessions.json'
);
const session = JSON.parse(fs.readFileSync(dataFile, 'utf8')).sessions.find((s) => s.host === '192.168.18.128');
const tmux = 'hermes-agent2';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const pane = () => run(`tmux capture-pane -p -J -t ${tmux} -S -20 2>/dev/null`);

await run('rm -f /tmp/myssh-panel-ok');
const has = await run(`tmux has-session -t ${tmux} 2>/dev/null && echo yes || echo no`);
if (!has.includes('yes')) {
  console.log('启动远端 agent…');
  await run(`tmux new -d -s ${tmux} "$HOME/.local/bin/agent2"`);
}

// 等它真的停在提示符
let ready = false;
for (let i = 0; i < 20; i += 1) {
  await sleep(3000);
  const text = await pane();
  if (/agent2 ❯/.test(text) && !/工作中|思考/.test(text)) { ready = true; break; }
}
console.log('agent 就绪:', ready);

const task = '请执行 touch /tmp/myssh-panel-ok，执行前先问我确认。';
await run(`tmux send-keys -t ${tmux} C-u`);
await sleep(500);
await run(`tmux send-keys -t ${tmux} -l ${JSON.stringify(task)}`);
await sleep(800);
await run(`tmux send-keys -t ${tmux} Enter`);
await sleep(2000);
// 如果还停在输入行没提交，再补一次回车
let text = await pane();
if (new RegExp(task.slice(0, 8)).test(text.split('❯').pop() || '')) {
  await run(`tmux send-keys -t ${tmux} Enter`);
  await sleep(2000);
  text = await pane();
}
console.log('已派任务');

const b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9377', defaultViewport: null });
const pages = await b.pages();
const p = pages.find((x) => x.url().startsWith('app://')) || pages[0];

const openPanel = async () => {
  for (let i = 0; i < 10; i += 1) {
    const already = await p.evaluate(() => document.querySelectorAll('.hermes-row').length > 0);
    if (already) return true;
    await p.evaluate(() => {
      document.activeElement && document.activeElement.blur();
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyK', key: 'k', ctrlKey: true, bubbles: true }));
    });
    await sleep(1500);
    if (await p.evaluate(() => document.querySelectorAll('.hermes-row').length > 0)) return true;
  }
  return false;
};

let question = '';
let choices = [];
for (let i = 0; i < 24; i += 1) {
  await sleep(4000);
  await openPanel();
  const snap = await p.evaluate(() => ({
    question: (document.querySelector('.hermes-question') || {}).textContent || '',
    choices: [...document.querySelectorAll('.hermes-choices .btn')].map((e) => e.textContent.trim()),
    groups: [...document.querySelectorAll('.hermes-group-title')].map((e) => e.textContent.trim()),
    title: document.title,
  }));
  if (i % 3 === 0 || snap.choices.length) console.log(`  ${(i + 1) * 4}s`, JSON.stringify(snap));
  if (snap.choices.length) { question = snap.question; choices = snap.choices; break; }
}

console.log('\n问题原文:', JSON.stringify(question));
console.log('选项按钮:', JSON.stringify(choices));
console.log('标题栏:', await p.title());

let created = '';
if (choices.length) {
  await p.evaluate(() => {
    const btn = [...document.querySelectorAll('.hermes-choices .btn')].find((b2) => /确认执行/.test(b2.textContent));
    if (btn) btn.click();
  });
  console.log('已点「确认执行」');
  await sleep(25000);
  created = await run('ls -l /tmp/myssh-panel-ok 2>&1');
  console.log('远端文件:', created.trim() || '(不存在)');
}

console.log(created.includes('myssh-panel-ok') ? '✅ 一键审批真的执行了' : '❌ 没执行');
ssh.end();
b.disconnect();
process.exit(0);
