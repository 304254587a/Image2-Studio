import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { asset } from './references.mjs'
import { refTotalBytes } from './web/options.mjs'
import { params } from './images.mjs'
import { batchLimit, checkedConcurrency, checkedInterval } from './web/options.mjs'

// The Windows user protects a per-account data key. Only the wrapped key and
// the authenticated queue snapshot go to disk. No command line contains data.
const magic = Buffer.from('I2Q1')
function protect(bytes, unwrap) {
  const action = unwrap ? 'Unprotect' : 'Protect'
  const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$x=[Convert]::FromBase64String([Console]::In.ReadToEnd())
$y=[Security.Cryptography.ProtectedData]::${action}($x,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($y))`
  const exe = join(
    process.env.SystemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const data = execFileSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    input: bytes.toString('base64'),
    timeout: 15000,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return Buffer.from(data, 'base64')
}
export const hash = (data) => createHash('sha256').update(data).digest('hex')
function valid(condition) {
  if (!condition) throw Error('Invalid checkpoint')
}
function regular(file, limit) {
  const s = lstatSync(file)
  valid(s.isFile() && !s.isSymbolicLink() && s.size > 0 && s.size <= limit)
  return s
}
function atomic(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  const fd = openSync(tmp, 'wx')
  try {
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // Windows can hold a short sharing lock while a freshly written file is
    // inspected. Only repeat this local atomic rename, never a provider call.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, file)
        break
      } catch (e) {
        if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12 * 2 ** attempt)
      }
    }
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw e
  }
}
function serialize(b) {
  const { connection_id, ...options } = b.options
  const { id, created, mode, items, key, digest } = b
  const prompts =
    mode === 'repeat' ? (b.prompts.find((p) => typeof p === 'string') ?? null) : b.prompts
  // Store identical outstanding prompts once, even for many copies of a long line.
  const dictionary = [],
    lookup = new Map()
  const refs =
    mode === 'lines'
      ? prompts.map((p) => {
          if (!p) return -1
          if (!lookup.has(p)) {
            lookup.set(p, dictionary.length)
            dictionary.push(p)
          }
          return lookup.get(p)
        })
      : undefined
  return {
    id,
    created,
    mode,
    options,
    items,
    key,
    digest,
    refInfo: b.refInfo,
    concurrency: b.concurrency,
    requested_concurrency: b.requested_concurrency,
    start_at: b.start_at,
    armed: Boolean(b.start_at && b.status === 'running' && !b.last_dispatch_at),
    interval: b.interval,
    interval_until: b.interval_until,
    last_dispatch_at: b.last_dispatch_at,
    rate_streak: b.rate_streak,
    rate_limit_count: b.rate_limit_count,
    cooldown_until: b.cooldown_until,
    probe_pending: b.probe_pending,
    peak_in_flight: b.peak_in_flight,
    pauseReason: b.pauseReason,
    prompts: mode === 'lines' ? dictionary : prompts,
    refs,
  }
}
export function terminal(b) {
  const has = (status) => b.items.some((i) => i.status === status)
  if (has('waiting')) return 'paused'
  if (has('uncertain') || has('missing')) return 'review'
  if (has('cancelled')) return 'cancelled'
  if (has('failed')) return has('succeeded') ? 'partial' : 'failed'
  return 'completed'
}
export const basenameFor = (index, fmt) => String(index).padStart(3, '0') + '.' + fmt

// A write-ahead 'saving' record already has an expected byte count and hash.
// A crash after the image flush but before the final record is recoverable.
function reconcile(b, i) {
  valid(
    [
      'waiting',
      'running',
      'saving',
      'succeeded',
      'failed',
      'cancelled',
      'missing',
      'uncertain',
    ].includes(i.status),
  )
  if (['succeeded', 'saving', 'missing'].includes(i.status)) {
    valid(['png', 'jpeg', 'webp'].some((f) => i.filename === basenameFor(i.index, f)))
    valid(typeof i.sha256 === 'string' && i.length > 0)
    try {
      const file = join(b.dir, i.filename)
      valid(regular(file, 64 * 1024 * 1024).size === i.length)
      const data = readFileSync(file)
      valid(hash(data) === i.sha256 && crc32(data) === i.crc)
      i.status = 'succeeded'
      delete i.error
    } catch {
      i.status = 'missing'
      i.error = '已生成，文件丢失或内容有变化。恢复原文件后重开工作台，不会重新生成。'
    }
    b.prompts[i.index - 1] = null
  } else if (i.status === 'running') {
    delete i.probe
    delete i.retry_pending
    i.status = 'uncertain'
    i.error = '提交后中断，结果未知。已跳过，请先核对上游记录。'
  }
  if (i.status === 'cancelled') b.prompts[i.index - 1] = null
}
function decode(row, c, root) {
  const { id, created, mode, items, options } = row
  valid(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))
  valid(Number.isSafeInteger(created) && created > 0 && ['repeat', 'lines'].includes(mode))
  valid(
    Array.isArray(items) &&
      items.length >= 1 &&
      items.length <= batchLimit &&
      options.provider === c.active,
  )
  const dir = join(root, new Date(created).toISOString().slice(0, 10) + '_' + id)
  const d = lstatSync(dir, { throwIfNoEntry: false })
  if (d) valid(d.isDirectory() && !d.isSymbolicLink())
  const prompts =
    mode === 'repeat'
      ? items.map((i) =>
          ['waiting', 'running', 'failed', 'uncertain'].includes(i.status) ? row.prompts : null,
        )
      : row.refs
        ? row.refs.map((n) => (n < 0 ? null : row.prompts[n]))
        : row.prompts
  valid(Array.isArray(prompts))
  const b = {
    ...row,
    concurrency: checkedConcurrency(row.concurrency),
    requested_concurrency: checkedConcurrency(row.requested_concurrency ?? row.concurrency),
    interval: checkedInterval(row.interval),
    interval_until: row.interval_until ?? 0,
    last_dispatch_at: row.last_dispatch_at ?? 0,
    rate_streak: row.rate_streak ?? 0,
    rate_limit_count: row.rate_limit_count ?? 0,
    cooldown_until: row.cooldown_until ?? 0,
    probe_pending: !!row.probe_pending,
    peak_in_flight: row.peak_in_flight ?? (items.some((i) => i.attempts) ? 1 : 0),
    dir,
    prompts,
    processing: false,
    options: { ...options, connection_id: c.id },
  }
  for (const [n, i] of items.entries()) {
    valid(i.index === n + 1 && Number.isSafeInteger(i.attempts) && i.attempts >= 0)
    reconcile(b, i)
    if (['waiting', 'failed', 'uncertain'].includes(i.status))
      params({ ...b.options, prompt: prompts[n] })
  }
  valid(
    row.start_at === undefined ||
      (Number.isSafeInteger(row.start_at) && row.start_at > 0 && row.start_at <= 253402300799999),
  )
  valid(!row.armed || (row.start_at && !b.last_dispatch_at && items.every((i) => !i.attempts)))
  b.status = terminal(b)
  b.recovered = b.status === 'paused' || b.status === 'review'
  return b
}
export class QueueStore {
  constructor(dir, connection) {
    this.dir = join(dir, 'checkpoints')
    valid(connection.ready && connection.queueOwner)
    this.owner = connection.queueOwner
    this.file = join(this.dir, this.owner + '.queue')
  }
  read(c, root) {
    const meta = lstatSync(this.file, { throwIfNoEntry: false })
    if (!meta) return []
    regular(this.file, 128 * 1024 * 1024)
    const raw = readFileSync(this.file)
    valid(raw.subarray(0, 4).equals(magic))
    const end = 6 + raw.readUInt16LE(4)
    valid(end > 6 && end + 28 < raw.length)
    this.wrapped = raw.subarray(6, end)
    this.key = protect(this.wrapped, true)
    const decipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(end, end + 12))
    decipher.setAAD(Buffer.from(this.owner))
    decipher.setAuthTag(raw.subarray(end + 12, end + 28))
    const json = Buffer.concat([decipher.update(raw.subarray(end + 28)), decipher.final()])
    const rows = JSON.parse(json.toString('utf8'))
    valid(Array.isArray(rows) && new Set(rows.map((r) => r.id)).size === rows.length)
    const restored = rows.map((r) => decode(r, c, root))
    valid(restored.filter((b) => b.status === 'paused').length <= 1)
    for (const b of restored) if (b.status !== 'paused') this.releaseRefs(b)
    return restored
  }
  refPath(b) {
    return join(this.dir, this.owner + '.' + b.id + '.refs')
  }
  // Store immutable reference bytes once per batch, outside the frequently
  // rewritten queue. Bind them to the same account and batch as the checkpoint.
  saveRefs(b) {
    if (!b.refInfo || !b.refAssets || b.assetsSaved) return
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(Buffer.from(this.owner + '/' + b.id))
    const blocks = b.refAssets.map((ref) => cipher.update(ref.bytes))
    blocks.push(cipher.final())
    atomic(this.refPath(b), Buffer.concat([nonce, cipher.getAuthTag(), ...blocks]))
    b.assetsSaved = true
  }
  loadRefs(b) {
    if (!b.refInfo || b.refAssets) return
    if (b.refInfo.indexed) {
      const s = lstatSync(this.refPath(b))
      valid(
        s.isFile() &&
          !s.isSymbolicLink() &&
          b.refInfo.files.every((r) => r.invalid || s.size >= r.offset + 28 + r.length),
      )
      return
    }
    const path = this.refPath(b)
    regular(path, refTotalBytes + 28)
    const data = readFileSync(path)
    const d = createDecipheriv('aes-256-gcm', this.key, data.subarray(0, 12))
    d.setAAD(Buffer.from(this.owner + '/' + b.id))
    d.setAuthTag(data.subarray(12, 28))
    const raw = Buffer.concat([d.update(data.subarray(28)), d.final()])
    let offset = 0
    const files = b.refInfo.files.map((meta) => {
      const bytes = raw.subarray(offset, offset + meta.length)
      offset += meta.length
      valid(hash(bytes) === meta.hash && bytes.length === meta.length)
      return asset(bytes, meta.fmt)
    })
    valid(offset === raw.length && files.length > 0)
    b.refAssets = files
    b.assetsSaved = true
  }
  discardRefs(b) {
    unlinkSync(this.refPath(b))
  }
  releaseRefs(b) {
    delete b.loaded
    if (!b.refInfo) return
    delete b.refAssets
    if (b.items.some((i) => ['waiting', 'failed', 'running', 'uncertain'].includes(i.status)))
      return
    try {
      unlinkSync(this.refPath(b))
    } catch (e) {
      if (e.code !== 'ENOENT') b.cleanupWarning = true
    }
  }
  write(all) {
    if (!this.key) {
      const key = randomBytes(32)
      this.wrapped = protect(key, false)
      valid(this.wrapped.length > 32 && this.wrapped.length < 65536)
      this.key = key
    }
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(Buffer.from(this.owner))
    const payload = cipher.update(JSON.stringify([...all.values()].map(serialize)), 'utf8')
    const tagEnd = cipher.final()
    const header = Buffer.alloc(6)
    magic.copy(header)
    header.writeUInt16LE(this.wrapped.length, 4)
    const bytes = Buffer.concat([header, this.wrapped, nonce, cipher.getAuthTag(), payload, tagEnd])
    valid(bytes.length < 128 * 1024 * 1024)
    mkdirSync(this.dir, { recursive: true })
    for (const b of all.values()) this.saveRefs(b)
    atomic(this.file, bytes)
  }
}
