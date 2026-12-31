import { separateEditor } from './separate-ui.js'
import { shoeEditor } from './shoe-ui.js'
import { submitWithFiles } from './submit-files.mjs'
import { createReferences } from './reference-ui.js'
import { withReferences } from './options.mjs'
import { createQueue } from './queue.js'
import { setupTemplates, setupImport } from './template-ui.js'
import { preferredModel, preferredQuality, optionsFor, textByteLimit, decodePrompt } from './options.mjs'

const $ = (id) => document.getElementById(id)
const labels = { codex: 'ChatGPT · Codex', key: 'OpenAI API Key', none: '未连接' }
const statuses = { running: '生成中', failed: '失败', cancelled: '已停止', succeeded: '已完成' }
const qualityNames = {
  auto: '自动',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高 · xhigh',
  max: '最高 · max',
}
let state, selected, loginURL, modelSignature, pendingRetry
let locked = false,
  fetching = false,
  offline = false,
  revision = 0
let pictureURL,
  displayed,
  loading,
  downloadName,
  viewRevision = 0

function notify(text = '', good = false) {
  $('notice').hidden = !text
  $('notice').textContent = text
  $('notice').className = good ? 'good' : ''
}
async function request(path, body, { image = false, requestId, signal } = {}) {
  const opt = { headers: { 'X-Studio': '1' }, cache: 'no-store', redirect: 'error' }
  if (body !== undefined) {
    opt.method = 'POST'
    if (body instanceof Blob) {
      opt.headers['Content-Type'] = 'application/octet-stream'
      opt.body = body
      opt.signal = signal
    } else if (body instanceof FormData) opt.body = body
    else {
      opt.headers['Content-Type'] = 'application/json'
      opt.body = JSON.stringify(body)
    }
  }
  if (requestId) opt.headers['Idempotency-Key'] = requestId
  let r, data
  try {
    r = await fetch(path, opt)
    if (r.status === 403 && path === '/api/state' && body === undefined) {
      // After a service restart renew the page cookie. Never replay a submission.
      const home = await fetch('/', { cache: 'no-store', redirect: 'error' })
      if (home.ok) r = await fetch(path, opt)
    }
    if (r.ok && image) return await r.blob()
    data = await r.json()
  } catch {
    throw Object.assign(Error('无法获取本机响应，请检查启动窗口。'), { network: true })
  }
  if (!r.ok) throw Error(data?.error?.message || '请求失败。')
  return data
}
function page() {
  const route =
    location.hash === '#/oauth' ? 'accounts' : location.hash === '#/api' ? 'developer' : 'generator'
  for (const [panel, tab] of [
    ['accounts', 'authTab'],
    ['developer', 'devTab'],
    ['generator', 'genTab'],
  ]) {
    $(panel).hidden = route !== panel
    $(tab).classList.toggle('active', route === panel)
    if (route === panel) $(tab).setAttribute('aria-current', 'page')
    else $(tab).removeAttribute('aria-current')
  }
  notify(state?.error || '')
}
window.addEventListener('hashchange', page)

function fill(select, values, title, preferred) {
  select.replaceChildren(...values.map((v) => new Option(title(v), v)))
  if (values.includes(preferred)) select.value = preferred
}
function syncParameters() {
  const model = $('model').value
  const { size, quality } = optionsFor(model)
  fill($('size'), size, (v) => (v === 'auto' ? '自动' : v.replace('x', ' × ')), $('size').value)
  fill($('quality'), quality, (v) => qualityNames[v], $('quality').value)
  const transparent = queue.mode() !== 'shoes' && $('background').value === 'transparent'
  if (transparent && $('format').value === 'jpeg') $('format').value = 'png'
  $('format').querySelector('[value=jpeg]').disabled = transparent
  const notes = []
  if (state?.ready && !state.models_reported)
    notes.push('未取得图片模型列表，预设模型的可用性需由上游确认。')
  if (!model)
    notes.push(
      state?.models.length
        ? '请手动选择当前通道列出的模型。'
        : '该账号的模型列表中没有工作台支持的图片模型。',
    )
  if (model === 'gpt-image-2') notes.push('官方 API 计划于 2027 年 2 月 10 日停用此模型。')
  $('modelNote').textContent = notes.join(' ')
  $('modelNote').hidden = !notes.length
  canSubmit()
}
function syncModels(s) {
  const signature = JSON.stringify([s.models, s.ready, s.models_reported])
  if (signature === modelSignature) return
  const initial = modelSignature === undefined || !s.ready || !$('model').value
  const recent = modelSignature === undefined && s.ready ? s.jobs[0] : null
  const previous = initial ? preferredModel : $('model').value
  modelSignature = signature
  fill($('model'), s.models, (id) => id, previous)
  if (!s.models.includes(previous)) {
    const pick = new Option(s.models.length ? '请选择图片模型' : '无可用图片模型', '', true, true)
    pick.disabled = true
    $('model').prepend(pick)
    $('model').value = ''
  }
  if (recent && s.models.includes(previous)) {
    $('format').value = recent.output_format
    $('background').value = recent.background
  }
  syncParameters()
  if (initial && s.models.includes(preferredModel)) {
    if (recent && optionsFor(preferredModel).size.includes(recent.size)) $('size').value = recent.size
    $('quality').value = preferredQuality()
  }
}
const queue = createQueue({
  $,
  request,
  act,
  render,
  notify,
  copy,
  getState: () => state,
  resetRetry: () => {
    pendingRetry = null
  },
})
const templates = setupTemplates($, queue, edited, notify)
setupImport($, queue, templates, notify)
const references = createReferences($, queue, canSubmit)
const separate = separateEditor($, canSubmit, notify, () => queue.setSection('many'))
const groupedShoes=()=>queue.mode()==='shoes' && $('manyTab').getAttribute('aria-pressed')==='true'
const shoes = shoeEditor($, canSubmit, notify, ()=>groupedShoes()?separate.shoeGroups():null)
const specialEditor = () => ['smart','combined','separate','selling'].includes(queue.mode()) ? separate : queue.mode() === 'shoes' ? shoes : null
function scheduleTime() {
  const enabled = $('scheduleEnabled').checked
  const field = $('startAt')
  $('scheduleFields').hidden = !enabled
  field.disabled = !enabled
  field.required = enabled
  if (!enabled) return 0
  const when = new Date(field.value)
  const valid =
    Number.isFinite(+when) &&
    +when > Date.now() &&
    new Date(+when - when.getTimezoneOffset() * 60000).toISOString().startsWith(field.value)
  field.setAttribute('aria-invalid', String(!valid))
  const note = $('scheduleHint')
  note.classList.toggle('bad', !valid)
  note.textContent = valid
    ? '仅执行一次 · ' +
      when.toLocaleString('zh-CN', { hour12: false }) +
      '。预约会占用队列，可关闭网页。请保持电脑唤醒、工作台后台运行。'
    : '请选择未来的日期和时间。'
  return valid ? +when : -1
}
$('scheduleEnabled').onchange = () => {
  if ($('scheduleEnabled').checked && !$('startAt').value) {
    const date = new Date(Math.ceil(Date.now() / 60000) * 60000 + 600000)
    $('startAt').value = new Date(+date - date.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16)
  }
  canSubmit()
}
$('startAt').oninput = canSubmit
function canSubmit() {
  const when = scheduleTime()
  separate.showShoeGroups(groupedShoes())
  const editor = specialEditor()
  const count = editor ? (editor.read(queue.options())?.total ?? 0) : queue.count()
  const refsReady = !!editor || references.validate()
  const needsChat=queue.mode()==='selling' && state?.ready && state.active!=='codex'
  if(queue.mode()==='selling') $('sellingInfo').querySelector('small').textContent=needsChat
    ? '请先连接 ChatGPT。此预设不使用 API Key 通道。'
    : 'ChatGPT · gpt-6.3-astra　每组一轮对话，目标调用 6 次生图工具。'
  $('submit').disabled =
    locked ||
    offline ||
    !count ||
    !refsReady ||
    when < 0 ||
    ((when || queue.mode() !== 'single') && !!state?.queue_error) ||
    !!state?.batch ||
    !state?.ready ||
    !!state?.running ||
    state.pending ||
    (queue.mode()==='selling' ? state?.active!=='codex' : !$('model').value) ||
    (!editor && !$('prompt').value.trim())
  $('submit').textContent =
    state?.batch?.status === 'paused'
      ? '批次已暂停'
      : state?.batch
        ? state.batch.scheduled_at
          ? '已预约，等待开始'
          : '批次处理中'
        : state?.running
          ? '生成中…'
          : when
            ? '预约生成' + (count ? ' · ' + count + ' 张' : '')
            : queue.mode() === 'single'
              ? '生成图片'
              : count
                ? '开始批量生成 · ' + count + ' 张'
                : '开始批量生成'
  $('count').textContent =
    $('prompt').value.length.toLocaleString('en-US') +
    (queue.mode() === 'lines' ? ' 字符 · 每条最多 32,000' : ' / 32,000')
  $('example').disabled = !!$('prompt').value.trim()
}
function render(s) {
  if (s.connection_id !== state?.connection_id) {
    pendingRetry = null
    if (state?.connection_id) { references.erase(); shoes.erase(); separate.reset() }
  }
  state = s
  offline = false
  const ready = s.ready
  $('status').textContent = s.pending ? '正在授权' : s.warming_up ? '正在连接网关' : ready ? labels[s.active] : '未连接'
  $('status').classList.toggle('good', ready)
  $('accountLink').textContent = s.active !== 'none' ? '管理账号' : '连接账号 →'
  $('intro').textContent = s.warming_up
    ? '正在核对系统代理和模型列表，请稍候。'
    : ready
    ? '当前通道为 ' + labels[s.active] + '，提交前请核对账号。'
    : '请先连接 ChatGPT 账号或官方 API Key。'
  $('connected').hidden = s.active === 'none'
  $('choices').hidden = s.active !== 'none' || s.warming_up
  $('accountTitle').textContent = labels[s.active] + (ready ? ' 已连接' : ' 连接中断')
  $('accountDetail').textContent =
    (s.active === 'key' ? '密钥仅在本次运行期间有效。' : '本机授权可在下次打开时恢复。') +
    (s.proxy_mode === 'system'
      ? ' 网关已使用 Windows 系统代理。'
      : s.proxy_mode === 'direct'
        ? ' 网关已按 Windows 设置直连。'
        : '') +
    (s.models_reported
      ? s.models.length
        ? ' 当前通道列出的图片模型有 ' + s.models.join('、') + '。'
        : ' 未列出工作台支持的图片模型。'
      : ' 未获取到图片模型列表，实际可用性以服务端返回为准。')
  $('logout').textContent = s.active === 'key' ? '断开密钥' : '退出登录'
  $('waiting').hidden = !s.pending
  $('login').hidden = s.pending
  $('keyForm').hidden = s.pending
  $('openLogin').hidden = !loginURL || !s.pending
  $('resume').hidden = !!loginURL || !s.pending
  if (!s.pending) {
    loginURL = null
    $('openLogin').removeAttribute('href')
  }
  $('logout').disabled = !!s.running || !!s.batch
  queue.render(s)
  if (s.queue_error) notify(s.queue_error)
  syncModels(s)
  canSubmit()
  $('stop').hidden = !s.running || !!s.batch
  if (s.running) selected = s.running.id
  else if (
    s.latest &&
    s.jobs[0]?.id &&
    s.jobs[0].id !== selected &&
    !s.jobs.some((j) => j.id === selected)
  )
    selected = s.jobs[0].id
  if (!s.jobs.some((j) => j.id === selected)) selected = s.jobs[0]?.id
  const history = $('history')
  const key = s.jobs.map((j) => j.id + j.status).join(',') + '|' + (selected || '')
  if (history.dataset.key !== key) {
    history.dataset.key = key
    history.replaceChildren()
    if (!s.jobs.length) history.textContent = '还没有任务。刷新可查看命令行提交的任务。'
    for (const j of s.jobs) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'secondary' + (j.id === selected ? ' picked' : '')
      b.setAttribute('aria-pressed', String(j.id === selected))
      b.textContent =
        new Date(j.created).toLocaleTimeString('zh-CN', { hour12: false }) +
        ' · ' +
        (j.quota_exceeded ? '额度受限' : j.rate_limited ? '临时限流' : statuses[j.status])
      b.title = j.model + ' · ' + j.id
      b.disabled = !!s.running && s.running.id !== j.id
      b.onclick = () => {
        selected = j.id
        render(state)
      }
      history.append(b)
    }
  }
  show(s.jobs.find((j) => j.id === selected)).catch((e) => notify(e.message))
}

function closeViewer() {
  $('viewer').close()
  $('large').removeAttribute('src')
}
async function show(job) {
  $('copyId').disabled = !job
  $('original').hidden = !job?.original_url
  $('download').textContent = job?.actual_size
    ? '下载 ' + job.actual_size.replace('x', ' × ')
    : '下载图片'
  $('jobDetail').hidden = !job
  $('jobDetail').textContent = job
    ? (job.resized ? '上游 ' + job.source_size + ' → 输出 ' + job.actual_size + ' · ' : '') +
      job.model +
      ' · ' +
      job.output_format.toUpperCase() +
      ' · ' +
      job.id
    : ''
  if (job?.status === 'succeeded' && (displayed === job.id || loading === job.id)) return
  const rev = ++viewRevision
  if (!$('viewer').open || !$('viewer').dataset.batch) closeViewer()
  if (pictureURL) URL.revokeObjectURL(pictureURL)
  displayed = null
  loading = null
  pictureURL = null
  const pic = $('picture')
  pic.removeAttribute('src')
  pic.hidden = true
  $('zoom').hidden = true
  $('empty').hidden = false
  $('download').disabled = true
  const status = job?.quota_exceeded ? '额度受限' : job?.rate_limited ? '临时限流' : statuses[job?.status]
  $('meta').textContent = job
    ? status + ' · ' + (job.elapsed_ms / 1000).toFixed(1) + ' 秒'
    : '等待提交'
  $('stage').classList.toggle('working', job?.status === 'running')
  $('stageTitle').textContent = !job
    ? '等待生成'
    : job.status === 'succeeded'
      ? '正在加载图片'
      : status
  $('stageDetail').textContent =
    (job?.rate_limited && state?.batch?.probe_pending && state.batch.status === 'running'
      ? '批次已自动降速，进度请看批量任务。'
      : job?.error) ||
    (job?.status === 'running'
      ? '可以刷新页面查看进度，请勿重复提交。'
      : '生成后可在这里放大查看、下载图片。')
  if (job?.status !== 'succeeded') return
  loading = job.id
  try {
    const blob = await request(job.download_url, undefined, { image: true })
    if (rev !== viewRevision) return
    pictureURL = URL.createObjectURL(blob)
    downloadName = 'image2-' + job.id + '.' + job.output_format
    pic.src = pictureURL
    await pic.decode()
    if (rev !== viewRevision) return
    displayed = job.id
    pic.hidden = false
    $('empty').hidden = true
    $('download').disabled = false
    $('zoom').hidden = false
    $('meta').textContent =
      pic.naturalWidth +
      ' × ' +
      pic.naturalHeight +
      ' · ' +
      job.output_format.toUpperCase() +
      ' · ' +
      (job.elapsed_ms / 1000).toFixed(1) +
      ' 秒'
  } catch (e) {
    if (rev !== viewRevision) return
    $('stageTitle').textContent = '未能显示图片'
    $('stageDetail').textContent = pictureURL
      ? '浏览器无法解码此图片，请检查原图。'
      : e.message + ' 可刷新任务重试。'
    $('download').disabled = !pictureURL
  } finally {
    if (rev === viewRevision) loading = null
  }
}
async function refresh() {
  if (fetching || locked) return
  fetching = true
  const rev = revision
  try {
    const was = state?.pending
    const d = was ? await request('/api/poll', {}) : await request('/api/state')
    if (rev !== revision) return
    if (offline) notify()
    render(d)
    if (d.queue_error) notify(d.queue_error)
    else if (was && !d.pending && d.ready) {
      location.hash = '/quota'
      notify('账号已连接，可以开始生图。', true)
    } else if (d.error) notify(d.error)
    else if (was && !d.pending) notify('授权已过期或已取消，请重新登录。')
  } catch (e) {
    if (rev !== revision) return
    offline = true
    $('status').textContent = '连接中断'
    $('status').classList.remove('good')
    canSubmit()
    notify(e.message)
  } finally {
    fetching = false
  }
}
async function act(id, fn) {
  if (locked) return
  revision++
  locked = true
  $(id).disabled = true
  notify()
  canSubmit()
  try {
    await fn()
  } catch (e) {
    notify(e.message)
  } finally {
    locked = false
    if ($(id)) $(id).disabled = false
    canSubmit()
  }
}
async function login() {
  $('login').textContent = '正在准备本机网关…'
  try {
    const d = await request('/api/login', { open_external: true })
    loginURL = null
    $('openLogin').removeAttribute('href')
    if (d.url) {
      loginURL = d.url
      $('openLogin').href = d.url
      notify('外部浏览器没有启动，可点击“打开官方授权页面”继续。')
    }
    render(await request('/api/state'))
    if (d.connected) location.hash = '/quota'
  } finally {
    $('login').textContent = '使用 ChatGPT 登录'
  }
}
$('login').onclick = () => act('login', login)
$('resume').onclick = () => act('resume', login)
$('cancel').onclick = () =>
  act('cancel', async () => render(await request('/api/cancel-login', {})))
$('keyForm').onsubmit = (e) => {
  e.preventDefault()
  act('connectKey', async () => {
    const key = $('key').value.trim()
    $('key').value = ''
    $('connectKey').textContent = '正在验证…'
    try {
      render(await request('/api/key', { key }))
      location.hash = '/quota'
    } finally {
      $('connectKey').textContent = '验证并连接'
    }
  })
}
$('logout').onclick = () =>
  act('logout', async () => {
    if (
      !confirm(
        '断开会清空近期预览。批次成品和断点会保留在本机。退出 ChatGPT 还会移除此工作台的授权记录，确认继续吗？',
      )
    )
      return
    render(await request('/api/disconnect', { confirm: true, connection_id: state.connection_id }))
  })
function edited() {
  if (!specialEditor()) templates.sync()
  $('filename').textContent =
    queue.mode() === 'lines'
      ? '每行一条，跳过空行'
      : queue.mode() === 'repeat'
        ? '同一条提示词，分别生成'
        : '一条提示词生成一张图片'
  canSubmit()
}
$('txt').onchange = async (e) => {
  const f = e.target.files?.[0]
  e.target.value = ''
  if (!f) return
  try {
    if (!/\.txt$/i.test(f.name) || f.size > textByteLimit)
      throw Error('请选择 1 MB 以内的 TXT 文本文件。')
    const value = decodePrompt(await f.arrayBuffer(), true)
    $('prompt').value = value
    const multi = value.split(/\r\n?|\n/).filter((s) => s.trim()).length > 1
    const changed = multi && queue.mode() !== 'lines'
    if (multi) {
      queue.setMode('lines')
      $('reviewPlan').open = true
    }
    edited()
    $('filename').textContent = f.name
    notify(changed ? '已按多行 TXT 切换为逐行生成。若想合成一条提示词，请点同词多图。' : '', true)
  } catch (err) {
    notify(err.message)
  }
}
$('example').onclick = () => {
  $('prompt').value =
    queue.mode() === 'lines'
      ? '暮色中的灯塔，复古海报\n清晨的帆船，复古海报'
      : '一张复古旅行海报。日落时分，薄雾笼罩层叠的蓝色山峦，湖面倒映金色的太阳，几只飞鸟掠过。丝网印刷质感，构图简洁，不含文字。'
  edited()
  $('prompt').focus()
}
$('prompt').oninput = edited
$('amount').oninput = canSubmit
$('concurrency').oninput = canSubmit
$('intervalGroup').addEventListener('input', canSubmit)
$('intervalGroup').addEventListener('change', canSubmit)
$('copies').oninput = canSubmit
$('dedupe').onchange = canSubmit
$('generalPreset').onclick = () => $('smartMode').click()
$('oneTab').onclick = () => {
  if ($('oneTab').getAttribute('aria-pressed')==='true') return
  if (queue.mode()==='shoes') {queue.setSection('one');queue.setMode('shoes');edited();return}
  if (/\{\{|\}\}/.test($('prompt').value)) {
    queue.setSection('one')
    if ($('sepGroups').childElementCount===1) $('smartMode').click()
    else {queue.setSection('many'); notify('请先将模板变量替换为固定文字。')}
    return
  }
  $('singleMode').click()
}
$('manyTab').onclick = () => {
  if (['lines','combined','separate'].includes(queue.mode()) || (queue.mode()==='smart' && $('manyTab').getAttribute('aria-pressed')==='true')) return
  queue.setSection('many')
  if (queue.mode()==='shoes') {queue.setMode('shoes');edited();return}
  if (['smart','selling'].includes(queue.mode())) return
  if (/\{\{|\}\}/.test($('prompt').value)) $('linesMode').click()
  else $('smartMode').click()
}
for (const el of document.querySelectorAll('[data-mode]'))
  el.onclick = () => {
    if (!['lines', 'shoes', 'separate','smart','combined','selling'].includes(el.dataset.mode) && /\{\{|\}\}/.test($('prompt').value)) {
      notify('变量模板按行批量生成。要切换模式，请先将变量替换为固定文字。')
      return
    }
    const changedShoes = queue.mode() === 'shoes' || el.dataset.mode === 'shoes'
    queue.setMode(el.dataset.mode)
    edited()
    if (changedShoes) syncParameters()
  }
queue.setMode('single')
$('model').onchange = syncParameters
$('background').onchange = syncParameters
$('create').onreset = () =>
  setTimeout(() => {
    queue.setMode('single')
    templates.clear()
    shoes.reset()
    separate.reset()
    references.erase()
    edited()
    syncParameters()
    notify()
  }, 0)
window.addEventListener('beforeunload', (event) => {
  if (!$('staging').hidden) {
    event.preventDefault()
    event.returnValue = ''
  }
})
async function submitBatch(body, refs, requestId) {
  if (!refs.files.length) return request('/v1/batches', body, { requestId })
  const abort = new AbortController()
  const box = $('staging'),
    cancel = $('stopStaging')
  cancel.disabled = false
  cancel.onclick = () => {
    abort.abort()
    cancel.disabled = true
  }
  box.hidden = false
  try {
    return await submitWithFiles(
      (path, data, final, signal) =>
        request('/v1' + path, data, { requestId: final ? requestId : undefined, signal }),
      body,
      refs.files,
      (i, n, done) => {
        $('stageProgress').max = n
        $('stageProgress').value = done ? n : i - 1
        $('stageNote').textContent = done
          ? '已暂存，正在创建任务…'
          : '本机加密暂存 ' + i + ' / ' + n + '，请保持页面打开'
        if (done) cancel.disabled = true
      },
      abort.signal,
    )
  } finally {
    box.hidden = true
    cancel.onclick = null
  }
}
$('create').onsubmit = (e) => {
  e.preventDefault()
  if ($('submit').disabled) return
  act('submit', async () => {
    const body = {
      ...Object.fromEntries(new FormData($('create'))),
      provider: state.active,
      connection_id: state.connection_id,
    }
    if (queue.mode() !== 'single') {
      Object.assign(body, queue.options())
      if (queue.mode() === 'lines') body.prompt = queue.expanded()
    }
    const shoeMode = queue.mode() === 'shoes'
    const editor = specialEditor()
    const plan = editor?.read(queue.options())
    if (editor && !plan) throw Error('请先核对生成清单。')
    if (shoeMode) body.shoes = plan.config
    if (editor === separate) Object.assign(body, plan.config)
    const total = plan?.total ?? queue.count()
    const when = scheduleTime()
    if (when < 0) throw Error('预约时间必须晚于当前时间。')
    if (when) {
      body.start_at = when
      if (!body.mode) Object.assign(body, { mode: 'repeat', count: 1, concurrency: 1 })
    }
    if (!editor && !references.validate()) return
    const refs = editor ? editor.snapshot() : references.snapshot()
    if (refs.files.length) body.reference_mode = refs.mode
    if (refs.counts) body.reference_counts = refs.counts
    const signature = JSON.stringify({
      ...body,
      referenceSources: refs.sources,
      concurrency: undefined,
      interval: undefined,
    })
    const requestId = pendingRetry?.signature === signature ? pendingRetry.id : crypto.randomUUID()
    try {
      if (body.mode) {
        if (
          !confirm(
            (when
              ? '预约于 ' +
                new Date(when).toLocaleString('zh-CN', { hour12: false }) +
                ' 开始一次。请保持服务运行。\n'
              : '') +
              (queue.mode() === 'single' || editor ? '' : queue.confirmation()) +
              refs.note +
              '将通过 ' +
              labels[state.active] +
              ' 生成 ' +
              total +
              ' 张图片（' +
              (body.mode==='selling'?'独立方图 PNG':shoeMode ? [...new Set(plan.sets.map(s => s.size))].join('、') : body.size) +
              '），最多并发 ' +
              Math.min(body.concurrency, body.mode==='selling'?body.groups.length:total) +
              (body.mode==='selling'?' 组，会消耗额度。':' 张，会消耗额度。') +
              (when ? '确认预约吗？' : '确认开始吗？'),
          )
        )
          return
        const { batch } = await submitBatch(body, refs, requestId)
        pendingRetry = null
        if (when) {
          $('scheduleEnabled').checked = false
          $('startAt').value = ''
          scheduleTime()
        }
        queue.select(batch)
        render(await request('/api/state'))
        return
      }
      if (
        refs.files.length &&
        !confirm(
          refs.note + '将通过 ' + labels[state.active] + ' 生成一张图片，会消耗额度。确认开始吗？',
        )
      )
        return
      const { job } = await request('/v1/images/jobs', withReferences(body, refs.files), {
        requestId,
      })
      pendingRetry = null
      selected = job.id
      render({
        ...state,
        running: job.status === 'running' ? job : null,
        jobs: [job, ...state.jobs.filter((j) => j.id !== job.id)].slice(0, 8),
      })
    } catch (e) {
      if (!e.network) throw e
      pendingRetry = { id: requestId, signature }
      offline = true
      throw Error('尚未收到提交确认，请刷新近期任务并核对结果，避免重复计费。')
    }
  })
}
$('stop').onclick = () =>
  act('stop', async () => {
    if (state?.running && confirm('停止等待不能保证停止上游计费，仍要继续吗？')) {
      await request('/v1/images/jobs/' + state.running.id + '/cancel', {})
      render(await request('/api/state'))
    }
  })
$('reload').onclick = refresh
$('zoom').onclick = () => {
  if (!pictureURL) return
  $('large').src = pictureURL
  $('caption').textContent = $('meta').textContent
  $('viewer').showModal()
}
$('closeViewer').onclick = closeViewer
$('viewer').onclose = () => {
  $('large').removeAttribute('src')
  queue.release()
}
function saveImage(url, name) {
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
}
$('download').onclick = () => {
  if (pictureURL) saveImage(pictureURL, downloadName)
}
$('original').onclick = () =>
  act('original', async () => {
    const job = state?.jobs.find((j) => j.id === selected)
    if (!job?.original_url) return
    const data = await request(job.original_url, undefined, { image: true })
    const url = URL.createObjectURL(data)
    saveImage(url, 'image2-' + job.id + '-original.' + job.output_format)
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  })
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    throw Error('浏览器阻止了复制，请允许访问剪贴板后重试。')
  }
}
$('copyId').onclick = () =>
  act('copyId', async () => {
    if (selected) {
      await copy(selected)
      notify('任务编号已复制，可用 download 取回原图。', true)
    }
  })
$('copy').onclick = () =>
  act('copy', async () => {
    const d = await request('/api/token', {})
    await copy(d.key)
    notify('本地调用密钥已复制。仅交给本机可信程序，重启服务后会更新。', true)
  })
$('url').textContent = location.origin + '/v1'
page()
refresh()
setInterval(() => {
  if (!state || state.pending || state.warming_up || state.running || state.batch || offline) refresh()
}, 1600)
setInterval(() => {
  if (!document.hidden && !state?.pending && !state?.running) refresh()
}, 15000)
window.addEventListener('focus', refresh)
