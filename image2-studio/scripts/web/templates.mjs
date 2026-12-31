import { batchLimit, promptLimit, textByteLimit } from './options.mjs'

export const validName = (name) => /^[\p{L}\p{N}_-]{1,40}$/u.test(name)
const token = /\{\{\s*([^{}\r\n]*?)\s*\}\}/gu
export function templateNames(text) {
  return [...new Set(Array.from(text.matchAll(token), (m) => m[1].trim()).filter(validName))]
}

// Expand locally, one row per set of values. A single value is broadcast.
// Values are literal, never interpreted as code, HTML, or further templates.
export function expandTemplate(source, variables) {
  if (!variables || Array.isArray(variables) || typeof variables !== 'object')
    throw Error('变量请使用名称和值组成的 JSON 对象。')
  const names = templateNames(source)
  if (!names.length) throw Error('请在提示词中加入变量，例如 {{主体}}。')
  if (Object.keys(variables).some((k) => !names.includes(k)))
    throw Error('变量文件中有模板未使用的变量，请核对名称。')
  const values = new Map()
  let count = 1
  for (const name of names) {
    if (!Object.hasOwn(variables, name)) throw Error('缺少变量「' + name + '」。')
    const raw = variables[name],
      items = Array.isArray(raw) ? raw : [raw]
    if (
      !items.length ||
      items.some(
        (s) =>
          !['string', 'number'].includes(typeof s) || !String(s).trim() || /[\r\n]/.test(String(s)),
      )
    )
      throw Error('「' + name + '」每行填写一个非空值。')
    if (items.length > batchLimit) throw Error('变量值过多，最多 ' + batchLimit + ' 行。')
    values.set(
      name,
      items.map((v) => String(v).trim()),
    )
    count = Math.max(count, items.length)
  }
  for (const [name, items] of values)
    if (items.length !== 1 && items.length !== count)
      throw Error('「' + name + '」请填 1 个共用值或 ' + count + ' 行对应值。')
  const prompts = [],
    encoder = new TextEncoder()
  let bytes = 0
  for (const line of source.split(/\r\n?|\n/)) {
    if (!line.trim()) continue
    const parts = []
    let p = 0
    for (const match of line.matchAll(token)) {
      const key = match[1].trim()
      if (!validName(key)) throw Error('变量名限 1–40 个文字、数字、下划线或短横线。')
      parts.push(line.slice(p, match.index), values.get(key))
      p = match.index + match[0].length
    }
    parts.push(line.slice(p))
    if (parts.some((s) => typeof s === 'string' && /\{\{|\}\}/.test(s)))
      throw Error('请检查变量两侧的双花括号。')
    const repeat = parts.some((part) => Array.isArray(part) && part.length > 1) ? count : 1
    if (prompts.length + repeat > batchLimit)
      throw Error('模板展开超过 ' + batchLimit + ' 条，请减少变量值或分批使用。')
    for (let i = 0; i < repeat; i++) {
      let result = ''
      for (const part of parts) {
        const value = typeof part === 'string' ? part : part.length === 1 ? part[0] : part[i]
        if (result.length + value.length > promptLimit)
          throw Error('展开后单条提示词超过 32,000 字符。')
        result += value
      }
      bytes += encoder.encode(result).length + (prompts.length ? 1 : 0)
      if (bytes > textByteLimit) throw Error('模板展开超过 1 MiB，请分批使用。')
      prompts.push(result)
    }
  }
  return prompts.join('\n')
}

// Import copied spreadsheet cells without evaluating formulas. Quoted newlines
// stay within their cell and are normalized to spaces before line planning.
export function tableRows(source, format = 'tsv') {
  if (new TextEncoder().encode(source).length > textByteLimit)
    throw Error('请把导入内容控制在 1 MiB 以内。')
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!text.trim()) throw Error('粘贴表格或选择文件，即可查看预览。')
  const rows = []
  if (format === 'blocks') {
    for (const s of text.trim().split(/\n[ \t]*\n(?:[ \t]*\n)*/))
      rows.push([s.trim().replace(/\s*\n\s*/g, ' ')])
  } else {
    const sep = format === 'csv' ? ',' : '\t'
    let row = [],
      value = '',
      quoted = false,
      closed = false
    for (let n = 0; n <= text.length; n++) {
      const c = text[n]
      if (quoted) {
        if (c === undefined) throw Error('表格中有未闭合的双引号，请检查原文件。')
        if (c === '"') {
          if (text[n + 1] === '"') {
            value += '"'
            n++
          } else {
            quoted = false
            closed = true
          }
        } else value += c === '\n' ? ' ' : c
      } else if (c === undefined || c === sep || c === '\n') {
        row.push(value.trim())
        value = ''
        closed = false
        if (row.length > 256) throw Error('表格列数过多，请只复制需要的列。')
        if (c !== sep) {
          if (row.some(Boolean)) rows.push(row)
          if (rows.length > batchLimit + 1) throw Error('超出 5000 行，请分批导入。')
          row = []
        }
      } else if (closed) {
        if (!/\s/.test(c)) throw Error('双引号后应为分隔符或换行，请检查表格格式。')
      } else if (c === '"' && !value) quoted = true
      else value += c
    }
  }
  if (!rows.length || rows.length > batchLimit + 1) throw Error('请选择含有 1–5000 条数据的内容。')
  return rows
}
export const isPromptHeader = (h) => /^(提示词|生图提示词|prompt|prompts)$/i.test(h)
export function promptColumn(rows, column, header) {
  let index
  if (column !== undefined && column !== '') {
    if (/^[1-9]\d*$/.test(column)) index = Number(column) - 1
    else {
      index = rows[0].indexOf(column)
      header = true
    }
  } else {
    index = rows[0].findIndex(isPromptHeader)
    if (index < 0 && rows.every((row) => row.length === 1)) index = 0
  }
  if (!(index >= 0 && index < 256)) throw Error('请指定提示词所在列。')
  const skip = header ?? isPromptHeader(rows[0][index])
  const lines = rows.slice(skip ? 1 : 0).map((r, i) => {
    if (!r[index]) throw Error('数据第 ' + (i + 1) + ' 条缺少提示词，请核对所选列或补齐单元格。')
    return r[index]
  })
  if (!lines.length) throw Error('表头下方没有数据。')
  return lines.join('\n')
}
export function tableVariables(rows, template) {
  const [header, ...data] = rows
  if (!data.length) throw Error('请在变量名下方填写数据。')
  const names = templateNames(template)
  if (!names.length) throw Error('请先在提示词中写入 {{变量名}}。')
  return Object.fromEntries(
    names.map((name) => {
      const col = header.indexOf(name)
      if (col < 0 || col !== header.lastIndexOf(name))
        throw Error('表头需要一列「' + name + '」，请检查是否缺少或重名。')
      const values = data.map((r) => r[col] || '')
      if (
        values[0] &&
        values.slice(1).every((v) => !v) &&
        names.some((k) => k !== name && data.slice(1).some((r) => r[header.indexOf(k)]))
      )
        return [name, values.slice(0, 1)]
      const missing = values.findIndex((v) => !v)
      if (missing >= 0)
        throw Error('数据第 ' + (missing + 1) + ' 条缺少「' + name + '」，请补齐后再导入。')
      return [name, values]
    }),
  )
}
