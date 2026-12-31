import {
  checkFiles,
  lazySet,
  pageStart,
  partSize,
  singleFileLimit,
  checkMapping,
  groupCounts,
  groupRanges,
  refModes,
  referenceFormat,
  refOptimize,
  checkPixels,
} from './options.mjs'

import { sortReferences, compareReferenceNames, describeOrder } from './reference-order.mjs'

export function createReferences($, queue, refresh) {
  const panel = $('refPanel'),
    picker = $('referenceFiles'),
    menu = $('referenceMode')
  const folderPicker = $('referenceDir')
  let folderInfo = null,
    rows = [],
    stamp = 0,
    loading = false,
    invalid = '',
    revision = 0
  const selected = () => rows.filter(Boolean)
  const mode = () => (rows.length || menu.value !== 'shared' ? menu.value : undefined)
  const direct = () => menu.value === 'line' && queue.mode() === 'lines'
  const grouped = () => menu.value === 'group'
  const assigned = () => direct() || grouped()
  let sets,
    counts,
    groupError = '',
    dragging = null
  const needed = () => (grouped() ? sets?.at(-1)?.at(-1) : queue.plan()?.groups.length)
  const sizes = $('groupCounts')
  sizes.oninput = () => {
    revision++
    $('reviewPlan').open = true
    refresh()
  }
  sizes.onkeydown = (e) => {
    if (e.key === 'Enter') e.preventDefault()
  }
  // Only accept an internal swap if dragstart came from this editor.
  function dropSlot(el, index, until = index, source = !!rows[index]) {
    el.dataset.slot = index
    if (source) {
      el.draggable = true
      el.ondragstart = (e) => {
        if (loading) {
          e.preventDefault()
          return
        }
        dragging = { index, revision }
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-studio-slot', String(index))
        el.classList.add('moving')
      }
      el.ondragend = () => {
        dragging = null
        el.classList.remove('moving')
        panel.classList.remove('drop')
      }
    }
    el.ondragover = (e) => {
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = dragging ? 'move' : 'copy'
      el.classList.add('over')
    }
    el.ondragleave = (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove('over')
    }
    el.ondrop = (e) => {
      e.preventDefault()
      e.stopPropagation()
      el.classList.remove('over')
      panel.classList.remove('drop')
      const from = dragging
      dragging = null
      if (from) {
        if (from.revision === revision) swap(index, from.index)
        return
      }
      const files = [...e.dataTransfer.files]
      if (!files.length) return
      if (files.length > until - index + 1) {
        invalid = '此处最多可放 ' + (until - index + 1) + ' 张，请将多张图拖到上方参考图区。'
        draw()
        return
      }
      add(files, index)
    }
  }
  function groupPreview(el, g, n) {
    el.classList.add('groupMapping')
    if (!sets) {
      el.textContent = '请先核对分组张数。'
      return
    }
    const ids = sets[n]
    const filled = ids.filter((id) => rows[id - 1]).length
    const label = document.createElement('b')
    label.textContent = '第 ' + (n + 1) + ' 组 · ' + filled + ' / ' + ids.length + ' 张'
    el.append(label)
    for (const id of ids) {
      const slot = id - 1,
        ref = rows[slot]
      const tile = document.createElement('label')
      tile.className = 'slotCard'
      if (ref && !ref.bad) {
        const img = document.createElement('img')
        img.src = ref.url
        img.loading = 'lazy'
        img.draggable = false
        img.alt = ''
        tile.append(img)
      }
      const caption = document.createElement('span')
      caption.textContent = ref ? '#' + id + ' ' + ref.file.name : '＋ 放图 ' + id
      tile.title = ref ? ref.file.name + ' · 点击替换或拖动交换' : '点击选图或把图片拖到这里'
      const file = document.createElement('input')
      file.type = 'file'
      file.accept = picker.accept
      file.disabled = loading
      file.setAttribute('aria-label', '第 ' + (n + 1) + ' 组参考图 ' + id)
      file.onchange = () => add([...file.files], slot)
      tile.append(caption, file)
      dropSlot(tile, slot, ids.at(-1) - 1)
      el.append(tile)
    }
  }
  function erase() {
    stamp++
    for (const row of selected()) URL.revokeObjectURL(row.url)
    rows = []
    loading = false
    invalid = ''
    menu.value = 'shared'
    sizes.value = ''
    picker.value = ''
    folderPicker.value = ''
    folderInfo = null
    draw()
  }
  const numeric = (a, b) => compareReferenceNames(a.file.name, b.file.name)
  function swap(n, k) {
    if (loading || n === k || !rows[k]) return
    ;[rows[n], rows[k]] = [rows[k], rows[n]]
    while (rows.length && !rows.at(-1)) rows.pop()
    invalid = ''
    draw()
  }
  function folderControls(plan) {
    $('directoryTools').hidden = queue.mode() === 'single'
    $('groupTools').hidden = !grouped()
    sizes.disabled = loading || !grouped()
    sizes.placeholder = plan?.groups.length > 1 ? '默认每组 2 张' : '自动使用全部'
    $('groupHelp').textContent =
      (plan?.groups.length === 1 ? '留空时使用全部参考图。' : '默认每组 2 张。') +
      '每组 1–8 张，可统一填 2，或填 2,3 分别配两张、三张。'
    $('dragNote').textContent = assigned()
      ? '拖入图片添加，拖动缩略图交换位置，也可把图片直接拖到下方清单。'
      : '拖入图片添加，拖动缩略图交换位置。逐行配图可自动切换到逐行生成。'
    $('folderHint').textContent = grouped()
      ? '文件名按数字排序，依次分组'
      : rows.length
        ? '替换当前配图，按文件名数字逐行匹配'
        : '只取顶层图片，按 1、2、10 逐行配图'
    $('orderTools').hidden = !assigned() || !rows.length
    const total = needed()
    const surplus = total ? rows.slice(total).filter(Boolean).length : 0
    $('trimRefs').hidden = !surplus
    $('trimRefs').textContent = '移除多余的 ' + surplus + ' 张'
    $('sortRefs').disabled = loading || rows.length < 2
    $('trimRefs').disabled = loading
    folderPicker.disabled = loading
    const summary = $('folderSummary')
    summary.hidden = !folderInfo || !assigned()
    if (summary.hidden) return
    const files = selected()
    const { unnumbered, repeated } = describeOrder(files.map((r) => r.file.name))
    const sorted = files.every((r, i) => rows[i] === r && (!i || numeric(files[i - 1], r) <= 0))
    const notes = [folderInfo.name, files.length + ' 张图', sorted ? '数字顺序' : '手动顺序']
    if (unnumbered) notes.push(unnumbered + ' 张无数字')
    if (repeated) notes.push('有相同编号，请核对文件名')
    if (folderInfo.skipped) notes.push('已略过 ' + folderInfo.skipped + ' 个其他文件')
    summary.textContent = notes.join(' · ')
  }
  function draw() {
    revision++
    const list = $('refList')
    list.replaceChildren()
    const count = selected().length
    menu.options[0].textContent =
      count > 1 ? '整批共用 · 每条都使用这 ' + count + ' 张图' : '整批共用 · 多条提示词共用同一张图'
    $('refCount').textContent = count ? ' · ' + count + ' 张' : ''
    $('refClear').hidden = !count && !invalid && !loading && menu.value === 'shared'
    menu.disabled = picker.disabled = loading
    const start = pageStart($, 'ref', rows.length, 24)
    for (let n = start; n < Math.min(start + 24, rows.length); n++) {
      const row = rows[n]
      if (!row) continue
      const tile = document.createElement('div'),
        img = document.createElement('img'),
        label = document.createElement('span'),
        tools = document.createElement('div')
      img.onerror = () => {
        if (img.isConnected) {
          label.textContent = '#' + (n + 1) + ' · 请检查'
          label.className = 'badImage'
        }
      }
      if (!row.bad) img.src = row.url
      img.draggable = false
      dropSlot(tile, n)
      img.alt = '参考图 ' + (n + 1)
      img.loading = 'lazy'
      label.textContent = '#' + (n + 1) + (row.optimize ? ' · 将优化' : '')
      if (row.bad) {
        label.className = 'badImage'
        label.textContent = '#' + (n + 1) + ' · 请换图'
      }
      tile.title = row.file.name + ' · ' + row.dimensions
      for (const [title, symbol, step] of [
        ['前移', '←', -1],
        ['后移', '→', 1],
        ['移除', '×', 0],
      ]) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = symbol
        button.title = title + '参考图 ' + (n + 1)
        button.setAttribute('aria-label', button.title)
        button.disabled = loading || n + step < 0 || n + step >= rows.length
        button.onclick = () => {
          if (loading) return
          if (step) [rows[n], rows[n + step]] = [rows[n + step], rows[n]]
          else {
            URL.revokeObjectURL(row.url)
            if (assigned()) rows[n] = null
            else rows.splice(n, 1)
          }
          while (rows.length && !rows.at(-1)) rows.pop()
          invalid = ''
          draw()
        }
        tools.append(button)
      }
      tile.append(img, label)
      if (folderInfo || grouped()) {
        const name = document.createElement('small')
        name.className = 'refName'
        name.textContent = row.file.name
        tile.append(name)
      }
      tile.append(tools)
      list.append(tile)
    }
    refresh()
  }
  function chooseInRow(el, g, n, ref) {
    const select = document.createElement('select')
    select.className = 'folderSelect'
    select.disabled = loading
    select.setAttribute('aria-label', '第 ' + g.line + ' 行对应图片')
    if (!ref) {
      const blank = new Option('缺图，请选择', '', true, true)
      blank.disabled = true
      select.add(blank)
    }
    const choices = rows
      .map((row, k) => ({ row, k }))
      .filter((x) => x?.row)
      .sort((a, b) => numeric(a.row, b.row))
    for (const { row, k } of choices) {
      const option = new Option(row.file.name, String(k), k === n, k === n)
      option.title = '当前第 ' + (k + 1) + ' 张'
      select.add(option)
    }
    select.title = ref ? ref.file.name + ' · 选择其他图片可交换对应关系' : '选择已导入的图片'
    select.onchange = () => swap(n, Number(select.value))
    el.append(select)
  }
  function mapPreview(plan) {
    if (!plan) return
    for (const el of $('planList').querySelectorAll('.refMapping')) {
      const n = Number(el.dataset.index)
      const g = plan.groups[n]
      if (!g) continue
      const key = revision + '-' + menu.value
      if (el.dataset.preview === key) continue
      el.dataset.preview = key
      el.replaceChildren()
      el.classList.remove('groupMapping')
      delete el.dataset.slot
      el.draggable = false
      el.ondrop = el.ondragstart = el.ondragend = el.ondragover = el.ondragleave = null
      if (grouped()) {
        groupPreview(el, g, n)
        continue
      }
      if (direct()) dropSlot(el, n)
      const ref = direct() ? rows[n] : rows[0]
      if (direct() || (mode() === 'shared' && rows.length === 1)) {
        if (ref && !ref.bad) {
          const img = document.createElement('img')
          img.src = ref.url
          img.alt = ''
          img.draggable = false
          img.loading = 'lazy'
          el.append(img)
        }
        const text = document.createElement('span')
        text.textContent = ref
          ? (direct() ? '图 #' + (n + 1) : '共用 #1') + ' · ' + ref.file.name
          : '第 ' + g.line + ' 行缺图'
        if (direct() && rows.length > partSize) {
          text.title = text.textContent
          el.append(text)
          const field = document.createElement('input')
          field.type = 'number'
          field.min = 1
          field.max = rows.length
          field.className = 'moveTo'
          field.placeholder = '换序'
          field.setAttribute('aria-label', '第 ' + g.line + ' 行交换图片序号')
          field.title = '输入要交换的图片序号，离开输入框后生效'
          field.disabled = loading
          field.onkeydown = (e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              field.blur()
            }
          }
          field.onchange = () => {
            const k = Number(field.value) - 1
            field.value = ''
            if (!Number.isInteger(k) || !rows[k]) return
            swap(n, k)
          }
          el.append(field)
        } else if (folderInfo && direct() && rows.length) chooseInRow(el, g, n, ref)
        else el.append(text)
        if (direct()) {
          const label = document.createElement('label'),
            input = document.createElement('input')
          label.className = 'file'
          label.textContent = ref ? '换图' : '选图'
          input.type = 'file'
          input.accept = picker.accept
          input.disabled = loading
          input.setAttribute('aria-label', '第 ' + g.line + ' 行' + label.textContent)
          input.onchange = () => add([...input.files], n)
          label.append(input)
          el.append(label)
        }
      } else if (mode() === 'output')
        el.textContent = '参考图 #' + g.first + (g.last > g.first ? '–#' + g.last : '')
      else if (rows.length) el.textContent = '共用 ' + rows.length + ' 张参考图'
    }
  }
  function locateGap(plan) {
    const jump = $('findMissing')
    const index =
      !plan || loading
        ? -1
        : direct()
          ? plan.groups.findIndex((_, i) => !rows[i])
          : sets
            ? sets.findIndex((ids) => ids.some((id) => !rows[id - 1]))
            : -1
    jump.hidden = index < 0
    if (index < 0) return
    const slot = direct() ? index : sets[index].find((id) => !rows[id - 1]) - 1
    jump.textContent =
      '定位第 ' +
      (grouped() ? String(index + 1) + ' 组' : String(plan.groups[index].line) + ' 行') +
      ' 缺图'
    jump.onclick = () => {
      $('reviewPlan').open = true
      $('planPage').value = String(Math.floor(index / partSize))
      refresh()
      const target = $('planList').querySelector('[data-slot="' + slot + '"]')
      if (target) {
        target.tabIndex = -1
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'center' })
      }
    }
  }
  function validate() {
    const batch = queue.mode() !== 'single'
    $('refAssign').hidden = false
    $('refLine').disabled = false
    menu.querySelector('[value="output"]').disabled = !batch
    if ((!batch && menu.value !== 'shared') || (menu.value === 'line' && !direct())) {
      menu.value = 'shared'
      rows = selected()
      draw()
      return !invalid && !loading && rows.length <= 8
    }
    const hint = $('refHint')
    const plan = batch ? queue.plan() : undefined
    counts = sets = undefined
    groupError = ''
    if (grouped() && plan) {
      try {
        counts = groupCounts(sizes.value, plan.groups.length, rows.length)
        sets = groupRanges(counts, plan.groups.length)
      } catch (e) {
        groupError = e.message
      }
    }
    folderControls(plan)
    mapPreview(plan)
    locateGap(plan)
    const files = selected()
    try {
      if (invalid) throw Error(invalid)
      if (loading) throw Error('正在检查参考图…')
      if (groupError) throw Error(groupError)
      if (grouped() && plan) {
        const missing = sets.findIndex((ids) => ids.some((id) => !rows[id - 1]))
        if (rows.length > needed())
          throw Error('需要 ' + needed() + ' 张图，清单外还有图片，请调整分组或移除多余图片。')
        if (missing >= 0)
          throw Error(
            '已配 ' +
              files.length +
              ' / ' +
              needed() +
              ' 张，第 ' +
              (missing + 1) +
              ' 组缺图。请拖入或点击下方空位。',
          )
      }
      if (direct() && plan) {
        const missing = plan.groups.filter((_, i) => !rows[i]).map((g) => g.line)
        if (rows.length > plan.groups.length)
          throw Error(
            '共 ' +
              plan.groups.length +
              ' 条提示词。先在下方预览并换好图片，再移除清单以外的图片。',
          )
        if (missing.length)
          throw Error(
            '已配 ' +
              files.length +
              ' / ' +
              plan.groups.length +
              ' 条。第 ' +
              missing.slice(0, 6).join('、') +
              (missing.length > 6 ? ' 等' : '') +
              ' 行缺图。请在下方清单选图，或按顺序批量添加。',
          )
      }
      if (!batch && files.reduce((s, r) => s + r.file.size, 0) > 32 * 1024 * 1024)
        throw Error('单图请求附件上限 32 MiB，大文件请使用批量模式。')
      if (!batch || plan || menu.value === 'shared')
        checkMapping(mode(), files.length, plan, counts)
      hint.classList.remove('bad')
      const help = {
        shared: batch
          ? files.length === 1
            ? '所有提示词都用这张图。'
            : '每条提示词都使用全部参考图。'
          : '在提示词中说明希望保留或改变的细节。',
        line:
          rows.length > partSize
            ? '输入目标图片序号即可交换配图。按需校验，异常图单独标记，不影响其他任务。'
            : folderInfo
              ? '在下方清单选择文件名可交换配图，点“换图”可从电脑另选。'
              : '每条提示词配一张图。同一条生成多张时沿用该图。',
        group:
          (sets ? sets.length + ' 组 · ' : '') +
          '每组图片会一起用于对应提示词。同一条生成多张时沿用本组。',
        output: '参考图 #1 对应成品 001，依此类推。',
      }
      hint.textContent = files.length
        ? help[menu.value] +
          (files.some((r) => r.bad)
            ? ' 空文件或单张超过 128 MiB，请换图，否则将跳过对应项。'
            : '') +
          (files.some((r) => r.optimize) ? ' 大图自动缩放或压缩为副本，原文件不变。' : '') +
          ' 每次生成随请求发送对应附件。'
        : direct()
          ? '每行一条提示词，在清单中分别选图。'
          : grouped()
            ? '请先填写提示词并添加参考图。'
            : batch
              ? '可选。按需处理 PNG、JPEG、WebP，单张最多 128 MiB。'
              : '可选。单图请求可选 8 张，合计最多 32 MiB。'
      return true
    } catch (e) {
      hint.classList.toggle('bad', !loading)
      hint.textContent = e.message + (invalid ? ' 可重新添加或清空。' : '')
      return false
    }
  }
  async function add(files, slot, directory = null) {
    if (loading || !files.length) return
    const id = ++stamp
    const before = menu.value
    invalid = ''
    loading = true
    draw()
    try {
      const next = directory ? [] : rows.slice()
      const all = next
        .filter((r, i) => r && (slot == null || i < slot || i >= slot + files.length))
        .map((r) => r.file)
        .concat(files)
      const deferred = queue.mode() !== 'single' && (!!directory || assigned() || lazySet(all))
      checkFiles(all, deferred)
      let cursor = 0
      for (const [offset, file] of files.entries()) {
        while (next[cursor]) cursor++
        const n = slot == null ? cursor : slot + offset
        if (deferred) {
          next[n] = {
            file,
            dimensions: '生成前按需检查',
            optimize: refOptimize(file.size, 0),
            bad: !file.size || file.size > singleFileLimit,
          }
          continue
        }
        referenceFormat(new Uint8Array(await file.arrayBuffer()), n + 1)
        const img = await createImageBitmap(file).catch(() => null)
        if (!img) throw Error('参考图 ' + (n + 1) + ' 无法解码，请重新保存图片。')
        const { width, height } = img
        img.close()
        if (id !== stamp) return
        checkPixels(width, height, n + 1)
        next[n] = {
          file,
          dimensions: width + ' × ' + height,
          optimize: refOptimize(file.size, width * height),
        }
      }
      if (id !== stamp || menu.value !== before) return
      if (directory) {
        if (queue.mode() === 'single') return
        if (!grouped() && queue.mode() !== 'lines') queue.setMode('lines')
        $('refPage').selectedIndex = 0
        $('planPage').selectedIndex = 0
        for (const row of selected()) URL.revokeObjectURL(row.url)
        folderInfo = directory
        if (!grouped()) menu.value = 'line'
      }
      if (slot != null)
        for (let n = slot; n < slot + files.length; n++)
          if (rows[n]) URL.revokeObjectURL(rows[n].url)
      rows = Array.from(next, (r) =>
        r ? { ...r, url: r.url || URL.createObjectURL(r.file) } : null,
      )
      if (assigned()) $('reviewPlan').open = true
    } catch (e) {
      if (id === stamp) invalid = e.message
    } finally {
      if (id === stamp) {
        loading = false
        draw()
      }
    }
  }
  $('refPage').onchange = () => {
    $('refList').scrollTop = 0
    draw()
  }
  $('planPage').onchange = () => {
    $('planList').scrollTop = 0
    refresh()
  }
  folderPicker.onchange = () => {
    const all = [...folderPicker.files]
    folderPicker.value = ''
    if (!all.length || loading || queue.mode() === 'single') return
    try {
      const root = all[0].webkitRelativePath.split('/')[0]
      const files = sortReferences(
        all.filter((file) => {
          const path = file.webkitRelativePath.split('/')
          return path.length === 2 && path[0] === root && path[1] === file.name
        }),
      )
      add(files, undefined, { name: root, skipped: all.length - files.length })
    } catch (e) {
      invalid = e.message
      draw()
    }
  }
  $('sortRefs').onclick = () => {
    if (loading || !assigned()) return
    rows = selected().sort(numeric)
    invalid = ''
    $('reviewPlan').open = true
    draw()
  }
  $('trimRefs').onclick = () => {
    const count = needed()
    if (loading || !assigned() || !count) return
    for (const row of rows.splice(count)) if (row) URL.revokeObjectURL(row.url)
    invalid = ''
    draw()
  }
  picker.onchange = () => {
    const files = [...picker.files]
    picker.value = ''
    add(files)
  }
  panel.ondragover = (e) => {
    e.preventDefault()
    panel.classList.add('drop')
  }
  panel.ondragleave = () => panel.classList.remove('drop')
  panel.ondrop = (e) => {
    e.preventDefault()
    panel.classList.remove('drop')
    if (!dragging) add([...e.dataTransfer.files])
  }
  $('refClear').onclick = erase
  menu.onchange = () => {
    if (menu.value === 'line' || (grouped() && queue.mode() === 'single')) {
      queue.setMode('lines')
      $('filename').textContent = '每行一条，跳过空行'
    }
    invalid = ''
    rows = selected()
    if (assigned()) $('reviewPlan').open = true
    draw()
  }
  return {
    erase,
    validate,
    snapshot: () => ({
      files: selected().map((r) => r.file),
      sources: selected().map((r) => r.url),
      mode: mode(),
      counts,
      note: rows.length
        ? (lazySet(selected().map((r) => r.file))
            ? '先逐张加密暂存到本机，等任务进度出现再关页面。异常图片会单独跳过。\n'
            : '') +
          refModes[mode()] +
          ' ' +
          rows.length +
          ' 张，按当前顺序随对应请求发送。\n'
        : '',
    }),
  }
}
