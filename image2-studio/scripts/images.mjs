import { fail } from './gateway.mjs'
import { optionsFor, promptLimit } from './web/options.mjs'

export function params(x) {
  if (typeof x?.prompt !== 'string' || !x.prompt.trim()) fail(400, '请填写提示词。')
  const body = { prompt: x.prompt.trim() }
  if (body.prompt.length > promptLimit) fail(400, '提示词超过 32,000 字符。')
  if (
    (x.n != null && x.n !== 1) ||
    (x.stream != null && x.stream !== false) ||
    (x.response_format != null && x.response_format !== 'b64_json')
  )
    fail(400, '单次仅支持一张图、非流式 Base64 响应。')
  for (const [k, values] of Object.entries(optionsFor(x.model ?? 'gpt-image-2'))) {
    if (x[k] != null && !values.includes(x[k])) fail(400, '所选模型不支持参数 ' + k + ' 的这个值。')
    body[k] = x[k] ?? values[0]
  }
  if (body.background === 'transparent' && body.output_format === 'jpeg')
    fail(400, '透明背景需要 PNG 或 WebP。')
  if (body.background === 'auto') delete body.background
  return body
}

// Check container boundaries, not just magic bytes. The browser performs full decoding.
export function detectFormat(bytes) {
  const n = bytes.length
  if (
    n >= 45 &&
    bytes.readBigUInt64BE(0) === 0x89504e470d0a1a0an &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString('latin1', 12, 16) === 'IHDR' &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0 &&
    bytes.toString('hex', n - 12) === '0000000049454e44ae426082'
  ) {
    let data = false,
      offset = 33
    while (offset < n - 12) {
      const size = bytes.readUInt32BE(offset)
      if (size && bytes.toString('latin1', offset + 4, offset + 8) === 'IDAT') data = true
      offset += 12 + size
    }
    if (data && offset === n - 12) return 'png'
  }
  if (
    n >= 24 &&
    bytes.readUIntBE(0, 3) === 0xffd8ff &&
    bytes.readUInt16BE(n - 2) === 0xffd9 &&
    bytes.includes(Buffer.from([255, 218]))
  )
    return 'jpeg'
  if (
    n >= 24 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.readUInt32LE(4) === n - 8 &&
    bytes.toString('latin1', 8, 12) === 'WEBP' &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('latin1', 12, 16)) &&
    bytes.readUInt32LE(16) <= n - 20
  )
    return 'webp'
  fail(502, '图片格式无效或数据不完整，请检查任务结果。')
}

export function extract(data) {
  const b = data?.data?.[0]?.b64_json
  if (
    typeof b !== 'string' ||
    b.length > 60 * 1024 * 1024 ||
    b.length % 4 !== 0 ||
    /[^a-zA-Z0-9+/=]/.test(b) ||
    (b.indexOf('=') !== -1 && !/^[^=]*={1,2}$/.test(b))
  )
    fail(502, '没有收到有效的 Base64 图片数据。')
  const bytes = Buffer.from(b, 'base64')
  return { bytes, fmt: detectFormat(bytes) }
}
