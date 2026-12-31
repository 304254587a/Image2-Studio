// Browser and server use the same model and parameter definitions.
export const models = [
  'gpt-image-2',
  'gpt-image-2.6-flare',
  'gpt-image-2.6-sunburst',
  'gpt-image-2.5-flare',
  'gpt-image-2.5-sunburst',
]
export const preferredModel = 'gpt-image-2.6-sunburst'
export const preferredQuality = (model = preferredModel) => model === preferredModel ? 'max' : 'auto'
export const formats = ['png', 'jpeg', 'webp']
export const backgrounds = ['auto', 'opaque', 'transparent']
export function optionsFor(model) {
  const sizes = ['1024x1024', '1536x1024', '1024x1536', 'auto']
  const qualities = ['auto', 'low', 'medium', 'high']
  if (models.includes(model) && model !== 'gpt-image-2') {
    sizes.splice(3, 0, '1536x864', '864x1536')
    qualities.push('xhigh', 'max')
  }
  return {
    model: models,
    size: sizes,
    quality: qualities,
    output_format: formats,
    background: backgrounds,
  }
}
export const promptLimit = 32000
export const textByteLimit = 1024 * 1024
export function decodePrompt(bytes, preserveLines = false) {
  let prompt
  try {
    prompt = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n')
  } catch {
    throw Error('提示词文件需要使用 UTF-8 编码。')
  }
  if (!preserveLines) prompt = prompt.trim()
  if (!prompt.trim() || prompt.length > (preserveLines ? textByteLimit : promptLimit))
    throw Error('请使用有效的提示词，单条最多 32,000 个字符。')
  return prompt
}

export const batchLimit = 5000
export const partSize = 50
export const singleFileLimit = 128 * 1024 * 1024
export const lazySet = (files) =>
  files.some((f) => !f.size) ||
  files.length > 8 ||
  files.reduce((n, f) => n + f.size, 0) > 16 * 1024 * 1024
// Concurrency is a ceiling, never an array size. Only a pending throttle
// recovery can impose an additional ceiling on editable input.
const validConcurrency = (value) => Number.isSafeInteger(value) && value >= 1
export function concurrencyValue(text, limit) {
  const n = /^[0-9]+$/.test(text) ? Number(text) : 0
  return validConcurrency(n) && (limit === undefined || n <= limit) ? n : 0
}
export function checkedConcurrency(value = 1) {
  if (!validConcurrency(value)) throw Error('并发数须为正整数，不能超出安全整数范围。')
  return value
}

export function checkedInterval(value = { mode: 'fixed', seconds: 0 }) {
  const valid = (n) =>
    Number.isFinite(n) && n >= 0 && n <= 86400 && Math.round(n * 1000) / 1000 === n
  if (value?.mode === 'fixed' && valid(value.seconds) && Object.keys(value).length === 2)
    return { mode: 'fixed', seconds: value.seconds }
  if (
    value?.mode === 'random' &&
    valid(value.min) &&
    valid(value.max) &&
    value.min < value.max &&
    Object.keys(value).length === 3
  )
    return { mode: 'random', min: value.min, max: value.max }
  throw Error('间隔须为 0–86400 秒，最多 3 位小数。随机间隔的上限须大于下限。')
}

export function intervalLabel(interval) {
  if (interval?.mode === 'random') return '随机间隔 ' + interval.min + '–' + interval.max + ' 秒'
  return interval?.seconds ? '固定间隔 ' + interval.seconds + ' 秒' : '无额外间隔'
}

export function timingLabel(b, now = Date.now()) {
  if (!b.waiting && !b.probe_pending) return ''
  if (b.scheduled_at) {
    const time = new Date(b.scheduled_at).toLocaleString('zh-CN', { hour12: false })
    const left = Math.max(0, Math.ceil((b.scheduled_at - now) / 1000))
    const units =
      left > 3600
        ? Math.floor(left / 3600) + ' 小时 ' + Math.floor((left % 3600) / 60) + ' 分钟'
        : left >= 60
          ? Math.floor(left / 60) + ' 分 ' + (left % 60) + ' 秒'
          : left + ' 秒'
    return '已预约 ' + time + ' · ' + (left ? '还有 ' + units : '正在启动')
  }
  const seconds = Math.max(0, Math.ceil((b.next_dispatch_at - now) / 1000))
  if (b.status === 'paused')
    return b.cooldown_until > now
      ? '已暂停，服务限流还需等待 ' + Math.ceil((b.cooldown_until - now) / 1000) + ' 秒'
      : ''
  if (b.status !== 'running') return ''
  if (b.probe_pending) {
    const prefix = '临时限流 · 当前并发 ' + b.concurrency + ' · '
    if (b.probe_running) return prefix + '正在重试一张，成功后继续'
    if (seconds > 0) return prefix + seconds + ' 秒后自动重试一张'
    return prefix + '等待在途请求结束后自动重试'
  }
  return seconds > 0 && b.in_flight < b.concurrency ? '距下次派发还有 ' + seconds + ' 秒' : ''
}

// One planner for the editor, offline CLI and service. Keep TXT line numbers,
// including blank lines, and never silently remove an intentional duplicate.
export function planBatch({
  mode,
  prompt,
  count,
  copies = 1,
  dedupe = false,
  concurrency = 1,
  interval,
}) {
  checkedConcurrency(concurrency)
  const lines = mode === 'lines'
  if (!lines && mode !== 'repeat') throw Error('请选择同词多图或逐行生成。')
  if (typeof prompt !== 'string' || !prompt.trim()) throw Error('请先输入提示词。')
  if (new TextEncoder().encode(prompt).length > textByteLimit)
    throw Error('批量提示词合计不能超过 1 MiB。')
  if (lines && count != null) throw Error('逐行模式请指定每行张数，不要使用总张数。')
  if (!lines && (copies !== 1 || dedupe)) throw Error('每行张数与去重仅用于逐行生成。')
  if (typeof dedupe !== 'boolean') throw Error('去重选项必须为布尔值。')
  const per = lines ? copies : count
  if (!Number.isInteger(per) || per < 1 || per > batchLimit)
    throw Error('张数必须为 1–' + batchLimit + ' 的整数。')
  const seen = new Map(),
    groups = []
  let blanks = 0,
    duplicates = 0,
    excluded = 0,
    total = 0
  const entries = lines ? prompt.split(/\r\n|\r|\n/) : [prompt]
  if (lines && entries.at(-1) === '') entries.pop()
  for (const [n, line] of entries.entries()) {
    const text = line.trim()
    if (!text) {
      blanks++
      continue
    }
    if (text.length > promptLimit) throw Error('第 ' + (n + 1) + ' 行提示词超过 32,000 字符。')
    const original = seen.get(text)
    if (original) duplicates++
    else seen.set(text, n + 1)
    if (original && dedupe) {
      excluded++
      continue
    }
    const first = total + 1
    total += per
    if (total > batchLimit)
      throw Error('预计超过 ' + batchLimit + ' 张。请减少每行张数、分批导入或检查重复行。')
    groups.push({
      text,
      line: lines ? n + 1 : undefined,
      first,
      last: total,
      duplicate_of: original,
    })
  }
  return {
    mode,
    total,
    concurrency,
    interval: checkedInterval(interval),
    per,
    blanks,
    duplicates,
    excluded,
    groups,
  }
}
export function matchesFilter(row, filter) {
  if (filter === 'all') return true
  if (filter === 'pending') return ['waiting', 'running', 'saving'].includes(row.status)
  if (filter === 'issues') return ['uncertain', 'missing', 'failed'].includes(row.status)
  if (filter === 'saved') return row.status === 'succeeded'
  throw Error('筛选项应为 all、pending、saved 或 issues。')
}

export const refTotalBytes = 32 * 1024 * 1024
export const refMaxPixels = 64_000_000
export const refOptimize = (bytes, pixels) => bytes > 10 * 1024 * 1024 || pixels > 24_000_000
export function checkPixels(w, h, n) {
  if (!w || !h) throw Error('参考图 ' + n + ' 缺少有效的宽高。')
  if (w * h > refMaxPixels)
    throw Error('参考图 ' + n + ' 为 ' + w + ' × ' + h + '，超过 6400 万像素。请先缩小这张图。')
}
// Detect by content. Dragged files and clipboard images can have an empty MIME type.
export function referenceFormat(bytes, n) {
  const at = (i, s) => [...s].every((c, k) => bytes[i + k] === c.charCodeAt(0))
  const animated = () => {
    throw Error('参考图 ' + n + ' 是动画，请先导出为一张静态图片。')
  }
  if (bytes[0] === 137 && at(1, 'PNG\r\n\x1a\n')) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let i = 8; i + 12 <= bytes.length; i += view.getUint32(i) + 12) {
      if (at(i + 4, 'acTL')) animated()
      if (at(i + 4, 'IDAT')) break
      if (i === 8 && at(12, 'IHDR') && bytes.length >= 24)
        checkPixels(view.getUint32(16), view.getUint32(20), n)
    }
    return 'png'
  }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg'
  if (at(0, 'RIFF') && at(8, 'WEBP')) {
    if (at(12, 'VP8X') && bytes[20] & 2) animated()
    return 'webp'
  }
  throw Error('参考图 ' + n + ' 的文件内容不是 PNG、JPEG 或 WebP，请先转换格式。')
}
export const refModes = {
  selling: 'AI 卖点主图', smart: '智能套图', combined: '分组共图',
  separate: '分组逐图',
  group: '多图一词',
  shared: '共用参考图',
  line: '按提示词逐行配图',
  output: '按成品逐张配图',
}
export function checkFiles(files, perItem = false) {
  if (files.length > batchLimit) throw Error('一次最多添加 ' + batchLimit + ' 张参考图。')
  if (perItem) return
  const empty = files.findIndex((f) => !f.size)
  if (empty >= 0) throw Error('参考图 ' + (empty + 1) + ' 是空文件。')
  const large = files.findIndex((f) => f.size > singleFileLimit)
  if (large >= 0) throw Error('参考图 ' + (large + 1) + ' 超过单张 128 MiB 上限，请先压缩该图。')
}
// Each group occupies a contiguous, ordered range in the encrypted input file.
// Only clients parse the shorthand. The server validates the expanded list.
export function groupCounts(spec, groups, total) {
  const s = String(spec ?? '').trim()
  const parts = s
    ? s.split(/[,，]/).map((v) => v.trim())
    : [String(groups === 1 ? Math.max(total, 1) : 2)]
  if (!parts.every((v) => /^[1-8]$/.test(v))) throw Error('每组填 1–8 张，多组用逗号分隔。')
  const sizes = parts.length === 1 ? Array(groups).fill(Number(parts[0])) : parts.map(Number)
  if (sizes.length !== groups)
    throw Error(
      '需要 ' + groups + ' 组张数，当前填了 ' + sizes.length + ' 组。也可以只填一个统一张数。',
    )
  return sizes
}
export function groupRanges(sizes, groups) {
  if (
    !Array.isArray(sizes) ||
    sizes.length !== groups ||
    sizes.some((v) => !Number.isInteger(v) || v < 1 || v > 8)
  )
    throw Error('每条提示词须对应一组 1–8 张参考图。')
  let next = 1
  if (sizes.reduce((a, b) => a + b, 0) > batchLimit)
    throw Error('本批配图超过 ' + batchLimit + ' 张，请分批导入。')
  return sizes.map((n) => Array.from({ length: n }, () => next++))
}
export function checkMapping(mode, count, plan, sizes) {
  if (sizes !== undefined && mode !== 'group') throw Error('只有多图一词模式可指定分组张数。')
  if (mode === 'group' && plan) {
    const sets = groupRanges(sizes, plan.groups.length)
    const expected = sets.at(-1).at(-1)
    if (count !== expected)
      throw Error(
        '共 ' +
          sets.length +
          ' 组，需要 ' +
          expected +
          ' 张图，当前 ' +
          count +
          ' 张。请核对每组张数和清单。',
      )
    return sets
  }
  if (!count && mode === undefined) return
  if (!count) throw Error('请先添加参考图。')
  if (mode === 'shared') {
    if (count > 8) throw Error('共用参考图最多 8 张，可改为按行或按成品分配。')
  } else if (mode === 'line' && plan?.mode === 'lines') {
    if (count !== plan.groups.length)
      throw Error(
        '按行分配需要 ' +
          plan.groups.length +
          ' 张参考图，当前 ' +
          count +
          ' 张。按预览清单顺序匹配。',
      )
  } else if (mode === 'output' && plan) {
    if (count !== plan.total)
      throw Error('逐张分配需要 ' + plan.total + ' 张参考图，当前 ' + count + ' 张。')
  } else throw Error('参考图分配模式与生成模式不匹配。')
}
export function withReferences(body, files) {
  if (!files?.length) return body
  const form = new FormData()
  form.set('params', JSON.stringify(body))
  for (const file of files) form.append('reference', file, 'reference')
  return form
}

// Only materialize a page of thumbnails, matching controls or result cards.
export function pageStart($, key, total, limit = partSize) {
  const box = $(key + 'Pages'),
    sel = $(key + 'Page')
  const pages = Math.ceil(total / limit)
  box.hidden = pages < 2
  if (sel.dataset.total !== String(total)) {
    const index = Math.min(Math.max(sel.selectedIndex, 0), Math.max(pages - 1, 0))
    sel.replaceChildren()
    for (let i = 0; i < pages; i++)
      sel.add(
        new Option(
          i * limit + 1 + '–' + Math.min(total, (i + 1) * limit) + ' / ' + total,
          String(i),
          false,
          i === index,
        ),
      )
    sel.dataset.total = String(total)
  }
  return (Number(sel.value) || 0) * limit
}
