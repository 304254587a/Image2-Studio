// A draft is local to this account and process. Its disk records are independently
// authenticated, so a worker never has to decrypt the rest of the folder.
import { randomUUID, randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  openSync,
  writeSync,
  unlinkSync,
  lstatSync,
  renameSync,
  readdirSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { batchLimit, singleFileLimit } from './web/options.mjs'
import { decode, digestOf } from './references.mjs'
import { trimWhite, loadGuide } from './shoes.mjs'
import { fail } from './gateway.mjs'
export const staged = Symbol('local encrypted source')
const binding = (owner, id, index) => Buffer.from(owner + '/' + id + '/' + index)
function put(fd, block, at) {
  let n = 0
  while (n < block.length) {
    const wrote = writeSync(fd, block, n, block.length - n, at + n)
    if (!wrote) throw Error('short write')
    n += wrote
  }
}
function drop(f) {
  try {
    unlinkSync(f)
  } catch {}
}
export class SourceDrafts {
  constructor(batches) {
    this.batches = batches
    this.entries = new Map()
  }
  clear() {
    for (const d of this.entries.values()) this.remove(d)
  }
  clean(store) {
    try {
      for (const name of readdirSync(store.dir)) {
        if (!name.startsWith(store.owner + '.')) continue
        if (/^[a-f0-9-]{36}\.building$/.test(name.slice(store.owner.length + 1)))
          drop(join(store.dir, name))
      }
    } catch {}
  }
  remove(d) {
    clearTimeout(d.timer)
    this.entries.delete(d.id)
    drop(d.path)
  }
  touch(d) {
    clearTimeout(d.timer)
    d.timer = setTimeout(
      () => {
        if (d.busy) this.touch(d)
        else this.remove(d)
      },
      30 * 60 * 1000,
    )
    d.timer.unref()
  }
  get(id) {
    const d = this.entries.get(id)
    if (!d || d.store !== this.batches.store) fail(409, '本地暂存已过期，请重新添加参考图。')
    if (d.busy) fail(409, '正在写入附件，请稍后再试。')
    this.touch(d)
    return d
  }
  take(input) {
    if (input.local_source === undefined) return
    const d = this.get(input.local_source)
    if (d.files.length !== d.count) fail(409, '尚有图片未完成本地暂存。')
    input[staged] = d
    return d
  }
  commit(d) {
    renameSync(d.path, d.store.refPath(d))
    clearTimeout(d.timer)
    this.entries.delete(d.id)
  }
  async route(req, path, parse, send) {
    const b = this.batches
    b.guard()
    if (req.method !== 'POST') fail(405, '请使用 POST。')
    if (path === '/v1/sources') {
      const input = await parse(req)
      b.guard()
      b.jobs.connections.check(input)
      const count = input.count
      if (!Number.isSafeInteger(count) || count < 1 || count > batchLimit)
        fail(400, '参考图数量不正确。')
      if (this.entries.size >= 4) fail(409, '暂存任务过多，请等待或结束未提交的导入。')
      if (!b.store.key) b.save()
      const store = b.store,
        id = randomUUID(),
        file = join(store.dir, store.owner + '.' + id + '.building')
      closeSync(openSync(file, 'wx'))
      const d = { id, path: file, store, files: [], size: 0, count }
      this.entries.set(id, d)
      this.touch(d)
      return send({ draft: id })
    }
    const m = path.match(/^\/v1\/sources\/([a-f0-9-]{36})\/(\d+|abort)$/)
    if (!m) fail(404, '暂存入口不存在。')
    const d = this.get(m[1])
    if (m[2] === 'abort') {
      this.remove(d)
      return send({ ok: true })
    }
    const index = Number(m[2])
    if (index !== d.files.length + 1 || index > d.count) fail(409, '请按预览顺序逐张暂存。')
    if (req.headers['content-type']?.startsWith('application/json')) {
      d.busy = true
      try {
        const record = await parse(req)
        if (!['empty', 'large'].includes(record.invalid) || b.store !== d.store)
          fail(400, '无效的图片标记。')
        d.files.push({ invalid: record.invalid })
        return send({ saved: index, invalid: true })
      } finally {
        d.busy = false
      }
    }
    const length = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(length) || length < 1 || length > singleFileLimit)
      fail(413, '请检查第 ' + index + ' 张图片的大小，单张最多 128 MiB。')
    d.busy = true
    let fd
    try {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', d.store.key, nonce)
      cipher.setAAD(binding(d.store.owner, d.id, index))
      const digest = createHash('sha256')
      const offset = d.size
      const stat = lstatSync(d.path)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== offset) throw Error()
      fd = openSync(d.path, 'r+')
      put(fd, nonce, offset)
      let total = 0
      for await (const buf of req) {
        if (total + buf.length > length) throw Error()
        digest.update(buf)
        put(fd, cipher.update(buf), offset + 28 + total)
        total += buf.length
      }
      if (total !== length || b.store !== d.store || !this.entries.has(d.id)) throw Error()
      cipher.final()
      put(fd, cipher.getAuthTag(), offset + 12)
      fsyncSync(fd)
      d.files.push({ length, offset, hash: digest.digest('hex') })
      d.size += length + 28
    } catch {
      if (fd !== undefined) {
        closeSync(fd)
        fd = undefined
      }
      this.remove(d)
      fail(503, '第 ' + index + ' 张参考图暂存失败，请检查源文件、本机磁盘空间和账号连接。')
    } finally {
      if (fd !== undefined) closeSync(fd)
      d.busy = false
    }
    send({ saved: index })
  }
}
async function readSource(store, b, index, sourcePath) {
  const info = b.refInfo.files[index - 1],
    path = sourcePath ?? store.refPath(b)
  if (info?.invalid)
    throw Object.assign(
      Error('参考图 ' + index + (info.invalid === 'empty' ? ' 为空文件。' : ' 超过单张 128 MiB。')),
      { status: 422, invalid_ref: index },
    )
  let raw
  try {
    if (!info || info.length > singleFileLimit || info.length < 1) throw Error()
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < info.offset + 28 + info.length)
      throw Error()
    const f = await open(path, 'r')
    try {
      const buf = Buffer.allocUnsafe(info.length + 28)
      let n = 0
      while (n < buf.length) {
        const r = await f.read(buf, n, buf.length - n, info.offset + n)
        if (!r.bytesRead) throw Error()
        n += r.bytesRead
      }
      const cipher = createDecipheriv('aes-256-gcm', store.key, buf.subarray(0, 12))
      cipher.setAAD(binding(store.owner, b.id, index))
      cipher.setAuthTag(buf.subarray(12, 28))
      raw = cipher.update(buf.subarray(28))
      cipher.final()
      if (digestOf(raw) !== info.hash) throw Error()
    } finally {
      await f.close()
    }
  } catch {
    fail(409, '参考图 ' + index + ' 的加密断点缺失或已变化，请恢复后继续。')
  }
  try {
    const ref = await decode(raw, index)
    return b.options?.shoes?.trim ? await trimWhite(ref) : ref
  } catch (e) {
    throw Object.assign(Error(e.message || '参考图 ' + index + ' 无法读取。'), {
      status: 422,
      invalid_ref: index,
    })
  }
}
export async function loadAssigned(store, b, i, guide) {
  const index = i.reference_index ?? 0
  const refs = []
  if (b.loaded?.index === index) {
    refs.push(...b.loaded.base)
  } else if (i.reference_indices) {
    for (const k of i.reference_indices) refs.push(await readSource(store, b, k))
  } else if (index) refs.push(await readSource(store, b, index))
  else for (let k = 1; k <= b.refInfo.files.length; k++) refs.push(await readSource(store, b, k))
  const base = refs.slice()
  if (guide) {
    try {
      refs.push(await loadGuide(b, guide))
    } catch {
      fail(409, '无法读取本套第 ' + guide.index + ' 张成品，请恢复原文件后继续。')
    }
  }
  return { index, refs, base, guide: guide?.index,
    trimmed: base.filter(r => r.details.trimmed).length,
    optimized: base.filter(r => r.details.optimized).length }

}

// Append the replacement first, then atomically switch the encrypted queue's offset.
// Never overwrite an original or a successfully generated output.
export async function repairReference(batches, b, input) {
  const draft = batches.sources.take(input)
  if (!draft) fail(400, '请选择一张替换图片。')
  try {
    const row = b.items.find((i) => i.index === input.index)
    function check() {
      batches.guard()
      batches.checkFree()
      if (
        batches.store !== draft.store ||
        batches.get(b.id) !== b ||
        !b.refInfo?.indexed ||
        !row?.reference_error ||
        row.status !== 'failed' ||
        draft.count !== 1
      )
        fail(409, '只能更换未通过校验的参考图。')
    }
    check()
    draft.busy = true
    const index = row.invalid_ref
    const replacement = await readSource(
      draft.store,
      { id: draft.id, refInfo: { files: draft.files } },
      1,
      draft.path,
    )
    check()
    const path = draft.store.refPath(b),
      meta = lstatSync(path)
    if (!meta.isFile() || meta.isSymbolicLink()) fail(409, '本机参考图缓存不可用。')
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', draft.store.key, nonce)
    cipher.setAAD(binding(draft.store.owner, b.id, index))
    const bytes = cipher.update(replacement.bytes)
    cipher.final()
    const fd = openSync(path, 'r+')
    try {
      put(fd, nonce, meta.size)
      put(fd, cipher.getAuthTag(), meta.size + 12)
      put(fd, bytes, meta.size + 28)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    b.refInfo.files[index - 1] = { length: bytes.length, hash: replacement.hash, offset: meta.size }
    for (const i of b.items)
      if (i.status === 'failed' && i.reference_error && i.invalid_ref === index) {
        delete i.reference_error
        delete i.invalid_ref
        i.error = '已替换参考图，请重试此项。'
      }
    batches.save()
  } finally {
    batches.sources.remove(draft)
  }
}
