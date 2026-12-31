import { randomUUID, createHash } from 'node:crypto'
import { fail } from './gateway.mjs'
import { params, extract } from './images.mjs'
import { editForm } from './references.mjs'
import { exactOutput } from './output.mjs'

export const describe = (j) => ({
  id: j.id,
  status: j.status,
  rate_limited: j.limited || undefined,
  quota_exceeded: j.quota || undefined,
  quota_reset_at: j.quota ? j.quotaResetAt ?? undefined : undefined,
  retry_after_ms: j.limited && j.retryMs ? j.retryMs : undefined,
  created: j.created,
  model: j.model,
  size: j.size,
  source_size: j.source_size,
  actual_size: j.actual_size,
  resized: j.resized,
  original_url: j.original ? '/v1/images/jobs/' + j.id + '/original' : undefined,
  quality: j.quality,
  background: j.background,
  provider: j.provider,
  reference_count: j.reference_count,
  output_format: j.fmt || j.output_format,
  elapsed_ms: (j.ended ?? Date.now()) - j.created,
  error: j.error,
  download_url: j.bytes ? '/v1/images/jobs/' + j.id + '/image' : undefined,
})

export class Jobs {
  constructor(
    connections,
    call,
    { timeout = 600000, ttl = 3600000, maxBytes = 96 * 1024 * 1024 } = {},
  ) {
    this.all = new Map()
    this.connections = connections
    this.call = call
    this.inflight = new Map()
    this.timeout = timeout
    this.ttl = ttl
    this.maxBytes = maxBytes
    this.timer = setInterval(() => this.trim(), 60000)
    this.timer.unref()
  }
  get current() {
    return this.inflight.values().next().value ?? null
  }
  stop() {
    clearInterval(this.timer)
    for (const j of this.inflight.values()) j.ctrl.abort()
    this.inflight.clear()
    this.all.clear()
  }
  trim() {
    let total = 0
    for (const j of [...this.all.values()].reverse()) {
      if (j.ended != null && Date.now() - j.ended >= this.ttl) {
        this.all.delete(j.id)
        continue
      }
      total += (j.bytes?.length || 0) + (j.original?.length || 0)
      if (j.ended != null && total > this.maxBytes) this.all.delete(j.id)
    }
    // A slow first request can outlive many later ones.
    for (const j of this.all.values()) {
      if (this.all.size <= 8) break
      if (j.ended != null) this.all.delete(j.id)
    }
  }
  list() {
    this.trim()
    return [...this.all.values()].reverse().map(describe)
  }
  get(id) {
    this.trim()
    const j = this.all.get(id)
    if (!j) fail(404, '任务不存在、已过期或已被清理。')
    return j
  }
  submit(input, requestId, limit = 1, refs = [], outputSize) {
    const body = params(input)
    const connection = this.connections
    connection.check(input)
    this.trim()
    // Keep only a fingerprint of the normalized parameters. A retry can join the
    // original request while running or obtain its terminal result without billing again.
    let digest
    if (requestId !== undefined) {
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(requestId)) fail(400, 'Idempotency-Key 格式无效。')
      digest = createHash('sha256')
        .update(JSON.stringify([body, refs.map((x) => x.hash)]))
        .digest('hex')
      const previous = [...this.all.values()].find((j) => j.requestId === requestId)
      if (previous) {
        if (previous.digest !== digest) fail(409, '此请求编号已用于其他参数，请先核对原任务。')
        return previous
      }
    }
    if (this.inflight.size >= limit) fail(409, '正在生成图片，请等待当前任务完成。')
    const target = connection.refreshing && connection.active === 'codex'
      ? {} : connection.target(body.model)
    const j = {
      id: randomUUID(),
      requestId,
      digest,
      status: 'running',
      created: Date.now(),
      model: body.model,
      size: outputSize ?? body.size,
      quality: body.quality,
      background: body.background ?? 'auto',
      output_format: body.output_format,
      provider: connection.active,
      reference_count: refs.length,
      ctrl: new AbortController(),
    }
    this.inflight.set(j.id, j)
    this.all.set(j.id, j)
    this.trim()
    j.done = this.execute(j, target, body, refs)
    return j
  }
  async execute(j, { url, key }, body, refs) {
    const signal = j.ctrl.signal
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      j.ctrl.abort()
    }, this.timeout)
    try {
      if (j.provider === 'codex' && this.connections.prepareImages) {
        await this.connections.prepareImages(() => Promise.all(
          [...this.inflight.values()]
            .filter((other) => other !== j && other.request_started_at && !other.response_at)
            .map((other) => other.done),
        ))
        signal.throwIfAborted()
        ;({ url, key } = this.connections.target(body.model))
      }
      j.request_started_at = Date.now()
      const data = await this.call(
        url + (refs.length ? '/images/edits' : '/images/generations'),
        key,
        {
          method: 'POST',
          body: refs.length ? editForm(body, refs) : body,
          signal,
        },
      )
      signal.throwIfAborted()
      j.response_at = Date.now()
      const result = await exactOutput(extract(data), j.size, signal)
      signal.throwIfAborted()
      Object.assign(j, result, { status: 'succeeded', usage: data.usage })
    } catch (e) {
      if (signal.aborted) {
        j.status = timedOut ? 'failed' : 'cancelled'
        j.code = timedOut ? 504 : 409
        j.error =
          (timedOut ? '等待上游响应超时。' : '已停止等待。') + '上游仍可能计费，请先核对用量。'
      } else {
        j.status = 'failed'
        j.code = e.status || 502
        j.uncertain = !!e.uncertain || j.response_at != null
        j.quota = !!e.quota && !j.uncertain
        if (j.quota && Number.isSafeInteger(e.quotaResetAt)) j.quotaResetAt = e.quotaResetAt
        j.limited = j.code === 429 && !j.quota && !j.uncertain && e.limited !== false
        j.retryMs = Number.isFinite(e.retryMs) && e.retryMs > 0 ? e.retryMs : 0
        j.error = e.status ? e.message : '生成失败，请检查服务状态和用量。'
      }
    } finally {
      clearTimeout(timer)
      j.ended = Date.now()
      this.inflight.delete(j.id)
      this.trim()
    }
  }
}
