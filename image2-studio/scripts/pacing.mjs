// Shared by all workers of one batch. A delay is sampled only on dispatch,
// never on polling, pausing, or reading a saved checkpoint.
export function intervalMs(interval) {
  if (interval.mode === 'fixed') return Math.round(interval.seconds * 1000)
  const from = Math.round(interval.min * 1000)
  const through = Math.round(interval.max * 1000)
  return from + Math.floor(Math.random() * (through - from + 1))
}

function seconds(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return 0
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.ceil(n * 1000) : 0
}

function retryAfter(value, now) {
  if (!value) return 0
  if (/^\d+(\.\d+)?$/.test(value.trim())) return seconds(value)
  if (!/[A-Za-z]{3}/.test(value)) return 0
  return Math.max(0, (Date.parse(value) || 0) - now)
}

function duration(value) {
  if (!value || !/^(?:\d+(?:\.\d+)?(?:ms|[smhd]))+$/.test(value)) return 0
  const units = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }
  let sum = 0
  for (const [, n, unit] of value.matchAll(/(\d+(?:\.\d+)?)(ms|[smhd])/g))
    sum += Number(n) * units[unit]
  return Math.ceil(sum)
}

// Only numeric timing metadata and classifications leave the transport.
// Avoid retrying billing, quota, permissions or ambiguous delivery errors.
export function throttleInfo(response, data, now = Date.now()) {
  const error = data?.error ?? data
  // The gateway wraps a provider rejection in model_cooldown. A wait time
  // does not make an exhausted account budget a burst-rate response.
  const last = error?.last_upstream_error ?? data?.last_upstream_error
  const code = [error?.code, error?.type, data?.code, data?.type, last?.code, last?.type]
    .filter((x) => typeof x === 'string')
    .join(' ')
    .toLowerCase()
  const headers = response.headers
  const reset = Number(error?.resets_at ?? error?.reset_at ?? last?.resets_at ?? last?.reset_at)
  const resetMs = reset > 0 ? (reset < 1e12 ? reset * 1000 : reset) - now : 0
  const candidates = [
    retryAfter(headers.get('retry-after'), now),
    Number(headers.get('retry-after-ms')),
    duration(headers.get('x-ratelimit-reset-requests')),
    duration(headers.get('x-ratelimit-reset-tokens')),
    duration(headers.get('x-ratelimit-reset-images')),
    seconds(error?.retry_after),
    seconds(error?.retry_after_seconds),
    seconds(error?.resets_in_seconds),
    seconds(error?.reset_seconds),
    seconds(last?.reset_seconds),
    seconds(last?.resets_in_seconds),
    seconds(data?.retry_after),
    resetMs,
  ]
  const retryMs = Math.ceil(
    Math.max(
      0,
      ...candidates.filter(
        (n) => Number.isSafeInteger(Math.ceil(n)) && n > 0 && n <= 8640000000000000 - now,
      ),
    ),
  )
  const text = typeof error === 'string' ? error : String(error?.message ?? '')
  const upstream = typeof last === 'string' ? last : String(last?.message ?? '')
  const cause = [code, upstream, text].join(' ').toLowerCase()
  const exhausted = /\b(?:usage_limit_reached|insufficient_quota|billing_hard_limit_reached)\b|\busage limit has been reached\b/.test(cause)
  const quota =
    exhausted ||
    /quota|billing|credit_balance|spend_limit|payment_required|insufficient_funds|account_deactivated|account_disabled|access_denied/.test(
      code,
    ) ||
    (/usage_limit/.test(code) && !retryMs) ||
    /insufficient (?:quota|credits|balance)|exceeded your current quota|billing hard limit|prepaid balance|payment required|余额不足|额度不足|欠费/i.test(
      text,
    )
  const limited = response.status === 429 && !quota
  if (!quota) return { quota, limited, retryMs: limited ? retryMs : 0 }
  // Prefer the provider's absolute reset time over a rounded Retry-After.
  const until = resetMs > 0 && resetMs <= 8640000000000000 - now ? resetMs : retryMs
  const quotaResetAt = until > 0 ? Math.ceil(now + until) : null
  const window = Number(error?.limit_window_minutes ?? last?.limit_window_minutes)
  return {
    quota: true, limited: false, retryMs: 0, quotaResetAt,
    quotaWindowMin: window > 0 && Number.isSafeInteger(window) ? window : undefined,
  }
}

// Never pass through upstream text. It may include sensitive request metadata.
export function limitDescription(info) {
  if (info.quota) {
    const cycle = info.quotaWindowMin === 10080 ? '7 天' : info.quotaWindowMin === 1440 ? '每日' : '本周期'
    if (!info.quotaResetAt) return '可用额度或计费受限，请核对用量。已停止自动重试。'
    const when = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).format(info.quotaResetAt)
    return cycle + '用量已达上限，预计北京时间 ' + when + ' 重置。已停止自动重试。'
  }
  if (info.limited) {
    const after = info.retryMs ? '，请至少等待 ' + Math.ceil(info.retryMs / 1000) + ' 秒' : '，请稍后再试'
    return '临时限流' + after + '。'
  }
  return ''
}

export function onThrottle(b, i, job, now = Date.now()) {
  i.throttled = (i.throttled || 0) + 1
  b.rate_limit_count++
  // Several concurrent 429s from one burst share the same reduction.
  if (!b.probe_pending || i.probe) {
    b.rate_streak++
    // A very large requested ceiling on a small batch must still slow down.
    const possible = Math.min(b.concurrency, b.items?.length ?? b.concurrency)
    b.concurrency = Math.max(1, Math.floor(possible / 2))
  }
  b.probe_pending = true
  const fallback = Math.min(900, 30 * 2 ** Math.min(b.rate_streak - 1, 5)) * 1000
  const waitMs = job.retryMs > 0 ? Math.max(1000, job.retryMs) : fallback
  b.cooldown_until = Math.max(b.cooldown_until, now + waitMs)
  i.status = 'waiting'
  i.error = '请求被限流，等待按原序号重试。'
  i.retry_pending = true
  delete i.probe
}

export function setPacing(b, interval, concurrency) {
  if (interval && JSON.stringify(interval) !== JSON.stringify(b.interval)) {
    b.interval = interval
    b.interval_until = b.last_dispatch_at ? b.last_dispatch_at + intervalMs(interval) : 0
  }
  if (concurrency !== undefined && concurrency !== b.concurrency) {
    b.requested_concurrency = concurrency
    b.concurrency = concurrency
  }
}
