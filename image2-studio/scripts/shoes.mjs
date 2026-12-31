import { readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { params } from './images.mjs'
import { asset, digestOf } from './references.mjs'
import { shoePlan, shoePrompt, captionText, sizes, pad } from './web/shoes.mjs'

export function planShoes(input, files) {
  const { sets, config, concurrency, interval } = shoePlan(input, files)
  const { prompt, ...settings } = params({ ...input, prompt: '鞋类套图', size: 'auto', background: 'opaque' })
  const { extra, groups, ...persisted } = config
  if (groups) persisted.counts=groups.map(g=>g.references)
  settings.shoes = persisted
  const prompts = [], labels = []
  for (const set of sets) {
    for (let k = 0; k < 5; k++) {
      prompts.push(shoePrompt(set, k, [extra,groups?.[set.product-1].extra].filter(Boolean).join('。')))
      labels.push({
        shoe_set: set.number, product: set.product, style: set.style,
        target_size: set.size, copy: k + 1, group_size: 5,
        reference_indices:set.indices,
        reference_index: config.together ? undefined : set.indices?.[0] ?? set.product,
      })
    }
  }
  // Store as lines to retain the queue's prompt dictionary and recovery semantics.
  return { prompts, labels, settings, mode: 'lines', concurrency, interval }
}

export const upstreamSize = size => size === sizes[0] ? '1024x1536' : '1024x1024'

// Measure on a small copy, then crop the oriented, full-resolution pixels.
// Leave ambiguous backgrounds and very pale or tiny subjects untouched.
export async function trimWhite(ref) {
  const image = sharp(ref.bytes, { limitInputPixels: 64000000 })
  const meta = await image.metadata()
  const { data, info: { width: w, height: h } } = await image.clone()
    .resize(1200,1200,{ fit:'inside', withoutEnlargement:true })
    .flatten({ background: '#fff' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  let left = w, top = h, right = -1, bottom = -1, ink = 0, edges = 0
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p += 3) {
      const value = Math.min(data[p],data[p+1],data[p+2])
      if (value >= 249) continue
      if (value < 224) ink++
      if (!x || !y || x === w-1 || y === h-1) edges++
      left = Math.min(left,x)
      top = Math.min(top,y)
      right = Math.max(right,x)
      bottom = Math.max(bottom,y)
    }
  }
  if (edges > (w+h)*0.10 || ink < w*h*0.001 || right-left < w*0.06 || bottom-top < h*0.04)
    return ref
  const margin = Math.ceil(Math.max(right-left+1,bottom-top+1)*0.06) + 2
  const x = Math.max(0,Math.floor((left-margin)*meta.width/w))
  const y = Math.max(0,Math.floor((top-margin)*meta.height/h))
  const width = Math.min(meta.width,Math.ceil((right+1+margin)*meta.width/w))-x
  const height = Math.min(meta.height,Math.ceil((bottom+1+margin)*meta.height/h))-y
  if (width*height >= meta.width*meta.height*0.98) return ref
  const crop = image.extract({ left:x, top:y, width,height })
  let bytes = await crop.clone().png().toBuffer()
  let fmt = 'png'
  if (bytes.length > 10*1024*1024) {
    fmt = 'webp'
    bytes = await crop.webp({ quality:96 }).toBuffer()
  }
  return { ...asset(bytes,fmt), details: { ...ref.details, optimized:true, trimmed:true,
    bytes:bytes.length, format:fmt, attachment_size:width+'x'+height } }
}

const group = (batch, row) => batch.items.slice(row.index-row.copy, row.index-row.copy+(row.smart_guide ? row.group_size : 5))
export function guideFor(batch, row) {
  if (row.smart_guide) {
    const first = batch.items[row.index-row.copy]
    const saved = batch.items[first.style_source-1]
    if (saved?.status === 'succeeded') return saved
    // Recovery after interruption between writing a frame and saving the checkpoint.
    if (first.status === 'succeeded') return first
    if (!first.attempts || first.status === 'running') return
    const found = group(batch,row).find(i=>i.status==='succeeded')
    if (found) first.style_source=found.index
    return found
  }
  if (!row.shoe_set) return
  return group(batch,row).find(item => item.status === 'succeeded')
}
export function dispatchable(batch, row) {
  if ((!row.shoe_set && !row.smart_guide) || guideFor(batch,row)) return true
  if (row.smart_guide && batch.items[row.index-row.copy].status === 'running') return false
  return !group(batch,row).some(item => item.status === 'running')
}

export async function loadGuide(batch, guide) {
  const file = join(batch.dir,guide.filename)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== guide.length)
    throw Error('套图首图文件异常，请恢复原文件。')
  const bytes = await readFile(file)
  if (digestOf(bytes) !== guide.sha256) throw Error('套图首图已变更，请恢复原文件。')
  // Send only the verified, original generated frame as the composition guide.
  const { data, info } = await sharp(bytes).resize(1280,1280,{ fit:'inside', withoutEnlargement:true })
    .jpeg({ quality:92 }).toBuffer({ resolveWithObject:true })
  return { ...asset(data,'jpeg'), details:{ attachment_size:info.width+'x'+info.height } }
}

export function captionFor(batch, row) {
  if (!batch.options.shoes?.captions || !group(batch,row).every(i => i.status === 'succeeded')) return
  const first = row.index-row.copy+1
  const text = captionText(row.style, row.shoe_set, batch.options.shoes.scene)
  const filename = 'set-'+pad(row.shoe_set)+'_'+pad(first)+'-'+pad(first+4)+'.txt'
  return { text, filename }
}
