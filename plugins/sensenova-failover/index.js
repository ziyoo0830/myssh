import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

/**
 * SenseNova multi-key / multi-model failover.
 *
 * Two capabilities share one key pool:
 *   1. An `llm/stream` listener — a model request whose selected route fails is
 *      retried on the next route in the failover order (the same model on the
 *      next key, then the next model, then the next key), until a route answers
 *      or the pool is exhausted.
 *   2. `sensenova_generate_image` — image generation through the same pool.
 *
 * A route is a (provider, model) pair; the key behind a provider is resolved
 * through the harness credential seam with the same `apiKeyEnv` reference that
 * `dsh-llm-pi-ai` uses, so no secret enters this file.
 */

const DEFAULT_PROVIDERS = [
  { provider: 'ziyoo0830', keyEnv: 'ZIYOO0830_API_KEY' },
  { provider: 'zzy3138', keyEnv: 'ZZY3138_API_KEY' },
]

/** Text-model failover order. `sensenova-u1.6-lite` is image-output only and never appears here. */
const DEFAULT_MODEL_ORDER = [
  'sensenova-6.8-flash-lite',
  'sensenova-6.8-flash',
  'sensenova-6.9-flash',
  'glm-5.3',
  'kimi-k3',
  'deepseek-flash',
]

/** Models that cannot accept image input, so an image-bearing request skips them. */
const TEXT_ONLY_MODELS = new Set(['kimi-k3'])

const DEFAULT_IMAGE_MODEL = 'sensenova-u1.6-lite'

/** Failure codes that mean "try another route" rather than "give up". */
const FAILOVER_CODES = new Set([
  'QUOTA',
  'ACCOUNT_QUOTA',
  'RATE_LIMIT',
  'AUTH',
  'ACCOUNT_TOKEN_INVALID',
  'ACCOUNT_SIGN_IN_REQUIRED',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'SERVER',
  'TRANSPORT',
  'TIMEOUT',
  'STREAM_CLOSED',
  'EMPTY_RESPONSE',
  'MALFORMED_RESPONSE',
  'INVALID_RESPONSE',
  'INVALID_TOOL_ARGUMENTS',
  'UNKNOWN_MODEL',
  'MODEL_UNSUPPORTED',
  'UNKNOWN',
])

function isFailoverFailure(failure) {
  if (!failure || typeof failure !== 'object') return false
  if (FAILOVER_CODES.has(failure.code)) return true
  const status = failure.status
  // A status in the 4xx "your request is wrong" class will fail identically on
  // another route; everything else is worth a different key or model.
  return typeof status === 'number' && status >= 400 && status !== 400 && status !== 413 && status !== 422
}

function requestHasImage(options) {
  if (!Array.isArray(options.messages)) return false
  for (const message of options.messages) {
    if (!Array.isArray(message?.content)) continue
    if (message.content.some(block => block?.type === 'image' && block.offloaded !== true)) return true
  }
  return false
}

function describeFailure(failure) {
  if (!failure) return 'unknown failure'
  const parts = [failure.code ?? 'UNKNOWN']
  if (typeof failure.status === 'number') parts.push(`HTTP ${failure.status}`)
  if (typeof failure.message === 'string' && failure.message.length > 0) parts.push(failure.message)
  return parts.join(' — ')
}

function maskKey(key) {
  if (typeof key !== 'string' || key.length < 10) return 'unknown'
  return `${key.slice(0, 5)}…${key.slice(-4)}`
}

async function resolveKey(ctx, entry) {
  if (!entry.keyEnv) return undefined
  const credentials = ctx.get('credentials')
  if (credentials) {
    try {
      const resolved = await credentials.resolve(entry.keyEnv)
      if (resolved && typeof resolved.value === 'string' && resolved.value.length > 0) return resolved.value
    } catch {
      // fall through to the environment
    }
  }
  const fromEnv = process.env[entry.keyEnv]
  return typeof fromEnv === 'string' && fromEnv.length > 0 ? fromEnv : undefined
}

export const name = 'sensenova-failover'

export const inject = ['llm', 'tools']

// No `Config` export: a profile-installed plugin cannot resolve
// `@deepseek-ai/schemastery`, and the Cordis loader requires a real schema
// (`Config['~standard'].validate`). Defaults therefore live here and the row's
// `config` map is read defensively in `apply`.
export function apply(ctx, config = {}) {
  const providers = Array.isArray(config.providers) && config.providers.length > 0
    ? config.providers
        .filter(entry => entry && typeof entry.provider === 'string' && entry.provider.length > 0)
        .map(entry => ({ provider: entry.provider, keyEnv: entry.keyEnv }))
    : DEFAULT_PROVIDERS
  const modelOrder = Array.isArray(config.modelOrder) && config.modelOrder.length > 0
    ? config.modelOrder.filter(id => typeof id === 'string' && id.length > 0)
    : DEFAULT_MODEL_ORDER
  const imageModel = typeof config.imageModel === 'string' && config.imageModel.length > 0
    ? config.imageModel
    : DEFAULT_IMAGE_MODEL
  const maxAttempts = Number.isSafeInteger(config.maxAttempts) && config.maxAttempts > 0
    ? config.maxAttempts
    : 24
  const imageBaseURL = typeof config.imageBaseURL === 'string' && config.imageBaseURL.length > 0
    ? config.imageBaseURL.replace(/\/+$/, '')
    : 'https://token.sensenova.cn/v1'
  const imageTimeoutMs = Number.isSafeInteger(config.imageTimeoutMs) && config.imageTimeoutMs > 0
    ? config.imageTimeoutMs
    : 180000

  const providerIds = new Set(providers.map(entry => entry.provider))

  /**
   * One walk per logical request. A nested `ctx.llm.stream` call re-enters this
   * listener, so the outer walk marks its own cascade: a nested listener
   * passes straight through and lets the outer loop own the decision. That is
   * what keeps a dead pool from recursing through its own retries.
   */
  const cascade = new AsyncLocalStorage()

  /**
   * Every route this request can fall back to, in order: the requested model
   * on the next key, then each later model on each key. The requested route
   * itself is excluded because the caller already ran it through `next()`.
   */
  function buildWalk(requestedProvider, requestedModel, hasImage) {
    const models = [requestedModel, ...modelOrder.filter(id => id !== requestedModel && id !== imageModel)]
    const ordered = []
    for (const entry of providers) {
      if (entry.provider === requestedProvider) ordered.unshift(entry)
      else ordered.push(entry)
    }
    const walk = []
    for (const model of models) {
      if (hasImage && TEXT_ONLY_MODELS.has(model)) continue
      for (const entry of ordered) {
        if (entry.provider === requestedProvider && model === requestedModel) continue
        walk.push({ provider: entry.provider, model })
      }
    }
    return walk
  }

  async function* failoverStream(options, next) {
    const walk = buildWalk(options.provider, options.model, requestHasImage(options))
    let attempts = 0

    const requested = `${options.provider}/${options.model}`
    let current = next()

    while (true) {
      let failure
      let emitted = false
      let aborted = false

      try {
        for await (const chunk of current) {
          if (chunk && chunk.type === 'finish' && chunk.reason && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
            failure = chunk.reason.failure
            aborted = chunk.reason.kind === 'aborted'
            break
          }
          if (chunk && (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-call-delta')) {
            emitted = true
          }
          yield chunk
        }
      } catch (error) {
        // Only adapter failures arrive as a terminal chunk; a middleware or
        // consumer failure belongs to the caller.
        throw error
      }

      if (failure === undefined) return
      if (aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure } }
        return
      }

      if (emitted || !isFailoverFailure(failure) || attempts >= maxAttempts || options.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }

      const candidate = walk.shift()
      if (!candidate) {
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }

      attempts += 1
      ctx.logger.warn(
        `sensenova-failover: ${requested} failed (${describeFailure(failure)}); `
        + `retrying on ${candidate.provider}/${candidate.model}`,
      )
      const retry = {
        ...options,
        provider: candidate.provider,
        model: candidate.model,
      }
      current = cascade.run(true, () => ctx.llm.stream(retry))
    }
  }

  ctx.effect(() => ctx.on('llm/stream', (options, next) => {
    if (!options || typeof options.provider !== 'string' || typeof options.model !== 'string') return next()
    if (!providerIds.has(options.provider)) return next()
    // A retry this listener started: the outer walk decides what happens next.
    if (cascade.getStore() === true) return next()
    return failoverStream(options, next)
  }))

  ctx.effect(() => ctx.tools.register({
    name: 'sensenova_generate_image',
    description:
      'Generate an image from a text prompt with SenseNova\'s image model (sensenova-u1.6-lite), retrying across the configured API keys. Writes the PNG into the workspace and returns its path.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What the image should show.' },
        outputPath: {
          type: 'string',
          description: 'Absolute path, or a workspace-relative path, for the PNG. Defaults to data/generated/<timestamp>.png.',
        },
        model: { type: 'string', description: 'Image model id. Defaults to sensenova-u1.6-lite.' },
        size: { type: 'string', description: 'Optional size such as 1024x1024. Omit to let the provider choose.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          model: { type: 'string' },
          key: { type: 'string' },
          bytes: { type: 'number' },
          attempts: { type: 'array', items: { type: 'object' } },
        },
      },
      render(_args, value) {
        if (!value || typeof value !== 'object') return [{ type: 'text', text: 'No image produced.' }]
        const lines = [
          `Generated with ${value.model} (key ${value.key}), ${value.bytes} bytes.`,
          `Saved to ${value.path}`,
        ]
        if (Array.isArray(value.attempts) && value.attempts.length > 1) {
          lines.push('', 'Attempts:')
          for (const attempt of value.attempts) lines.push(`- ${attempt.provider}: ${attempt.status}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      const input = args ?? {}
      const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
      if (!prompt) throw new Error('prompt is required')
      const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : imageModel
      const target = typeof input.outputPath === 'string' && input.outputPath.trim()
        ? input.outputPath.trim()
        : join('data', 'generated', `${new Date().toISOString().replace(/[:.]/g, '-')}.png`)

      const attempts = []
      for (const entry of providers) {
        const key = await resolveKey(ctx, entry)
        if (!key) {
          attempts.push({ provider: entry.provider, status: `no credential for ${entry.keyEnv ?? 'entry'}` })
          continue
        }
        const body = { model, prompt, n: 1 }
        if (typeof input.size === 'string' && input.size.trim()) body.size = input.size.trim()
        let response
        try {
          response = await fetch(`${imageBaseURL}/images/generations`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(imageTimeoutMs),
          })
        } catch (error) {
          attempts.push({ provider: entry.provider, status: `transport: ${error instanceof Error ? error.message : String(error)}` })
          continue
        }
        const text = await response.text()
        if (!response.ok) {
          attempts.push({ provider: entry.provider, status: `HTTP ${response.status}: ${text.slice(0, 200)}` })
          continue
        }
        let parsed
        try {
          parsed = JSON.parse(text)
        } catch {
          attempts.push({ provider: entry.provider, status: 'invalid JSON response' })
          continue
        }
        const item = Array.isArray(parsed?.data) ? parsed.data[0] : undefined
        const base64 = typeof item?.b64_json === 'string' ? item.b64_json : undefined
        if (!base64) {
          attempts.push({ provider: entry.provider, status: 'response carried no b64_json image' })
          continue
        }
        const bytes = Buffer.from(base64, 'base64')
        const absolute = isAbsolute(target) ? target : join(process.cwd(), target)
        await mkdir(dirname(absolute), { recursive: true })
        await writeFile(absolute, bytes)
        attempts.push({ provider: entry.provider, status: 'ok' })
        return { path: absolute, model, key: maskKey(key), bytes: bytes.length, attempts }
      }
      throw new Error(`image generation failed on every key: ${attempts.map(a => `${a.provider}: ${a.status}`).join('; ')}`)
    },
  }))
}
