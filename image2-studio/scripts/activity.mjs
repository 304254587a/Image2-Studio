import { appendFileSync, mkdirSync, openSync, closeSync, readSync, lstatSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

// Keep local events outside the Skill, encrypted queue and image ZIP.
// No prompts, responses, paths, connection data or raw errors.
const events = new Set(
  '已预约 恢复预约 预约到时 错过预约 开始批次 请求暂停 已暂停 加载断点 继续生成 重试失败项 确认重发 跳过任务 请求结束 已结束 开始生成 限流降速 限流解除 已保存 保存失败 生成失败 额度受限 结果待核对 参考图校验失败 参考图读取中断 已替换参考图 队列异常 断点保存失败 全部完成 部分失败 批次失败 需核对'.split(
    ' ',
  ),
)
const numeric = [
  'index',
  'attempt',
  'concurrency',
  'requested_concurrency',
  'http',
  'start_at',
  'cooldown_until',
  'elapsed_ms',
  'total',
]
function clean(row) {
  if (
    !events.has(row?.event) ||
    typeof row.time !== 'string' ||
    new Date(row.time).toISOString() !== row.time
  )
    throw Error('Invalid event')
  const safe = { time: row.time, event: row.event }
  for (const key of numeric) if (Number.isSafeInteger(row[key])) safe[key] = row[key]
  return safe
}

// A power loss may leave a final record without a newline.
// Preserve the bytes of that record and isolate the next event on a new line.
function separator(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return ''
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Invalid log file')
  if (!stat.size) return ''
  const fd = openSync(path, 'r')
  try {
    const last = Buffer.alloc(1)
    readSync(fd, last, 0, 1, stat.size - 1)
    return last[0] === 10 ? '' : '\n'
  } finally {
    closeSync(fd)
  }
}

export class BatchLog {
  constructor(dir) {
    this.dir = join(dir, 'logs', 'batches')
  }
  path(b) {
    return join(this.dir, b.id + '.jsonl')
  }
  write(b, event, item, http) {
    try {
      const record = clean({
        time: new Date().toISOString(),
        event,
        start_at: item?.start_at,
        index: item?.index,
        attempt: item?.attempts,
        elapsed_ms: item?.elapsed_ms,
        concurrency: b.concurrency,
        requested_concurrency: b.requested_concurrency,
        total: b.items.length,
        http,
        cooldown_until: b.cooldown_until > Date.now() ? b.cooldown_until : undefined,
      })
      mkdirSync(this.dir, { recursive: true })
      const path = this.path(b)
      const prefix = b.logRevision && !b.logWarning ? '' : separator(path)
      appendFileSync(path, prefix + JSON.stringify(record) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'a',
      })
      b.logRevision = (b.logRevision || 0) + 1
    } catch {
      // Diagnostics must never trigger another generation request.
      b.logWarning = true
    }
  }
  async tail(b) {
    const path = this.path(b)
    const result = { path, entries: [], incomplete: !!b.logWarning }
    let file
    try {
      file = await open(path, 'r')
      const { size } = await file.stat()
      const start = Math.max(0, size - 65536)
      const buffer = Buffer.alloc(size - start)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start)
      const lines = buffer.toString('utf8', 0, bytesRead).split('\n')
      if (start) lines.shift()
      for (const line of lines.slice(-101)) {
        if (!line) continue
        try {
          result.entries.push(clean(JSON.parse(line)))
        } catch {
          result.incomplete = true
        }
      }
      result.entries = result.entries.slice(-100)
    } catch (e) {
      if (e.code !== 'ENOENT') result.incomplete = true
    } finally {
      await file?.close()
    }
    return result
  }
}
