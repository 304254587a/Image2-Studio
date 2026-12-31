import { checkedConcurrency, checkedInterval, promptLimit, textByteLimit, batchLimit } from './options.mjs'

const positive = n => Number.isSafeInteger(n) && n > 0 && n <= batchLimit

// A group owns a contiguous range of inputs. Exactly one source belongs to each output.
export function separatePlan({ groups, copies = 1, concurrency, interval }, fileCount) {
  if (!positive(copies)) throw Error('默认每图张数须为 1–5000 的整数。')
  if (!Array.isArray(groups) || !positive(groups.length)) throw Error('请添加 1–5000 组提示词。')
  const encoder = new TextEncoder()
  const ranges = [], mapping = []
  let bytes = 0, total = 0
  for (const [n, group] of groups.entries()) {
    const label = '第 ' + (n + 1) + ' 组'
    const text = typeof group?.prompt === 'string' ? group.prompt.trim() : ''
    if (!text) throw Error(label + '请填写提示词。')
    if (text.length > promptLimit) throw Error(label + '提示词超过 32,000 个字符。')
    bytes += encoder.encode(text).length
    if (bytes > textByteLimit) throw Error('提示词合计不能超过 1 MiB。')
    const count = group.references
    if (!positive(count)) throw Error(label + '请添加参考图，每组最多 5000 张。')
    const per = group.copies === undefined ? copies : group.copies
    if (!positive(per)) throw Error(label + '每图张数须为 1–5000 的整数。')
    if (total + per * count > batchLimit) throw Error('整批最多 5000 张成品，请减少参考图或每图张数。')
    ranges.push({ group:n+1, references:count, copies:per, first:total+1, last:total+per*count })
    for (let k = 1; k <= count; k++) {
      mapping.push({ group:n+1, position:k, reference_index:mapping.length+1,
        first:total+1, last:total+per, copies:per })
      total += per
    }
  }
  if (fileCount !== undefined && mapping.length !== fileCount)
    throw Error('分组需要 ' + mapping.length + ' 张参考图，实际 ' + fileCount + ' 张，请核对顺序和数量。')
  return { ranges, mapping, total, concurrency:checkedConcurrency(concurrency), interval:checkedInterval(interval) }
}

export function expandSeparate(input, fileCount) {
  const { ranges, mapping, concurrency, interval } = separatePlan(input, fileCount)
  const prompts = [], labels = []
  for (const r of mapping) {
    const text = input.groups[r.group-1].prompt.trim()
    for (let copy=1; copy<=r.copies; copy++) {
      prompts.push(text)
      labels.push({ prompt_group:r.group, group_reference:r.position,
        reference_index:r.reference_index, copy, group_size:r.copies })
    }
  }
  return { ranges, prompts, labels, concurrency, interval }
}
