import { readFile } from 'node:fs/promises'

const POOL_TITLES = [
  { key: 'general', title: '通用积分池' },
  { key: 'lite', title: 'Flash-Lite专属积分池' },
]

const NUMBER = /^-?[\d,]+(?:\.\d+)?$/
const PERCENT = /^-?[\d.]+%$/

function decodeText(raw) {
  const match = raw.match(/Document [^\n]*? = "((?:[^"\\]|\\.)*)"/)
  if (match) {
    try {
      return JSON.parse('"' + match[1] + '"')
    } catch {
      // fall through to the loose decoder
    }
  }
  if (raw.includes('\\n')) {
    return raw.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\t/g, '\t')
  }
  return raw
}

function toLines(text) {
  return text
    .split(/\r?\n/)
    .map(line => line.replace(/\uFFFC/g, '').trim())
}

function normalizeLines(lines) {
  const out = []
  for (const line of lines) {
    let rest = line
    const percent = rest.match(/^(.*?)([\d.]+%)\s*$/)
    if (percent) rest = percent[1].trim()
    const ratio = rest.match(/^([\d,]+(?:\.\d+)?)\s*\/\s*([\d,]+(?:\.\d+)?)$/)
    if (ratio) out.push(ratio[1], '/', ratio[2])
    else if (rest) out.push(rest)
    if (percent) out.push(percent[2])
  }
  return out
}

function toNumber(token) {
  const value = Number(token.replace(/,/g, ''))
  return Number.isFinite(value) ? value : null
}

function parsePool(block, title) {
  const find = (re, from = 0) => {
    for (let i = from; i < block.length; i += 1) if (re.test(block[i])) return i
    return -1
  }
  const numberAfter = (index, skip = 0) => {
    if (index < 0) return null
    let seen = 0
    for (let i = index + 1; i < block.length && i < index + 40; i += 1) {
      if (!NUMBER.test(block[i])) continue
      if (seen === skip) return toNumber(block[i])
      seen += 1
    }
    return null
  }
  const textAfter = (index) => {
    if (index < 0) return null
    for (let i = index + 1; i < block.length && i < index + 12; i += 1) {
      if (block[i]) return block[i]
    }
    return null
  }
  const percentAfter = (index) => {
    if (index < 0) return null
    for (let i = index + 1; i < block.length && i < index + 40; i += 1) {
      if (PERCENT.test(block[i])) return Number(block[i].replace('%', ''))
    }
    return null
  }
  const resetLine = block.find(line => /5h\s*窗口重置\s*[:：]/.test(line))

  const indexBalance = find(/本周余额/)
  const indexFiveHour = find(/5h\s*窗口可用/)
  const indexQuota = find(/周额度/)
  const indexReset = find(/下次重置/)
  const indexFixed = find(/总量余额/)
  const indexExpire = find(/最近一次到期/)

  const weekQuota = numberAfter(indexQuota)
  const weekBalance = numberAfter(indexBalance)
  const fiveHourTotal = numberAfter(indexFiveHour, 1)
  const fiveHourAvailable = numberAfter(indexFiveHour, 0)
  const fiveHourAvailablePct = percentAfter(indexFiveHour)

  const weekUsed =
    weekQuota !== null && weekBalance !== null ? round(weekQuota - weekBalance, 6) : null
  const fiveHourUsed =
    fiveHourTotal !== null && fiveHourAvailable !== null
      ? round(fiveHourTotal - fiveHourAvailable, 6)
      : null

  return {
    title,
    weekQuota,
    weekBalance,
    weekUsed,
    weekUsedPct: weekQuota && weekUsed !== null ? round(weekUsed / weekQuota * 100, 2) : null,
    fiveHour: {
      total: fiveHourTotal,
      available: fiveHourAvailable,
      availablePct: fiveHourAvailablePct,
      used: fiveHourUsed,
      usedPct:
        fiveHourTotal && fiveHourUsed !== null ? round(fiveHourUsed / fiveHourTotal * 100, 2) : null,
      resetAt: resetLine ? resetLine.replace(/^.*?[:：]\s*/, '') : null,
    },
    nextWeeklyReset: textAfter(indexReset),
    fixedCredits: {
      balance: numberAfter(indexFixed),
      lastExpiry: textAfter(indexExpire),
    },
  }
}

function round(value, digits = 2) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function parseCredits(raw) {
  const lines = normalizeLines(toLines(decodeText(raw)))
  const starts = POOL_TITLES.map(pool => ({
    ...pool,
    index: lines.findIndex(line => line === pool.title || line.startsWith(pool.title)),
  }))
  const missing = starts.filter(start => start.index < 0).map(start => start.title)
  if (missing.length) {
    throw new Error(
      `没有找到积分池区块：${missing.join('、')}。请提供控制台「账户总览」页面文本（或整棵辅助功能树）。`,
    )
  }

  const pools = {}
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i].index
    const end = i + 1 < starts.length ? starts[i + 1].index : lines.length
    pools[starts[i].key] = parsePool(lines.slice(start, end), starts[i].title)
  }

  const models = [...new Set(lines.filter(line => /^●\s*\S/.test(line)).map(line => line.replace(/^●\s*/, '').trim()))]

  return { pools, models }
}

function formatNumber(value) {
  if (value === null || value === undefined) return '—'
  return value.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

function poolRows(account, pool) {
  return [
    `| ${account} | ${pool.title} | ${formatNumber(pool.weekQuota)} | ${formatNumber(pool.weekBalance)} | ${formatNumber(pool.weekUsed)} (${pool.weekUsedPct ?? '—'}%) | ${formatNumber(pool.fiveHour.available)} (${pool.fiveHour.availablePct ?? '—'}%) | ${formatNumber(pool.fiveHour.used)} | ${pool.fiveHour.resetAt ?? '—'} | ${pool.nextWeeklyReset ?? '—'} |`,
  ]
}

export function renderMarkdown(account, parsed) {
  const rows = [
    '| 账号 | 积分池 | 周额度 | 本周余额 | 本周已用 | 5h 剩余 | 5h 已用 | 5h 重置 | 周重置 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const pool of Object.values(parsed.pools)) rows.push(...poolRows(account, pool))
  const tail = []
  const fixed = Object.values(parsed.pools).map(pool => pool.fixedCredits?.balance ?? 0).reduce((a, b) => a + b, 0)
  tail.push(`活动固定积分合计：${formatNumber(fixed)}`)
  if (parsed.models.length) tail.push(`近 24h 趋势出现的模型：${parsed.models.join('、')}`)
  tail.push('口径：「本周余额」与「5h 剩余」都是剩余额度，已用 = 额度 − 剩余。')
  return [...rows, '', ...tail].join('\n')
}

const SKILL_BODY = `# SenseNova 积分统计

用 Edge 里已登录的 platform.sensenova.cn 控制台，统计一个或多个账号的积分使用情况（通用积分池 + Flash-Lite 专属积分池）。

## 何时使用

用户要求查看、统计、对比 SenseNova 账号的积分 / 额度 / 消耗，尤其是「两个账号」「通用池和专属池」时。

## 前提

- **专用浏览器环境**：\`%LOCALAPPDATA%\\dsh-edge-auto\`，每个账号一个 Edge 配置文件（\`Default\` = 一个账号，\`Profile 1\` = 另一个账号）。它与用户的日常 Edge 完全隔离，互不抢目录锁。
- 每个配置文件里已登录对应的 SenseNova 账号。登录只能由用户完成——**不要代输密码、不要用用户贴在对话里的密码**。
- 脚本：\`scripts/fetch-credits.mjs\`（headless，不显示窗口）。一次性登录用 \`scripts/edge-auto-setup.cmd "<配置文件>"\`。

## 采集步骤

**首选：headless，不显示任何窗口**（用 pwsh 运行，不需要 cua）：

\`\`\`
node scripts/fetch-credits.mjs --profile Default     --out data/credits-<账号>.txt
node scripts/fetch-credits.mjs --profile "Profile 1" --out data/credits-<账号>.txt
\`\`\`

脚本自动用 \`%LOCALAPPDATA%\\dsh-edge-auto\` 作为 \`--user-data-dir\`，跑完杀掉整棵进程树。退出码：\`0\` 成功；\`2\` 未登录；\`3\` 浏览器或配置文件问题。

**注意**：同一配置文件不能被两个 Edge 进程同时使用。若 \`dsh-edge-auto\` 的某个配置文件正开着可见窗口，脚本会启动失败（20s 无 CDP 响应）——请用户关掉那个窗口，或用 \`taskkill\` 结束残留的 \`msedge.exe\` 后重试。残留进程会占住 Cookies 文件，导致会话读不到。

然后解析：

\`\`\`
sensenova_credits({ file: '<工作区绝对路径>/data/credits-<账号>.txt', account: '<用户名>' })
\`\`\`

路径要用**绝对路径**（相对路径会按 DSH 进程目录解析，不是工作区）。

**备用：可见窗口**（脚本不可用时）：用 \`cua\` 打开 \`MSEdge.dshedgeauto.<配置文件>\` 那个应用条目，进控制台，展开右上角 Button「账户」确认用户名，落盘整棵树，再交给 \`sensenova_credits\`。**绝不操作 id 为 \`MSEdge\` 的日常窗口**。控制台公告弹窗的 Button「我知道了」元素 id 每次都变，要重新读树再点。

## 切换账号

**不需要切换**——每个账号有独立配置文件，直接换 \`--profile\` 参数即可。

只有在用户明确要求、且必须动可见窗口时才手动切号：Button「账户」→ MenuItem「退出登录」→ Button「登录」→ TabItem「账号密码登录」→ 用户名下拉里选目标账号（Edge 自动填充密码）→ 回车提交。读完切回原账号。自动填充没出现就停下来请用户登录。

## 口径

- 「本周余额」是本周期剩余额度；已用 = 周额度 − 余额。
- 「5h 窗口可用 X / 120,000」里的 X 是当前 5h 窗口剩余额度，旁边百分比是剩余比例；已用 = 120,000 − X。
- 两个池：通用积分池（所有 Free 模型）、Flash-Lite 专属积分池（仅 Flash-Lite 系列）。

## 输出

按账号给两个池的周额度 / 本周余额 / 本周已用（占比）/ 5h 剩余与已用 / 重置时间，再给两账号合计，并注明采集时间。

## 限制

- 本机窗口截图接口会报 WINDOW_CHANGED，不要依赖截图。
- 趋势图是 canvas，读不到逐模型数值，只能读图例模型名和坐标轴。
- 没有使用明细页：/console/usage 返回 404。
`

export const inject = ['tools', 'skills']

export function apply(ctx) {
  ctx.effect(() =>
    ctx.tools.register({
      name: 'sensenova_credits',
      description:
        'Parse SenseNova console page text into credit usage per pool (general and Flash-Lite): weekly quota, balance, used amount, the 5h window remaining/used, reset times, and the models seen in the trend. Accepts a file path or inline text and returns JSON plus a Markdown table.',
      parameters: {
        type: 'object',
        properties: {
          file: {
            type: 'string',
            description:
              'Absolute path to a text file holding the console page text or an accessibility-tree dump. Relative paths resolve against the DSH process directory, not the workspace.',
          },
          text: {
            type: 'string',
            description: 'Inline page text, used when file is absent.',
          },
          account: {
            type: 'string',
            description: 'Account label to show in the result, such as the console username.',
          },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render(_args, value) {
          const markdown = value && typeof value.markdown === 'string' ? value.markdown : ''
          return [{ type: 'text', text: markdown || JSON.stringify(value) }]
        },
      },
      async execute(args) {
        const input = args ?? {}
        let raw = null
        if (typeof input.text === 'string' && input.text.trim()) {
          raw = input.text
        } else if (typeof input.file === 'string' && input.file.trim()) {
          const path = input.file.trim()
          try {
            raw = await readFile(path, 'utf8')
          } catch (error) {
            throw new Error(`读不到 ${path}：${error instanceof Error ? error.message : String(error)}。相对路径会按 DSH 进程目录解析，请改传绝对路径。`)
          }
        }
        if (!raw) throw new Error('需要 file 或 text 其中之一。')
        const account = typeof input.account === 'string' && input.account.trim() ? input.account.trim() : '当前账号'
        const parsed = parseCredits(raw)
        const capturedAt = new Date().toISOString()
        return {
          account,
          capturedAt,
          pools: parsed.pools,
          models: parsed.models,
          markdown: renderMarkdown(account, parsed),
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.skills.register({
      name: 'sensenova-credits',
      description:
        'Stat SenseNova console credit usage for one or more accounts: the collection steps in Edge, the account-switch procedure, the remaining-vs-used convention, and the parser tool.',
      whenToUse:
        'When the user asks to check, tally, or compare SenseNova credit or quota usage, especially for the general pool and the Flash-Lite pool, or for several accounts.',
      content: SKILL_BODY,
      source: 'custom',
      invocation: { modelInvocable: true, userInvocable: true },
    }),
  )
}
