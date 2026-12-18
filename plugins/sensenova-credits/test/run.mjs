import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { parseCredits, renderMarkdown } from '../index.js'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = join(here, 'fixtures')

for (const name of ['zzy3138', 'ziyoo0830']) {
  const pageText = await readFile(join(fixtures, `${name}.txt`), 'utf8')
  const plain = parseCredits(pageText)

  const treeLine = `- [42/1] Document focused valueWritable=false "SenseNova · LLM API 服务平台" = ${JSON.stringify(pageText)} automationId="RootWebArea"`
  const fromTree = parseCredits(treeLine)

  assert.deepEqual(fromTree, plain, `${name}: tree dump and plain text must agree`)

  const splitRatio = pageText.replace(/([\d,.]+) \/ 120,000/g, '$1\n / \n120,000')
  assert.deepEqual(parseCredits(splitRatio), plain, `${name}: a ratio split across lines must parse the same`)

  for (const pool of Object.values(plain.pools)) {
    assert.ok(pool.weekQuota > 0, `${name}: ${pool.title} quota`)
    assert.ok(pool.weekBalance > 0, `${name}: ${pool.title} balance`)
    assert.equal(
      Math.round((pool.weekUsed + pool.weekBalance) * 1000) / 1000,
      pool.weekQuota,
      `${name}: ${pool.title} used + balance must equal quota`,
    )
    assert.ok(pool.fiveHour.available <= pool.fiveHour.total, `${name}: ${pool.title} 5h available`)
  }

  const markdown = renderMarkdown(name, plain)
  assert.match(markdown, /\| 账号 \| 积分池 \|/, `${name}: markdown header`)
  assert.match(markdown, /Flash-Lite专属积分池/, `${name}: markdown pool row`)
  console.log(`${name}: ok (${plain.models.length} models)`)
}

const realTree = await readFile(join(fixtures, 'zzy3138-tree.txt'), 'utf8')
const real = parseCredits(realTree)
assert.equal(real.pools.general.weekBalance, 1083557.59304, 'real tree: general balance')
assert.equal(real.pools.general.fiveHour.available, 69769.978992, 'real tree: general 5h available')
assert.equal(real.pools.general.fiveHour.total, 120000, 'real tree: general 5h total')
assert.equal(real.pools.general.fiveHour.used, 50230.021008, 'real tree: general 5h used')
assert.equal(real.pools.lite.fiveHour.available, 118454.2532, 'real tree: lite 5h available')
console.log('real tree dump: ok')

console.log('all fixtures parsed')
