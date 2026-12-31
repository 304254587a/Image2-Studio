import { crc32 } from 'node:zlib'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { captionFor } from './shoes.mjs'
import { fail } from './gateway.mjs'

// Encoded images need no recompression. Keep at most one entry in memory.
// File sizes stay below 4 GiB. Large archives carry 64-bit central offsets.
function wide(...nums) {
  const buf = Buffer.alloc(nums.length * 8)
  for (const [i, n] of nums.entries()) buf.writeBigUInt64LE(BigInt(n), i * 8)
  return buf
}
function fields(...values) {
  const data = Buffer.alloc(values.reduce((n, x) => n + (Array.isArray(x) ? 4 : 2), 0))
  let at = 0
  for (const v of values)
    at = Array.isArray(v) ? data.writeUInt32LE(v[0], at) : data.writeUInt16LE(v, at)
  return data
}
export async function streamZip(res, batch, { useZip64 = false } = {}) {
  const entries = batch.items.filter((i) => i.status === 'succeeded')
  if (!entries.length) fail(409, '没有可下载的成品。')
  if (batch.options?.shoes?.captions) {
    for (const row of batch.items) {
      if (row.copy !== 1) continue
      const caption = captionFor(batch, row)
      if (!caption) continue
      const data = Buffer.from(row.caption ?? caption.text)
      entries.push({ filename: caption.filename, data, length:data.length, crc:crc32(data) })
    }
  }
  const date = new Date(batch.created)
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)
  const plain = 22 + entries.reduce((sum, i) => sum + 76 + 2 * i.filename.length + i.length, 0)
  const zip64 = useZip64 || plain >= 0xffffffff
  const size = plain + (zip64 ? 76 + 12 * entries.length : 0)
  async function* encode() {
    const directory = []
    let offset = 0
    for (const i of entries) {
      const bytes = i.data ?? await readFile(join(batch.dir, i.filename))
      if (bytes.length !== i.length || crc32(bytes) !== i.crc)
        throw Error('自动保存的图片已被改动。')
      const name = Buffer.from(i.filename)
      const common = fields(
        zip64 ? 45 : 20,
        0,
        0,
        time,
        day,
        [i.crc],
        [i.length],
        [i.length],
        name.length,
        0,
      )
      const extra = zip64 ? Buffer.concat([fields(1, 8), wide(offset)]) : Buffer.alloc(0)
      const central = Buffer.from(common)
      central.writeUInt16LE(extra.length, central.length - 2)
      directory.push(
        Buffer.concat([
          fields([0x02014b50], zip64 ? 45 : 20),
          central,
          fields(0, 0, 0, [0], [zip64 ? 0xffffffff : offset]),
          name,
          extra,
        ]),
      )
      const header = Buffer.concat([fields([0x04034b50]), common, name])
      yield header
      yield bytes
      offset += header.length + bytes.length
    }
    const table = Buffer.concat(directory)
    yield table
    if (zip64) {
      yield Buffer.concat([
        fields([0x06064b50]),
        wide(44),
        fields(45, 45, [0], [0]),
        wide(entries.length, entries.length, table.length, offset),
      ])
      yield Buffer.concat([fields([0x07064b50], [0]), wide(offset + table.length), fields([1])])
    }
    yield fields(
      [0x06054b50],
      0,
      0,
      entries.length,
      entries.length,
      [table.length],
      [zip64 ? 0xffffffff : offset],
      0,
    )
  }
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Length': size,
    'Content-Disposition': 'attachment; filename="image2-' + batch.id + '.zip"',
  })
  try {
    await pipeline(Readable.from(encode()), res)
  } catch {
    res.destroy()
  }
}
