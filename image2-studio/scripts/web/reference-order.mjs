import { batchLimit } from './options.mjs'
// Browser and CLI must not depend on the OS locale or directory enumeration order.
export const isReferenceName = (name) => !name.startsWith('.') && /\.(png|jpe?g|webp)$/i.test(name)
const textOrder = (a, b) => (a === b ? 0 : a < b ? -1 : 1)
const parts = (name) =>
  name
    .normalize('NFKC')
    .replace(/\.[^.]+$/, '')
    .match(/[0-9]+/g) || []
const integer = (part) => part.replace(/^0+(?=\d)/, '')
export function compareReferenceNames(a, b) {
  const left = parts(a),
    right = parts(b)
  if (!left.length !== !right.length) return left.length ? -1 : 1
  for (let n = 0; n < Math.min(left.length, right.length); n++) {
    const x = integer(left[n]),
      y = integer(right[n])
    const diff = x.length - y.length || textOrder(x, y)
    if (diff) return diff
  }
  // Equal numeric values: shorter padding first, then a deterministic filename tie-break.
  if (left.length !== right.length) return left.length - right.length
  for (let n = 0; n < left.length; n++) {
    const diff = left[n].length - right[n].length
    if (diff) return diff
  }
  return (
    textOrder(a.normalize('NFKC').toLowerCase(), b.normalize('NFKC').toLowerCase()) ||
    textOrder(a, b)
  )
}
export function describeOrder(names) {
  const seen = new Set()
  let unnumbered = 0,
    repeated = 0
  for (const name of names) {
    const key = parts(name).map(integer).join('/')
    if (!key) unnumbered++
    else if (seen.has(key)) repeated++
    else seen.add(key)
  }
  return { unnumbered, repeated }
}
export function sortReferences(entries) {
  const files = entries
    .filter((file) => isReferenceName(file.name))
    .sort((a, b) => compareReferenceNames(a.name, b.name))
  if (!files.length) throw Error('文件夹顶层没有可用的 PNG、JPG、JPEG 或 WebP 图片。')
  if (files.length > batchLimit)
    throw Error('文件夹顶层有 ' + files.length + ' 张图片，单次最多 5000 张，请分文件夹导入。')
  return files
}
