// Fetch SenseNova console credit data with a hidden (headless) Edge instance.
// Reuses one Edge profile so the SenseNova session cookie is already present:
// no window is shown, nothing takes focus.
//
// Usage:
//   node scripts/fetch-credits.mjs --profile "Profile 1" --out data/credits.txt
//   node scripts/fetch-credits.mjs --profile "Profile 1" --url https://platform.sensenova.cn/console
//
// Exit codes: 0 = page text written; 2 = not logged in; 3 = browser/profile problem.

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (!key.startsWith('--')) continue
    out[key.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const profile = typeof args.profile === 'string' ? args.profile : 'Profile 1'
const url = typeof args.url === 'string' ? args.url : 'https://platform.sensenova.cn/console'
const out = typeof args.out === 'string' ? resolve(args.out) : null
const port = Number(args.port ?? 9333)
// Never default to the daily Edge profile directory: the user's normal browser
// holds that directory's single-instance lock, and sharing it would also mix the
// automation session with their own browsing.
const userDataDir = args['user-data-dir'] ?? `${process.env.LOCALAPPDATA}\\dsh-edge-auto`

const edge = EDGE_CANDIDATES.find(existsSync)
if (!edge) {
  console.error('找不到 msedge.exe')
  process.exit(3)
}
if (!existsSync(userDataDir)) {
  console.error(`找不到 Edge 用户数据目录：${userDataDir}`)
  process.exit(3)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function killTree(pid) {
  if (!pid) return
  try {
    // /T also kills the renderer, gpu and utility children. This must be
    // synchronous: an async spawn here is dropped when the process exits, and
    // the surviving children keep the profile directory locked for the next run.
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 10000,
    })
  } catch {
    // best effort
  }
}

async function waitForEndpoint(deadlineMs) {
  const until = Date.now() + deadlineMs
  while (Date.now() < until) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (res.ok) return await res.json()
    } catch {
      // not up yet
    }
    await sleep(300)
  }
  return null
}

class Cdp {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      }
    })
  }

  static async open(wsUrl) {
    const ws = new WebSocket(wsUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', () => rej(new Error('CDP 连接失败')), { once: true })
    })
    return new Cdp(ws)
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    this.ws.send(JSON.stringify(payload))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
}

const child = spawn(edge, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${userDataDir}`,
  `--profile-directory=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-sync',
  '--hide-crash-restore-bubble',
  'about:blank',
], { detached: true, stdio: 'ignore' })

const cleanup = () => {
  try { killTree(child.pid) } catch {}
}
process.on('exit', cleanup)
process.on('SIGINT', () => { cleanup(); process.exit(130) })

const version = await waitForEndpoint(20000)
if (!version) {
  console.error('headless Edge 没有在 20s 内启动（可能是配置文件被占用）')
  cleanup()
  process.exit(3)
}

let browser
let page
try {
  browser = await Cdp.open(version.webSocketDebuggerUrl)
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
  page = (method, params) => browser.send(method, params, sessionId)

  await page('Page.enable', {})
  await page('Page.navigate', { url })
  await sleep(Number(args.wait ?? 9000))

  const evaluate = async (expression) =>
    (await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value

  const finalUrl = await evaluate('location.href')
  let text = await evaluate('document.body ? document.body.innerText : ""')

  if (typeof text !== 'string') text = ''

  const loggedIn = text.includes('通用积分池') || text.includes('Flash-Lite专属积分池')
  const onLogin = finalUrl.includes('/login') || text.includes('账号密码登录')

  if (!loggedIn && !onLogin) {
    console.error(`页面既没有额度数据也不像登录页：${finalUrl}（${text.length} 字符）`)
    process.exit(3)
  }

  if (out) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, text, 'utf8')
    console.error(`已写入 ${out}（${text.length} 字符）`)
  }

  console.log(JSON.stringify({
    ok: loggedIn,
    profile,
    finalUrl,
    loggedIn,
    onLogin,
    bytes: text.length,
    head: text.split('\n').slice(0, 6),
  }))

  if (!loggedIn) process.exit(2)
} finally {
  try { await browser?.send('Browser.close') } catch {}
  try { browser?.ws.close() } catch {}
  cleanup()
}
