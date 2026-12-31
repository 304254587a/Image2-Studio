import { templateNames, validName } from './templates.mjs'
export function readValues($) {
  return Object.fromEntries(
    [...$('variableList').querySelectorAll('textarea')].map((field) => [
      field.dataset.variable,
      field.value.trim().split(/\r\n?|\n/),
    ]),
  )
}
export function setupTemplates($, queue, edited, notify) {
  const prompt = $('prompt'),
    panel = $('templatePanel'),
    list = $('variableList'),
    select = $('savedTemplates')
  const key = 'image2-studio.templates.v1'
  const cache = new Map()
  let signature = ''
  function sync() {
    const names = templateNames(prompt.value)
    const next = JSON.stringify(names)
    const active = names.length > 0 || prompt.value.includes('{{') || prompt.value.includes('}}')
    $('templateStatus').textContent = names.length
      ? names.length + ' 个变量 · 按行替换'
      : '用 {{变量名}} 批量替换'
    if (active && queue.mode() !== 'lines') queue.setMode('lines')
    if (next === signature) return
    signature = next
    for (const el of list.querySelectorAll('textarea')) cache.set(el.dataset.variable, el.value)
    list.replaceChildren()
    if (active) {
      panel.open = true
      $('reviewPlan').open = true
    }
    for (const name of names) {
      const label = document.createElement('label'),
        field = document.createElement('textarea')
      label.append(name)
      field.rows = 3
      field.dataset.variable = name
      field.value = cache.get(name) || ''
      field.spellcheck = false
      field.placeholder = '每行填一个值'
      field.setAttribute('aria-label', '变量 ' + name)
      label.append(field)
      list.append(label)
    }
  }
  list.oninput = () => {
    $('reviewPlan').open = true
    edited()
  }
  function change(text, vars) {
    cache.clear()
    list.replaceChildren()
    for (const [name, value] of Object.entries(vars)) cache.set(name, value.join('\n'))
    signature = ''
    prompt.value = text
    sync()
    edited()
  }
  function activate(text, vars) {
    if (
      (prompt.value.trim() || list.children.length) &&
      !confirm('替换编辑区的提示词和变量？已选参考图会保留，请重新核对配图。')
    )
      return false
    change(text, vars)
    return true
  }
  $('insertVariable').onclick = () => {
    const field = $('variableName'),
      name = field.value.trim()
    if (!validName(name)) {
      notify('变量名请使用 1–40 个文字、数字、下划线或短横线。')
      field.focus()
      return
    }
    prompt.setRangeText('{{' + name + '}}', prompt.selectionStart, prompt.selectionEnd, 'end')
    field.value = ''
    sync()
    edited()
    prompt.focus()
  }
  $('variableName').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      $('insertVariable').click()
    }
  }
  $('templateExample').onclick = () =>
    activate('一只{{主体}}在{{场景}}，{{风格}}，柔和的晨光', {
      主体: ['小猫', '小狗', '小兔'],
      场景: ['窗台', '海边', '森林'],
      风格: ['水彩插画'],
    })
  function saved() {
    try {
      const items = JSON.parse(localStorage.getItem(key) || '[]')
      return Array.isArray(items)
        ? items.filter(
            (r) =>
              typeof r?.title === 'string' &&
              typeof r.text === 'string' &&
              r.vars &&
              Object.values(r.vars).every(
                (v) => Array.isArray(v) && v.every((s) => typeof s === 'string'),
              ),
          )
        : []
    } catch {
      return []
    }
  }
  function update(title = '') {
    select.replaceChildren(
      new Option('选择本机模板', ''),
      ...saved().map((r) => new Option(r.title, r.title)),
    )
    select.value = title
    $('loadTemplate').disabled = $('deleteTemplate').disabled = !select.value
  }
  function persist(items, title) {
    try {
      localStorage.setItem(key, JSON.stringify(items))
      update(title)
      notify(title ? '已保存至当前浏览器。' : '已移除该模板。', true)
    } catch {
      notify('浏览器无法保存模板，请检查本机存储权限或可用空间。')
    }
  }
  select.onchange = () => update(select.value)
  $('saveTemplate').onclick = () => {
    if (!prompt.value.trim()) {
      notify('请先填写提示词。')
      return
    }
    const title = window.prompt('为模板命名（仅保存到当前浏览器）', select.value)?.trim()
    if (!title) return
    const items = saved()
    if (items.some((r) => r.title === title) && !confirm('覆盖已有同名模板？')) return
    persist(
      [
        { title, text: prompt.value, vars: readValues($) },
        ...items.filter((r) => r.title !== title),
      ],
      title,
    )
  }
  $('loadTemplate').onclick = () => {
    const item = saved().find((r) => r.title === select.value)
    if (item) activate(item.text, item.vars)
  }
  $('deleteTemplate').onclick = () => {
    if (select.value && confirm('删除本机保存的「' + select.value + '」？'))
      persist(
        saved().filter((r) => r.title !== select.value),
        '',
      )
  }
  update()
  return {
    sync,
    change,
    clear() {
      cache.clear()
      list.replaceChildren()
      signature = ''
      panel.open = false
    },
  }
}

import {
  tableRows,
  tableVariables,
  promptColumn,
  isPromptHeader,
  expandTemplate,
} from './templates.mjs'
import { decodePrompt, planBatch, textByteLimit } from './options.mjs'
export function setupImport($, queue, templates, notify) {
  const dialog = $('tableDialog'),
    area = $('tableData'),
    format = $('tableFormat'),
    mode = $('tableMode'),
    header = $('tableHeader'),
    column = $('tableColumn'),
    apply = $('applyTable'),
    status = $('tableStatus')
  let pending,
    stamp = 0
  function preview(reset = false) {
    pending = null
    apply.disabled = true
    $('tablePreview').replaceChildren()
    status.classList.remove('bad')
    const variables = mode.value === 'variables'
    $('tableOptions').hidden = variables || format.value === 'blocks'
    $('tablePatternBox').hidden = !variables
    try {
      const rows = tableRows(area.value, format.value)
      const width = Math.max(...rows.map((r) => r.length))
      const old = column.value
      const named = rows[0].findIndex(isPromptHeader)
      if (reset) header.checked = named >= 0
      column.replaceChildren(
        ...Array.from(
          { length: width },
          (_, i) =>
            new Option(
              '第 ' +
                (i + 1) +
                ' 列' +
                (header.checked ? ' · ' + (rows[0][i] || '').slice(0, 20) : ''),
              String(i + 1),
            ),
        ),
      )
      column.value = reset || !old || Number(old) > width ? String(Math.max(0, named) + 1) : old
      const pattern = $('tablePattern').value.trim()
      const vars = variables ? tableVariables(rows, pattern) : {}
      const source = variables
        ? pattern
        : promptColumn(rows, column.value, format.value === 'blocks' ? false : header.checked)
      const expanded = variables ? expandTemplate(source, vars) : source
      const plan = planBatch({
        mode: 'lines',
        prompt: expanded,
        copies: Number($('copies').value),
        dedupe: $('dedupe').checked,
      })
      for (const g of plan.groups.slice(0, 5)) {
        const li = document.createElement('li')
        li.textContent = g.text
        $('tablePreview').append(li)
      }
      status.textContent =
        '预览前 ' +
        Math.min(plan.groups.length, 5) +
        ' 条 · 共 ' +
        plan.groups.length +
        ' 条，生成 ' +
        plan.total +
        ' 张' +
        (plan.excluded ? '，已去重 ' + plan.excluded + ' 条' : '')
      apply.disabled = false
      pending = { source, vars }
    } catch (e) {
      status.textContent = e.message
      status.classList.toggle('bad', !!area.value.trim())
    }
  }
  $('openTable').onclick = () => {
    stamp++
    area.value = ''
    format.value = 'tsv'
    const text = $('prompt').value
    mode.value = templateNames(text).length ? 'variables' : 'prompt'
    $('tablePattern').value = templateNames(text).length ? text : ''
    column.replaceChildren()
    preview(true)
    dialog.showModal()
    area.focus()
  }
  $('closeTable').onclick = () => dialog.close()
  dialog.onclose = () => {
    stamp++
    pending = null
    area.value = ''
    $('tablePattern').value = ''
    $('tablePreview').replaceChildren()
  }
  $('tableSource').onchange = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const id = ++stamp
    apply.disabled = true
    pending = null
    try {
      if (!/\.(tsv|csv)$/i.test(file.name) || file.size > textByteLimit)
        throw Error('请使用 1 MiB 以内的 UTF-8 CSV 或 TSV 文件。')
      const text = decodePrompt(await file.arrayBuffer(), true)
      if (stamp !== id) return
      area.value = text
      format.value = /\.csv$/i.test(file.name) ? 'csv' : 'tsv'
      preview(true)
    } catch (e) {
      if (id === stamp) {
        area.value = ''
        $('tablePreview').replaceChildren()
        status.textContent = e.message
        status.classList.add('bad')
      }
    }
  }
  area.oninput = () => {
    stamp++
    preview(true)
  }
  format.onchange = () => {
    if (format.value === 'blocks') mode.value = 'prompt'
    preview(true)
  }
  mode.onchange = () => {
    if (mode.value === 'variables' && format.value === 'blocks') format.value = 'tsv'
    preview(true)
  }
  for (const el of [header, column]) el.onchange = () => preview()
  $('tablePattern').oninput = () => preview()
  $('tableDemo').onclick = () => {
    stamp++
    mode.value = 'variables'
    format.value = 'tsv'
    $('tablePattern').value = '{{主体}}在{{场景}}，水彩插画，柔和的晨光'
    area.value = '主体\t场景\n小鹿\t林间\n小猫\t窗台\n小兔\t草地'
    preview(true)
  }
  apply.onclick = () => {
    if (!pending) return
    if (
      $('prompt').value.trim() &&
      !confirm('用导入内容替换当前提示词和变量？参考图将保留，请核对清单。')
    )
      return
    queue.setMode('lines')
    templates.change(pending.source, pending.vars)
    $('reviewPlan').open = true
    dialog.close()
    notify('已导入，请核对下方清单。尚未提交生成。', true)
  }
}
