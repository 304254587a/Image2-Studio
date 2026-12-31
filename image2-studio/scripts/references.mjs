import { openAsBlob } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { detectFormat } from './images.mjs'
import {
  checkFiles,
  refTotalBytes,
  referenceFormat,
  refMaxPixels,
  batchLimit,
  refOptimize,
  checkPixels,
} from './web/options.mjs'
import { fail } from './gateway.mjs'

export const attachments = Symbol('validated references')
export const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex')
export function asset(bytes, fmt) {
  return { bytes, fmt, hash: digestOf(bytes), blob: new Blob([bytes], { type: 'image/' + fmt }) }
}
export async function decode(bytes, n) {
  const input = referenceFormat(bytes, n)
  let meta
  try {
    meta = await sharp(bytes, { limitInputPixels: false }).metadata()
  } catch {
    fail(400, '参考图 ' + n + ' 的文件头不完整，无法识别尺寸。请重新保存或下载。')
  }
  if (meta.format !== input) fail(400, '参考图 ' + n + ' 的实际格式与文件头不符。')
  if ((meta.pages || 1) !== 1) fail(400, '参考图 ' + n + ' 含多个画面，请先导出为一张静态图片。')
  checkPixels(meta.width, meta.height, n)
  const reduce = refOptimize(bytes.length, meta.width * meta.height)
  const rotated = meta.orientation > 1
  const strip = !!(rotated || meta.exif || meta.xmp || meta.iptc)
  const make = () => sharp(bytes, { limitInputPixels: refMaxPixels, failOn: 'error' }).autoOrient()
  let result = bytes
  try {
    // Keep the original aspect ratio. Only the in-memory attachment is transformed.
    if (reduce) {
      result = await make()
        .resize({ width: 3072, height: 3072, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 92, effort: 3 })
        .toBuffer()
    } else if (strip) result = await make().toBuffer()
    else {
      await make().resize(1, 1).raw().toBuffer()
      // Some phone photos have extra bytes after the image. Re-encode only these.
      try {
        detectFormat(bytes)
      } catch {
        result = await make().toBuffer()
      }
    }
    if (result.length > 10 * 1024 * 1024) {
      result = await make()
        .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 88, effort: 3 })
        .toBuffer()
    }
    const fmt = detectFormat(result)
    const out = await sharp(result, { limitInputPixels: refMaxPixels }).metadata()
    return {
      ...asset(result, fmt),
      details: {
        source_size: meta.width + 'x' + meta.height,
        attachment_size: out.width + 'x' + out.height,
        format: fmt,
        bytes: result.length,
        optimized: reduce || bytes !== result,
      },
    }
  } catch {
    fail(
      400,
      '参考图 ' +
        n +
        '（' +
        meta.width +
        ' × ' +
        meta.height +
        '）解码或转换失败，请重新导出这张图片。',
    )
  }
}

export async function fileSources(paths = []) {
  if (paths.length > batchLimit) throw Error('参考图超过 ' + batchLimit + ' 张。')
  const sources = []
  for (const path of paths) {
    const info = await stat(path, { bigint: true }).catch(() => null)
    if (!info?.isFile()) throw Error('参考图 ' + (sources.length + 1) + ' 无法读取。')
    const blob = await openAsBlob(path, { type: 'application/octet-stream' })
    blob.revision = [String(info.size), String(info.mtimeNs), String(info.ctimeNs)]
    sources.push(blob)
  }
  checkFiles(sources, true)
  return sources
}
export async function readReferences(paths = []) {
  if (paths.length > batchLimit) throw Error('一次最多添加 ' + batchLimit + ' 张参考图。')
  const files = []
  for (const path of paths) {
    const n = files.length + 1
    const error = () => {
      throw Error('参考图 ' + n + ' 无法读取，请检查文件路径和读取权限。')
    }
    const info = await stat(path).catch(error)
    if (!info.isFile()) error()
    checkFiles([...files, info])
    if (files.reduce((sum, f) => sum + f.size, info.size) > refTotalBytes)
      throw Error('单图附件总量不能超过 32 MiB，大文件请使用批量模式。')
    const bytes = await readFile(path).catch(error)
    const fmt = referenceFormat(bytes, n)
    files.push(new Blob([bytes], { type: 'image/' + fmt }))
  }
  checkFiles(files)
  return files
}
export async function validated(files) {
  checkFiles(files)
  const out = []
  let total = 0
  for (const file of files) {
    const a = await decode(Buffer.from(await file.arrayBuffer()), out.length + 1).catch((e) =>
      fail(e.status || 400, e.message),
    )
    total += a.bytes.length
    if (total > refTotalBytes) fail(413, '处理后的参考图合计超过 32 MiB，请减小图片。')
    out.push(a)
  }
  return out
}

export async function parseUpload(raw, contentType) {
  try {
    const form = await new Response(raw, { headers: { 'Content-Type': contentType } }).formData()
    if (
      [...form.keys()].some((k) => k !== 'params' && k !== 'reference') ||
      form.getAll('params').length !== 1
    )
      throw Error()
    const json = form.get('params')
    if (typeof json !== 'string' || Buffer.byteLength(json) > 150000) throw Error()
    const input = JSON.parse(json)
    if (!input || Array.isArray(input) || typeof input !== 'object') throw Error()
    const files = form.getAll('reference')
    if (!files.length || files.some((f) => !(f instanceof Blob))) throw Error()
    try {
      checkFiles(files)
    } catch (e) {
      fail(400, e.message)
    }
    if (input.reference_mode === undefined) input.reference_mode = 'shared'
    input[attachments] = await validated(files)
    return input
  } catch (e) {
    if (e.status) throw e
    fail(400, '参考图表单不完整，需要 params 和 reference 文件。')
  }
}

export function editForm(body, refs) {
  // Per-request multipart boundaries and prompt. Only immutable image blobs are shared.
  const form = new FormData()
  for (const [key, value] of Object.entries(body))
    if (value != null) form.append(key, String(value))
  for (const [i, ref] of refs.entries())
    form.append('image[]', ref.blob, 'reference-' + (i + 1) + '.' + ref.fmt)
  return form
}
