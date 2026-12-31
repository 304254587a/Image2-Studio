import sharp from 'sharp'
import { fail } from './gateway.mjs'
import { detectFormat } from './images.mjs'

const inputLimit = { limitInputPixels: 32 * 1024 * 1024, failOn: 'error' }

// Only the service corrects dimensions. Every client consumes the same encoded output.
export async function exactOutput({ bytes, fmt }, size, signal) {
  try {
    const image = sharp(bytes, inputLimit)
    const meta = await image.metadata()
    if (!meta.width || !meta.height || meta.format !== fmt || meta.pages > 1)
      fail(502, '上游未返回受支持的单张图片。')
    const source = meta.autoOrient ?? meta
    const sourceSize = source.width + 'x' + source.height
    signal?.throwIfAborted()
    if (
      size === 'auto' ||
      (sourceSize === size && meta.width === source.width && meta.height === source.height)
    ) {
      return { bytes, fmt, source_size: sourceSize, actual_size: sourceSize, resized: false }
    }
    const [width, height] = size.split('x').map(Number)
    const pipeline = image
      .autoOrient()
      .resize(width, height, { fit: 'cover', position: 'centre', kernel: 'lanczos3' })
    if (fmt === 'jpeg') pipeline.jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    else if (fmt === 'webp') pipeline.webp({ quality: 95, alphaQuality: 100 })
    else pipeline.png({ compressionLevel: 6 })
    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true })
    signal?.throwIfAborted()
    if (
      info.width !== width ||
      info.height !== height ||
      info.format !== fmt ||
      detectFormat(data) !== fmt
    )
      fail(502, '图片输出尺寸或格式校验未通过。')
    return {
      bytes: data,
      original: bytes,
      fmt,
      source_size: sourceSize,
      actual_size: info.width + 'x' + info.height,
      resized: true,
    }
  } catch (e) {
    if (e.status || signal?.aborted) throw e
    fail(502, '上游图片无法解码或调整到指定尺寸。请检查任务，请勿自动重复提交。')
  }
}
