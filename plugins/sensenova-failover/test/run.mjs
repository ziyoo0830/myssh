// Unit tests for @local/sensenova-failover: failover walk order, failure
// classification, and the no-recursion guarantee of nested retries.
// Run: node plugins/sensenova-failover/test/run.mjs
import { AsyncLocalStorage } from 'node:async_hooks'
import assert from 'node:assert/strict'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// --- A tiny harness that reproduces the listener contract ----------------
// The real runtime exposes `llm/stream` as a waterfall; here `stream()` walks
// the listener chain the same way, so nested `ctx.llm.stream()` re-enters the
// listener exactly as it does in the Host.

function makeHost({ providers, modelOrder, script }) {
  // script: (provider, model) => array of chunks | 'throw'
  const listeners = []
  let calls = []

  const llm = {
    stream(options) {
      calls.push(`${options.provider}/${options.model}`)
      const run = (index) => {
        if (index >= listeners.length) {
          return (async function* () {
            const result = script(options.provider, options.model)
            if (result === 'throw') throw new Error('transport exploded')
            for (const chunk of result) yield chunk
          })()
        }
        return listeners[index](options, () => run(index + 1))
      }
      return run(0)
    },
  }

  const ctx = {
    llm,
    logger: { warn() {} },
    get: () => undefined,
    effect: (fn) => fn(),
    on: (event, listener) => {
      assert.equal(event, 'llm/stream')
      listeners.push(listener)
      return () => {}
    },
    tools: { register: () => () => {} },
  }

  return { ctx, llm, listeners, calls: () => calls }
}

const errorChunk = (code, status) => ({
  type: 'finish',
  reason: { kind: 'error', failure: { code, message: `${code} failure`, ...(status ? { status } : {}) } },
})
const okChunks = (text) => [
  { type: 'text-delta', index: 0, text },
  { type: 'finish', reason: { kind: 'stop' } },
]

async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

// Load the plugin module without its side effects (apply is only called below).
const mod = await import('../index.js')

// --- Tests ---------------------------------------------------------------

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('failover moves to the next key on a quota failure', async () => {
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1', 'm2'],
    script: (provider) => (provider === 'keyA' ? [errorChunk('QUOTA', 429)] : okChunks('hi')),
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1', 'm2'] })
  const chunks = await collect(llm.stream({ provider: 'keyA', model: 'm1', messages: [] }))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(chunks[0].text, 'hi')
})

test('a pool where every route fails ends with one terminal failure', async () => {
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1', 'm2'],
    script: () => [errorChunk('QUOTA', 429)],
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1', 'm2'] })
  const chunks = await collect(llm.stream({ provider: 'keyA', model: 'm1', messages: [] }))
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].reason.kind, 'error')
  assert.equal(chunks[0].reason.failure.code, 'QUOTA')
})

test('a malformed request is not retried', async () => {
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1'],
    script: () => [errorChunk('INVALID_REQUEST', 400)],
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1'] })
  const chunks = await collect(llm.stream({ provider: 'keyA', model: 'm1', messages: [] }))
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].reason.failure.code, 'INVALID_REQUEST')
})

test('an image-bearing request skips text-only models', async () => {
  const seen = []
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1', 'kimi-k3'],
    script: (provider, model) => {
      seen.push(`${provider}/${model}`)
      return [errorChunk('QUOTA', 429)]
    },
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1', 'kimi-k3'] })
  const messages = [{ role: 'user', content: [{ type: 'image', attachment: {}, offloaded: false }] }]
  await collect(llm.stream({ provider: 'keyA', model: 'm1', messages }))
  assert.ok(!seen.includes('keyB/kimi-k3'), 'text-only model must be skipped for an image request')
})

test('a retry does not restart the walk (no infinite cascade)', async () => {
  let attempts = 0
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1', 'm2'],
    script: () => {
      attempts += 1
      return [errorChunk('QUOTA', 429)]
    },
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1', 'm2'] })
  await collect(llm.stream({ provider: 'keyA', model: 'm1', messages: [] }))
  // 1 requested + 3 fallback routes (m1@keyB, m2@keyA, m2@keyB)
  assert.equal(attempts, 4, `expected 4 attempts, saw ${attempts}`)
})

test('content already emitted is not replayed on another route', async () => {
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1'],
    script: () => [{ type: 'text-delta', index: 0, text: 'partial' }, errorChunk('SERVER', 500)],
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1'] })
  const chunks = await collect(llm.stream({ provider: 'keyA', model: 'm1', messages: [] }))
  const text = chunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')
  assert.equal(text, 'partial', 'partial text must appear exactly once')
  assert.equal(chunks.at(-1).reason.kind, 'error')
})

test('a transport throw propagates instead of being retried', async () => {
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1'],
    script: () => 'throw',
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1'] })
  await assert.rejects(() => collect(llm.stream({ provider: 'keyA', model: 'm1', messages: [] })), /transport exploded/)
})

test('routes outside the configured pool pass through untouched', async () => {
  const { ctx, llm } = makeHost({
    providers: [{ provider: 'keyA' }, { provider: 'keyB' }],
    modelOrder: ['m1'],
    script: () => [errorChunk('QUOTA', 429)],
  })
  mod.apply(ctx, { providers: [{ provider: 'keyA' }, { provider: 'keyB' }], modelOrder: ['m1'] })
  const chunks = await collect(llm.stream({ provider: 'deepseek-official', model: 'x', messages: [] }))
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].reason.failure.code, 'QUOTA')
})

// --- Image tool ----------------------------------------------------------

// A one-pixel PNG, base64.
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

function makeToolHost(fetchImpl) {
  let registered
  const ctx = {
    llm: { stream: () => { throw new Error('unused') } },
    logger: { warn() {} },
    get: (key) => (key === 'credentials' ? {
      resolve: async (ref) => (process.env[ref] ? { value: process.env[ref] } : undefined),
    } : undefined),
    effect: (fn) => fn(),
    on: () => () => {},
    tools: { register: (tool) => { registered = tool; return () => {} } },
  }
  const original = globalThis.fetch
  globalThis.fetch = fetchImpl
  return {
    ctx,
    tool: () => registered,
    restore: () => { globalThis.fetch = original },
  }
}

test('image tool retries the next key after a failure and writes the PNG', async () => {
  process.env.TEST_KEY_A = 'sk-aaaaaaaaaaaaaaaaaaaa'
  process.env.TEST_KEY_B = 'sk-bbbbbbbbbbbbbbbbbbbb'
  const seen = []
  const host = makeToolHost(async (url, init) => {
    const auth = init.headers.Authorization
    seen.push(auth)
    if (auth.includes('aaaaaaaa')) {
      return new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 })
    }
    return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG }] }), { status: 200 })
  })
  const out = join(tmpdir(), `sensenova-failover-test-${Date.now()}.png`)
  try {
    mod.apply(host.ctx, {
      providers: [{ provider: 'a', keyEnv: 'TEST_KEY_A' }, { provider: 'b', keyEnv: 'TEST_KEY_B' }],
    })
    const result = await host.tool().execute({ prompt: 'a dot', outputPath: out })
    assert.equal(result.path, out)
    assert.equal(result.attempts.length, 2)
    assert.equal(result.attempts[0].provider, 'a')
    assert.equal(result.attempts[1].status, 'ok')
    assert.equal(seen.length, 2, 'both keys must be tried')
    const stat = await readFile(out)
    assert.ok(stat.length > 0, 'image file must be written')
    assert.equal(stat.subarray(1, 4).toString(), 'PNG')
  } finally {
    host.restore()
    await rm(out, { force: true })
    delete process.env.TEST_KEY_A
    delete process.env.TEST_KEY_B
  }
})

test('image tool reports every key when all of them fail', async () => {
  process.env.TEST_KEY_A = 'sk-aaaaaaaaaaaaaaaaaaaa'
  process.env.TEST_KEY_B = 'sk-bbbbbbbbbbbbbbbbbbbb'
  const host = makeToolHost(async () => new Response('nope', { status: 503 }))
  try {
    mod.apply(host.ctx, {
      providers: [{ provider: 'a', keyEnv: 'TEST_KEY_A' }, { provider: 'b', keyEnv: 'TEST_KEY_B' }],
    })
    await assert.rejects(
      () => host.tool().execute({ prompt: 'a dot' }),
      /failed on every key[\s\S]*a: HTTP 503[\s\S]*b: HTTP 503/,
    )
  } finally {
    host.restore()
    delete process.env.TEST_KEY_A
    delete process.env.TEST_KEY_B
  }
})

test('image tool skips a provider whose credential is missing', async () => {
  process.env.TEST_KEY_B = 'sk-bbbbbbbbbbbbbbbbbbbb'
  const host = makeToolHost(async () => new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG }] }), { status: 200 }))
  const out = join(tmpdir(), `sensenova-failover-test-${Date.now()}-2.png`)
  try {
    mod.apply(host.ctx, {
      providers: [{ provider: 'a', keyEnv: 'TEST_KEY_MISSING' }, { provider: 'b', keyEnv: 'TEST_KEY_B' }],
    })
    const result = await host.tool().execute({ prompt: 'a dot', outputPath: out })
    assert.equal(result.attempts[0].status, 'no credential for TEST_KEY_MISSING')
    assert.equal(result.attempts[1].status, 'ok')
  } finally {
    host.restore()
    await rm(out, { force: true })
    delete process.env.TEST_KEY_B
  }
})

// --- runner -------------------------------------------------------------
let failed = 0
for (const { name, fn } of tests) {
  try {
    await fn()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${name}`)
    console.error(`     ${error instanceof Error ? error.message : String(error)}`)
  }
}
console.log(failed === 0 ? `\n${tests.length} passed` : `\n${failed} of ${tests.length} failed`)
process.exitCode = failed === 0 ? 0 : 1
