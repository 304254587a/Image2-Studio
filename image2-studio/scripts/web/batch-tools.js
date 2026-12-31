import { refModes, planBatch, matchesFilter, intervalLabel, concurrencyValue } from './options.mjs'

export function intervalControls($, id) {
  const picker = $(id + 'Mode')
  const field = (name) => $(id + name)
  let enabled = true
  function sync(active = enabled) {
    enabled = active
    const random = picker.value === 'random'
    picker.disabled = !enabled
    for (const name of ['Min', 'Max', 'Seconds']) {
      const el = field(name)
      el.hidden = name === 'Seconds' ? random : !random
      el.disabled = !enabled || el.hidden
    }
    field('Dash').hidden = !random
  }
  picker.onchange = () => sync()
  function read() {
    const value = (k) => field(k).valueAsNumber
    return picker.value === 'random'
      ? { mode: 'random', min: value('Min'), max: value('Max') }
      : { mode: 'fixed', seconds: value('Seconds') }
  }
  function load(interval) {
    picker.value = interval.mode
    if (interval.mode === 'random') {
      field('Min').value = interval.min
      field('Max').value = interval.max
    } else field('Seconds').value = interval.seconds
    sync()
  }
  return { sync, read, load }
}

// Everything here stays in the browser. No prompt text is sent for a preview.
import { partSize, pageStart } from './options.mjs'
import { expandTemplate } from './templates.mjs'
import { readValues } from './template-ui.js'
export function editor($, getMode, spacing) {
  let key = '',
    expanded = '',
    plan
  function options() {
    const mode = getMode(),
      concurrency = concurrencyValue($('concurrency').value),
      interval = spacing.read()
    if (['shoes','separate','smart','combined','selling'].includes(mode)) return { mode, interval, concurrency }
    if (mode === 'repeat') return { mode, interval, concurrency, count: Number($('amount').value) }
    if (mode === 'lines')
      return {
        mode,
        interval,
        concurrency,
        copies: Number($('copies').value),
        dedupe: $('dedupe').checked,
      }
    return {}
  }
  function count() {
    const mode = getMode(),
      text = $('prompt').value
    const input = options()
    const templated = mode === 'lines' && (text.includes('{{') || text.includes('}}'))
    const vars = templated ? readValues($) : null
    const signature = JSON.stringify([mode, input, text, vars, $('planPage').value])
    if (signature === key) return mode === 'single' ? 1 : plan?.total || 0
    key = signature
    plan = null
    expanded = ''
    const info = $('templateMessage')
    info.hidden = !templated
    info.classList.remove('bad')
    info.textContent = ''
    $('lineOptions').hidden = mode !== 'lines'
    $('copies').disabled = mode !== 'lines'
    $('reviewPlan').hidden = true
    $('planList').replaceChildren()
    $('modeInfo').classList.remove('bad')
    if (mode === 'single') return 1
    $('concurrency').setAttribute('aria-invalid', String(!input.concurrency))
    $('concurrencyHint').textContent = !input.concurrency
      ? '请填写正整数，数值过大时请调小。'
      : input.concurrency === 1
        ? '可填写正整数，默认逐张生成。暂停后可调整，已保存的图片不会重画。'
        : '并发越高，内存占用越大，也越容易触发限流。'
    $('modeLabel').textContent = mode === 'repeat' ? '同一提示词生成多张' : '每个非空行独立生成'
    $('modeHelp').textContent =
      mode === 'repeat'
        ? '保留提示词中的换行，每 50 张自动分段，最多 5000 张。'
        : '导入 TXT 或粘贴文本。每 50 张自动分段，最多 5000 张。'
    if (!text.trim()) return 0
    try {
      expanded = templated ? expandTemplate(text, vars) : text
      plan = planBatch({ ...input, prompt: expanded })
      if (templated)
        info.textContent =
          '已展开 ' +
          plan.groups.length +
          ' 条提示词，共 ' +
          plan.total +
          ' 张。请在下方清单核对文字和配图。'
    } catch (e) {
      if (templated) {
        info.classList.add('bad')
        info.textContent = e.message
      }
      $('modeInfo').classList.add('bad')
      $('modeHelp').textContent = e.message
      return 0
    }
    $('modeLabel').textContent =
      mode === 'lines'
        ? plan.groups.length + ' 条 × 每条 ' + plan.per + ' 张，共 ' + plan.total + ' 张'
        : '同一提示词，共 ' + plan.total + ' 张'
    if (plan.concurrency > 1) {
      const actual = Math.min(plan.total, plan.concurrency)
      $('concurrencyHint').textContent =
        '本批最多同时请求 ' +
        actual +
        ' 张。' +
        (plan.concurrency > plan.total ? '并发数不增加总张数。' : '') +
        '高并发会增加内存占用和限流风险。'
    }
    const notes = []
    if (plan.blanks) notes.push('已跳过 ' + plan.blanks + ' 个空行')
    if (plan.duplicates)
      notes.push((plan.excluded ? '已排除 ' : '将保留 ') + plan.duplicates + ' 条重复行')
    if (notes.length) $('modeHelp').textContent = notes.join(' · ')
    $('reviewPlan').hidden = false
    $('planTitle').textContent =
      '预览生成清单 · ' + plan.total + ' 张 · 并发 ' + Math.min(plan.concurrency, plan.total)
    $('planTotal').textContent = plan.duplicates && !plan.excluded ? '含重复行' : '仅本地预览'
    $('planTotal').classList.toggle('warning', Boolean(plan.duplicates && !plan.excluded))
    if (plan.total > partSize)
      $('planTitle').textContent += ' · ' + Math.ceil(plan.total / partSize) + ' 段'
    const start = pageStart($, 'plan', plan.groups.length)
    for (let index = start; index < Math.min(start + partSize, plan.groups.length); index++) {
      const g = plan.groups[index]
      const row = document.createElement('div')
      const n = document.createElement('strong'),
        description = document.createElement('span')
      const number = (v) => String(v).padStart(3, '0')
      n.textContent = number(g.first) + (g.last > g.first ? '–' + number(g.last) : '')
      description.textContent =
        (g.line ? '第 ' + g.line + ' 行 · ' : '') +
        (g.duplicate_of ? '与第 ' + g.duplicate_of + ' 行重复 · ' : '') +
        g.text
      const mapping = document.createElement('small')
      mapping.className = 'refMapping'
      mapping.dataset.index = String(index)
      description.prepend(mapping)
      if (g.duplicate_of) row.className = 'duplicate'
      row.append(n, description)
      $('planList').append(row)
    }
    return plan.total
  }
  function confirmation() {
    if (!plan) return ''
    const timing =
      (plan.total > partSize
        ? '共 ' + Math.ceil(plan.total / partSize) + ' 段，每段最多 50 张，自动继续。\n'
        : '') +
      intervalLabel(plan.interval) +
      '。临时限流时将降低并发并自动等待。\n'
    if (getMode() !== 'lines') return timing
    return (
      timing +
      plan.groups.length +
      ' 条提示词 × 每条 ' +
      plan.per +
      ' 张。' +
      (plan.duplicates
        ? (plan.excluded ? '已排除' : '将保留') + plan.duplicates + ' 条重复行。'
        : '') +
      '\n'
    )
  }
  return { options, count, confirmation, invalidate: () => { key = '' }, plan: () => plan, expanded: () => expanded }
}

// Load small previews for visible rows only; keep one batch of object URLs.
export function resultTools($, request, refresh) {
  let batch,
    active = 'all',
    revision = 0,
    loading = 0,
    urls = new Map(),
    pending = []
  const container = $('batchRows')
  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries)
        if (e.isIntersecting) {
          const img = e.target
          observer.unobserve(img)
          pending.push(img)
        }
      pump()
    },
    { root: container, rootMargin: '56px' },
  )
  function pump() {
    while (loading < 2 && pending.length) {
      const img = pending.shift()
      if (!img.isConnected) continue
      const url = img.dataset.url,
        rev = revision
      if (urls.has(url)) {
        img.src = urls.get(url)
        continue
      }
      loading++
      request(url, undefined, { image: true })
        .then((blob) => {
          if (rev !== revision) return
          if (!urls.has(url)) urls.set(url, URL.createObjectURL(blob))
          if (urls.size > 150) {
            const oldest = urls.keys().next().value
            URL.revokeObjectURL(urls.get(oldest))
            urls.delete(oldest)
          }
          img.src = urls.get(url)
        })
        .catch(() => {
          img.hidden = true
        })
        .finally(() => {
          loading--
          pump()
        })
    }
  }
  function reset(id) {
    observer.disconnect()
    pending = []
    if (id === batch) return
    revision++
    for (const url of urls.values()) URL.revokeObjectURL(url)
    urls.clear()
    active = 'all'
    batch = id
    container.scrollTop = 0
  }
  for (const btn of document.querySelectorAll('[data-filter]'))
    btn.onclick = () => {
      active = btn.dataset.filter
      container.scrollTop = 0
      refresh()
    }
  $('itemPage').onchange = () => {
    container.scrollTop = 0
    refresh()
  }
  function filter(x) {
    reset(x.id)
    const matches = []
    for (const btn of document.querySelectorAll('[data-filter]')) {
      const k = btn.dataset.filter
      const subset = x.items.filter((i) => matchesFilter(i, k))
      btn.textContent = btn.dataset.title + ' ' + subset.length
      btn.setAttribute('aria-pressed', String(active === k))
      if (k === active) matches.push(...subset)
    }
    const percent = Math.floor((100 * x.completed) / x.total)
    $('batchPercent').textContent = percent + '%'
    const stats = [
      '待生成 ' + x.waiting + ' 张',
      (x.mode==='selling'?'对话并发 ':'并发 ') + x.in_flight + '/' + x.concurrency,
      '峰值 ' + x.peak_in_flight,
    ]
    const timed = x.items.filter((i) => i.status === 'succeeded' && i.elapsed_ms > 0)
    if (timed.length && x.mode!=='selling') {
      const avg = timed.reduce((n, i) => n + i.elapsed_ms, 0) / timed.length
      stats.push('已保存图片平均 ' + (avg / 1000).toFixed(1) + ' 秒 / 张')
    }
    if (x.reference_count)
      stats.push(
        (x.mode==='selling'?'共同参考图':refModes[x.reference_mode]||'参考图') +
          ' ' +
          x.reference_count +
          ' 张',
      )
    stats.push(intervalLabel(x.interval))
    if (x.rate_limit_count)
      stats.push(
        '限流 ' +
          x.rate_limit_count +
          ' 次' +
          (x.requested_concurrency > x.concurrency
            ? '，并发 ' + x.requested_concurrency + ' → ' + x.concurrency
            : ''),
      )
    if (x.parts > 1) stats.unshift('第 ' + x.part + ' / ' + x.parts + ' 段')
    if (x.preparing_reference) stats.push('正在处理第 ' + x.preparing_reference + ' 张的参考图')
    if (x.reference_errors) stats.push(x.reference_errors + ' 张参考图异常，未调用生图')
    $('runStats').textContent = stats.join(' · ')
    const start = pageStart($, 'item', matches.length)
    return matches.slice(start, start + partSize)
  }
  function rowMeta(x, i, row, label) {
    const id = String(i.index).padStart(3, '0')
    if (i.status === 'succeeded') {
      const img = document.createElement('img')
      img.alt = ''
      img.className = 'thumb'
      img.dataset.url = '/v1/batches/' + x.id + '/thumb/' + i.index
      if (urls.has(img.dataset.url)) img.src = urls.get(img.dataset.url)
      else observer.observe(img)
      label.prepend(img)
    }
    const line = i.prompt_group
      ? '第 ' + i.prompt_group + ' 组' + (i.group_reference ? ' · 组内图 ' + i.group_reference : ' · 共同参考')
      : i.shoe_set
      ? '款 ' + i.product + ' · 套 ' + i.shoe_set + ' · ' + i.target_size
      : i.line ? '第 ' + i.line + ' 行' : ''
    const part = i.group_size > 1 ? '第 ' + i.copy + '/' + i.group_size + ' 张' : ''
    const duration = i.elapsed_ms > 0 ? (i.elapsed_ms / 1000).toFixed(1) + ' 秒' : ''
    const detail = [
      i.reference_indices
        ? '参考图 #' + i.reference_indices.join('、#')
        : i.reference_index
          ? '参考图 #' + i.reference_index
          : '',
      line,
      part,
      i.guide && '沿用第 ' + i.guide + ' 张',
      i.trimmed && '已裁边 ' + i.trimmed + ' 张',
      duration,
    ]
      .filter(Boolean)
      .join(' · ')
    row.setAttribute('aria-label', '任务 ' + id + ' ' + detail)
    if (detail) {
      const note = document.createElement('small')
      note.textContent = detail
      row.children[1].append(note)
    }
  }
  return { filter, reset, rowMeta }
}
