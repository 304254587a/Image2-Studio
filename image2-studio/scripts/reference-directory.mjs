import { readdir, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { sortReferences, describeOrder } from './web/reference-order.mjs'
import { lazySet, groupCounts, groupRanges } from './web/options.mjs'
import { fileSources, digestOf } from './references.mjs'
import { createHash } from 'node:crypto'

export async function directoryReferences(v, plan, preview) {
  const dir = v['reference-dir']
  const grouped = v['reference-mode'] === 'group'
  if (
    !dir ||
    plan.mode !== 'lines' ||
    v.reference ||
    (!grouped && (v['reference-mode'] ?? 'line') !== 'line')
  )
    throw Error(
      '文件夹适用于逐行配图和多图一词。请用 --mode lines --reference-dir 指定一个目录，不能同时传 --reference。',
    )
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
    throw Error('无法读取参考图文件夹，请检查路径和权限。')
  })
  const files = sortReferences(entries.filter((e) => e.isFile() && !e.isSymbolicLink()))
  const names = files.map((f) => f.name)
  const order = v['reference-order']
  const sizes = grouped
    ? groupCounts(
        v['reference-counts'],
        plan.groups.length,
        order !== undefined ? order.split(',').length : files.length,
      )
    : undefined
  const sets = grouped ? groupRanges(sizes, plan.groups.length) : null
  const need = sets ? sets.at(-1).at(-1) : plan.groups.length
  let indices = files.map((_, i) => i + 1)
  if (order !== undefined) {
    const parts = order.split(',').map((x) => x.trim())
    indices = parts.map(Number)
    if (
      parts.some((p) => !/^\d+$/.test(p)) ||
      indices.some((n) => n < 1 || n > files.length) ||
      indices.length !== need ||
      new Set(indices).size !== indices.length
    )
      throw Error(
        '--reference-order 需按有效提示词顺序填写 ' +
          need +
          ' 个不重复的清单序号，范围 1–' +
          files.length +
          '，用英文逗号分隔。',
      )
  }
  const ok = indices.length === need
  const mapping = plan.groups.map((g, i) =>
    sets
      ? {
          line: g.line,
          first: g.first,
          last: g.last,
          reference_indices: sets[i].filter((n) => indices[n - 1]),
          folder_indices: sets[i].map((n) => indices[n - 1] ?? null),
          filenames: sets[i].map((n) => names[indices[n - 1] - 1] ?? null),
        }
      : {
          line: g.line,
          first: g.first,
          last: g.last,
          folder_index: indices[i] ?? null,
          filename: names[indices[i] - 1] ?? null,
          reference_indices: indices[i] ? [i + 1] : [],
        },
  )
  const listing = {
    ready: ok,
    reference_mode: grouped ? 'group' : 'line',
    reference_counts: sizes,
    reference_count: indices.length,
    folder_files: names.map((name, i) => ({ index: i + 1, filename: name })),
    ...describeOrder(names),
    reference_mapping: mapping,
    reference_order: indices,
    unused_indices: names.map((_, i) => i + 1).filter((n) => !indices.slice(0, need).includes(n)),
  }
  if (!ok) {
    listing.issue =
      '有效提示词 ' +
      plan.groups.length +
      ' 条，需要 ' +
      need +
      ' 张图，文件夹有 ' +
      files.length +
      ' 张图。' +
      (files.length > need ? '用 --reference-order 明确选用的序号和顺序。' : '请先补图。')
    if (!preview) throw Error(listing.issue)
    return { listing }
  }
  const paths = indices.map((i) => join(dir, names[i - 1]))
  for (const path of paths) {
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile() || info.isSymbolicLink()) throw Error('目录内容已改变，请重新预览。')
  }
  const refs = await fileSources(paths)
  // For large plans bind names, order, sizes and timestamps without reading file bodies.
  const check = createHash('sha256').update(
    JSON.stringify(sets ? [plan.groups, names, indices, sizes] : [plan.groups, names, indices]),
  )
  const lazy = lazySet(refs)
  listing.check_scope = lazy ? 'file_metadata' : 'file_content'
  for (const file of refs)
    check.update(
      lazy ? JSON.stringify(file.revision) : digestOf(Buffer.from(await file.arrayBuffer())),
    )
  listing.reference_check = check.digest('hex')
  if (v['reference-check'] !== undefined && v['reference-check'] !== listing.reference_check)
    throw Error('图片、排序或提示词已改变，请重新运行 plan 核对配图。')
  return { refs, listing }
}
