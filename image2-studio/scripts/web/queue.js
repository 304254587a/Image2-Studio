import { submitWithFiles } from './submit-files.mjs'
import { editor, resultTools, intervalControls } from './batch-tools.js'
import { concurrencyValue, timingLabel, checkedInterval } from './options.mjs'
const names = {
  running: '生成中',
  uncertain: '待核对',
  missing: '文件异常',
  review: '需核对',
  saving: '保存中',
  waiting: '排队中',
  paused: '已暂停',
  pausing: '正在暂停',
  cancelling: '正在结束',
  partial: '部分失败',
  failed: '失败',
  cancelled: '已结束',
  succeeded: '已保存',
  completed: '全部完成',
}
const kind = (b) => b.mode==='selling' ? 'AI 卖点主图' : b.mode === 'smart' ? '智能套图' : b.mode === 'combined' ? '分组共图' : b.mode === 'separate' ? '分组逐图' : b.mode === 'shoes' ? '鞋类套图' : (b.mode === 'lines' ? '逐行生成' : '同词多图')
const format = (size) => (size === 'auto' ? '自动' : size.replace('x', ' × '))
const root = '/v1/batches/'
export function createQueue({ $, request, act, render, notify, copy, getState, resetRetry }) {
  let mode = 'single',
    current,
    preview,
    latest,
    tableKey,
    seq = 0
  const resumeInput = $('resumeConcurrency')
  function checkResume() {
    const limit = current?.probe_pending ? current.concurrency : undefined
    const value = concurrencyValue(resumeInput.value, limit)
    resumeInput.setAttribute('aria-invalid', String(!value))
    const hint = !limit
      ? '请填写正整数'
      : limit === 1
        ? '只能填 1'
        : '请填写 1 到 ' + limit + ' 的整数'
    $('resumeHint').textContent =
      (current?.probe_pending ? '限流恢复前不可提高并发。' : '') + hint + '，继续或重试时生效。'
    for (const el of document.querySelectorAll('#resumeBatch, #retryBatch, [data-retry-item]'))
      el.disabled = !value
    return value
  }
  resumeInput.oninput = checkResume
  let logKey = '',
    readId = 0
  async function showLogs() {
    const id = ++readId
    const list = $('logEntries'),
      location = $('logLocation')
    if (!current || !$('batchLogs').open) {
      logKey = ''
      list.replaceChildren()
      location.textContent = ''
      return
    }
    const batch = current.id
    if (!logKey.startsWith(batch + ':')) list.replaceChildren()
    logKey = batch + ':' + current.log_revision
    try {
      const { entries, path, incomplete } = await request(root + batch + '/logs')
      if (id !== readId || current?.id !== batch) return
      location.textContent =
        (incomplete ? '部分记录无法读取。' : '') +
        (entries.length
          ? '最近 100 条，最新在前。完整日志保存在 ' + path
          : '此批次暂无运行日志。升级前的进度可在任务明细中查看。')
      list.replaceChildren(
        ...entries.reverse().map((entry) => {
          const li = document.createElement('li')
          li.textContent = [
            new Date(entry.time).toLocaleString('zh-CN', { hour12: false }),
            entry.index && '第 ' + entry.index + ' 张',
            entry.event,
            '并发 ' + entry.concurrency,
            entry.http && 'HTTP ' + entry.http,
            entry.cooldown_until &&
              '等待至 ' + new Date(entry.cooldown_until).toLocaleTimeString('zh-CN'),
          ]
            .filter(Boolean)
            .join(' · ')
          return li
        }),
      )
    } catch {
      if (id === readId) {
        logKey = ''
        location.textContent = '未能读取运行日志，请检查本机日志目录。'
      }
    }
  }
  $('batchLogs').ontoggle = showLogs
  const spacing = intervalControls($, 'interval'),
    resumed = intervalControls($, 'resumeInterval')
  function tick() {
    const message = current ? timingLabel(current) : ''
    const box = $('timing')
    if (box.textContent !== message) box.textContent = message
    box.hidden = !message
    box.classList.toggle('limited', !!current?.probe_pending)
  }
  setInterval(tick, 500)
  const defaultHint = $('prompt').placeholder
  const chargeHint = $('charge').textContent
  let section='one'
  const setSection = value => {
    section=value
    for (const el of document.querySelectorAll('[data-section]'))
      el.setAttribute('aria-pressed',String(value===el.dataset.section))
    $('variants').hidden=false
    for (const el of $('variants').querySelectorAll('[data-for]')) el.hidden=el.dataset.for!==value
  }
  const setMode = (m) => {
    if (mode !== m) composer.invalidate()
    mode = m
    const shoeMode = m === 'shoes'
    const selling=m==='selling'
    const series = m==='smart' || m==='combined' || selling
    const separate = m === 'separate' || series
    setSection(shoeMode?section:(m==='smart'||selling) && section==='one' && $('sepGroups').childElementCount<=1?'one':
      separate || m==='lines'?'many':'one')
    const groupedShoes=shoeMode && section==='many'
    $('create').classList.toggle('grouped-shoes',groupedShoes)
    $('setPreset').hidden=!(shoeMode || m==='smart' || selling)
    $('create').classList.toggle('selling-active',selling)
    for(const id of ['model','quality','format']) $(id).disabled=selling
    $('generalPreset').setAttribute('aria-pressed',String(m==='smart'))
    $('routeHint').textContent = ({
      single:'一条提示词 → 一张成品。可不传图，也可同时参考多张图。',
      repeat:'一条提示词 → 多张独立变化图。想让每张展示不同主题，请选「智能套图」。',
      lines:'每行一条提示词，支持表格、模板、共用或按行配图。总张数 = 有效行数 × 每行张数。',
      selling:'上传商品图即可自动策划卖点。多款商品请按款添加分组。',
      smart:'每组写一段话，全部参考图一起用。每个主题单独出一张，直接生成或展开修改。',
      combined:'每组一条提示词，每张成品都使用本组全部参考图和相同提示词，生成多个版本。',
      separate:'每组一条提示词，每次只用一张参考图。组内成品数 = 参考图数 × 每图张数。',
      shoes:groupedShoes?'每组一款鞋，组内 1–7 张白底图共同参考。各款可分别写上脚要求，每套固定 5 张。':'默认每张白底图是一款。也可把多张当同款不同角度，按所选尺寸每套生成 5 张。'
    })[m]
    $('separatePanel').disabled = $('separatePanel').hidden = !(separate || groupedShoes)
    $('create').classList.toggle('separate-active', separate)
    $('create').classList.toggle('shoe-active', shoeMode)
    $('charge').textContent = selling ? '每组发送一条对话，生图按实际调用消耗额度。模型可能少出图或误判细节，请在上架前核对。' : series
      ? '每张独立请求一次，发送本组全部参考图。启用首图参考时，后续还会发送本组首张成功图。生成会消耗额度。'
      : separate
      ? '每张成品单独请求一次，仅发送当前组的提示词与当前一张参考图。确认生成会消耗额度或产生费用。'
      : shoeMode
      ? '确认后将向所选通道发送对应底图、拍摄要求和同套首张成功图。每张都会消耗额度或产生费用。'
      : chargeHint
    $('shoePanel').disabled = $('shoePanel').hidden = !shoeMode
    $('prompt').disabled = shoeMode || separate
    for (const id of ['size', 'background']) $(id).disabled = shoeMode || selling
    $('copies').disabled = m !== 'lines'
    for (const el of document.querySelectorAll('[data-mode]'))
      el.setAttribute('aria-pressed', String(el.dataset.mode === mode || ((shoeMode||selling) && el.id==='smartMode')))
    spacing.sync(m !== 'single')
    $('concurrencyBox').hidden = m === 'single'
    $('concurrency').disabled = m === 'single'
    $('modeInfo').hidden = m === 'single'
    $('amountLabel').hidden = m !== 'repeat'
    $('amount').disabled = m !== 'repeat'
    $('prompt').placeholder =
      m === 'lines' ? '第一行：海边灯塔，复古插画\n第二行：林间小屋，复古插画' : defaultHint
    resetRetry()
  }
  const composer = editor($, () => mode, spacing)
  const tools = resultTools($, request, () => {
    tableKey = null
    paint(getState())
  })
  const select = (b) => {
    current = b
    seq++
    tableKey = null
  }
  const control = (button, op, index) => {
    const adjustable = ['resume', 'retry'].includes(op)
    const concurrency = adjustable ? checkResume() : undefined
    if (adjustable && !concurrency) {
      resumeInput.focus()
      return
    }
    return act(button, async () => {
      const id = current.id
      if (
        op === 'resume' &&
        current.start_at &&
        current.start_at <= Date.now() &&
        !current.completed &&
        !confirm('原预约时间已经过去。现在立即生成并消耗额度吗？')
      )
        return
      if (
        op === 'omit' &&
        !confirm('从待生成队列移除第 ' + index + ' 张？其他图片保持原编号，此项不会再派发。')
      )
        return
      if (
        op === 'cancel' &&
        !confirm('结束批次后将跳过排队中及等待重试的任务。正在生成的图片会继续保存。确认结束吗？')
      )
        return
      if (
        op === 'retry' &&
        !confirm(
          '将重新提交' +
            (index ? '第 ' + index + ' 张' : '失败的 ' + current.failed + ' 张') +
            '，可能再次消耗额度。确认重试吗？',
        )
      )
        return
      if (
        op === 'resubmit' &&
        !confirm('第 ' + index + ' 张可能已在上游完成。重发可能重复计费，确认再次提交这一张吗？')
      )
        return
      if (op === 'skip' && !confirm('要跳过第 ' + index + ' 张吗？跳过后将清除它的待处理提示词。'))
        return
      const { batch } = await request(root + id + '/' + op, {
        index,
        interval: adjustable ? checkedInterval(resumed.read()) : undefined,
        concurrency,
        confirm_charge: op === 'resubmit' || undefined,
      })
      select(batch)
      render(await request('/api/state'))
    })
  }
  for (const op of ['pause', 'resume', 'retry', 'cancel'])
    $(op + 'Batch').onclick = () => control(op + 'Batch', op)
  $('copyPath').onclick = () =>
    act('copyPath', async () => {
      await copy(current.directory)
      notify('已复制保存路径，可粘贴到文件资源管理器。', true)
    })
  $('batchPicker').onchange = async (e) => {
    const rev = ++seq
    try {
      const { batch } = await request(root + e.target.value)
      if (rev !== seq || getState()?.batch) return
      select(batch)
      paint(getState())
    } catch (err) {
      notify(err.message)
    }
  }
  let galleryIndex = 0,
    galleryBatch,
    view = 0
  const release = () => {
    view++
    if (preview) URL.revokeObjectURL(preview)
    preview = null
    galleryBatch = null
    clearStrip()
    $('gallery').hidden = true
    $('saveImage').removeAttribute('href')
    delete $('viewer').dataset.batch
  }
  let stripKey='', stripUrls=[]
  function clearStrip(){
    stripKey=''
    for(const url of stripUrls) URL.revokeObjectURL(url)
    stripUrls=[]
    $('setStrip').replaceChildren()
    $('setStrip').hidden=true
  }
  function drawStrip(b,i){
    if (b.mode!=='selling') {clearStrip();return}
    const group=b.items.filter(r=>r.prompt_group===i.prompt_group && r.status==='succeeded')
    const key=b.id+'-'+group.map(r=>r.index).join('-')
    const strip=$('setStrip')
    if(stripKey!==key) {
      clearStrip()
      stripKey=key
      strip.hidden=false
      for (const row of group) {
        const btn=document.createElement('button'),img=new Image()
        btn.type='button'
        img.alt='第 '+row.prompt_group+' 组 · 第 '+row.copy+' 张'
        btn.title=img.alt
        btn.dataset.index=row.index
        btn.onclick=()=>show(current?.id===b.id?current:b,row)
        btn.append(img)
        strip.append(btn)
        request(root+b.id+'/thumb/'+row.index,undefined,{image:true}).then(blob=>{
          if(stripKey!==key||!btn.isConnected) return
          const url=URL.createObjectURL(blob)
          stripUrls.push(url)
          img.src=url
        }).catch(()=>{btn.textContent=String(row.copy)})
      }
    }
    for (const btn of strip.children) btn.setAttribute('aria-pressed',String(+btn.dataset.index===i.index))
  }
  async function show(b, i) {
    const token = ++view
    try {
      const blob = await request(root + b.id + '/image/' + i.index, undefined, { image: true })
      if (token !== view || current?.id !== b.id) return
      if (preview) URL.revokeObjectURL(preview)
      preview = URL.createObjectURL(blob)
      if(current?.id===b.id && current.succeeded>b.succeeded) b=current
      galleryBatch = b
      const saved = b.items.filter((row) => row.status === 'succeeded')
      galleryIndex = saved.findIndex((row) => row.index === i.index)
      drawStrip(b,i)
      $('large').src = preview
      $('caption').textContent =
        (b.mode==='selling'?'第 '+i.prompt_group+' 组 · '+i.copy+' / 6':galleryIndex + 1 + ' / ' + saved.length) + ' · ' + i.filename + ' · ' + format(i.actual_size)
      $('viewer').dataset.batch = '1'
      $('gallery').hidden = false
      $('saveImage').href = preview
      $('saveImage').download = i.filename
      $('prevImage').disabled = galleryIndex <= 0
      $('nextImage').disabled = galleryIndex >= saved.length - 1
      if (!$('viewer').open) $('viewer').showModal()
    } catch (e) {
      notify(e.message)
    }
  }
  const step = (delta) => {
    if (!galleryBatch) return
    const target = galleryBatch.items.filter((i) => i.status === 'succeeded')[galleryIndex + delta]
    if (target) show(galleryBatch, target)
  }
  $('prevImage').onclick = () => step(-1)
  $('nextImage').onclick = () => step(1)
  $('viewer').addEventListener('keydown', (e) => {
    if (!galleryBatch || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    step(e.key === 'ArrowLeft' ? -1 : 1)
  })
  function paint(s) {
    const list = s.batches || []
    const b = s.batch || s.latest
    if (!b) {
      current = null
      latest = null
      tableKey = null
    } else if (s.batch || !current || current.id === b.id || latest !== b.id) current = b
    if(galleryBatch && current?.id===galleryBatch.id && current.mode==='selling' && current.succeeded!==galleryBatch.succeeded) {
      const row=galleryBatch.items.filter(r=>r.status==='succeeded')[galleryIndex]
      if(row) {
        galleryBatch=current
        galleryIndex=current.items.filter(r=>r.status==='succeeded').findIndex(r=>r.index===row.index)
        drawStrip(current,row)
        $('prevImage').disabled=galleryIndex<=0
        $('nextImage').disabled=galleryIndex>=current.succeeded-1
      }
    }
    latest = b?.id
    tick()
    const box = $('batchBox')
    box.hidden = !current
    if (!current) {
      $('batchLogs').open = false
      if (logKey) showLogs()
      tools.reset(null)
      if (galleryBatch) {
        $('viewer').close()
        release()
      }
      $('recovery').hidden = true
      $('recovery').textContent = ''
      $('batchRows').replaceChildren()
      $('batchPicker').replaceChildren()
      delete $('batchPicker').dataset.key
      $('batchPath').textContent = ''
      $('shoeOutput').replaceChildren()
      return
    }
    const pick = $('batchPicker')
    const key = list.map((x) => x.id + x.status + x.uncertain).join()
    if (pick.dataset.key !== key) {
      pick.replaceChildren(
        ...list.map(
          (x) =>
            new Option(
              (x.status === 'paused' ? '待续 · ' : x.uncertain ? '待核对 · ' : '') +
                new Date(x.created).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                  hour12: false,
                }) +
                ' · ' +
                kind(x) +
                ' · ' +
                x.total +
                ' 张',
              x.id,
            ),
        ),
      )
      pick.dataset.key = key
    }
    pick.value = current.id
    pick.disabled = !!s.batch || list.length < 2
    const x = current
    const busy = !!s.batch || !!s.running
    const info = $('recovery')
    info.hidden = !(
      x.recovered ||
      x.uncertain ||
      x.missing ||
      (x.pause_reason && x.status === 'paused')
    )
    info.classList.toggle('warn', !!(x.uncertain || x.missing))
    info.textContent = [
      x.status === 'paused' ? x.pause_reason : '',
      x.recovered && x.waiting
        ? '已恢复断点。已保存 ' + x.succeeded + ' 张，继续时只提交剩余 ' + x.waiting + ' 张。'
        : '',
      x.uncertain
        ? x.uncertain + ' 张请求已发出，结果未知。继续和重试失败项都会跳过，请先核对用量。'
        : '',
      x.missing
        ? x.missing + ' 张成品文件异常。请放回未改动的原文件并重开工作台，不会自动重画。'
        : '',
    ]
      .filter(Boolean)
      .join(' ')
    $('resumeBatch').textContent = x.recovered ? '继续剩余 ' + x.waiting + ' 张' : '继续'
    $('batchSummary').textContent =
      (x.scheduled_at ? '等待定时生成' : names[x.status]) +
      '  ' +
      x.completed +
      ' / ' +
      x.total +
      '   ·   成功 ' +
      x.succeeded +
      '   ·   失败 ' +
      x.failed +
      (x.uncertain ? ' · 待核对 ' + x.uncertain : '') +
      (x.missing ? ' · 文件异常 ' + x.missing : '') +
      (x.cancelled ? '   ·   跳过 ' + x.cancelled : '') +
      (x.mode==='selling' && x.in_flight && !x.running ? ' · 图片已保存，等待对话结束' : '') +
      (x.running ? '   ·   第 ' + x.running_indices.join('、') + ' 张处理中' : '')
    $('batchBar').max = x.total
    $('batchBar').value = x.completed
    $('pauseBatch').textContent = x.scheduled_at ? '暂停预约' : '暂停'
    $('cancelBatch').textContent = x.scheduled_at ? '取消预约' : '结束批次'
    if (x.status === 'paused' && x.start_at > Date.now()) $('resumeBatch').textContent = '恢复预约'
    $('pauseBatch').hidden = x.status !== 'running'
    $('resumeBatch').hidden = x.status !== 'paused' || !!s.queue_error
    $('cancelBatch').hidden =
      !!s.queue_error || !['running', 'paused', 'pausing'].includes(x.status)
    $('retryBatch').hidden = !(x.failed > (x.reference_errors || 0)) || busy || !!s.queue_error
    $('resumeOptions').hidden = $('resumeBatch').hidden && $('retryBatch').hidden
    $('logWarning').hidden = !x.log_warning
    if ($('batchLogs').open && logKey !== x.id + ':' + x.log_revision) showLogs()
    const menu = resumeInput
    const revision = JSON.stringify([x.id, x.status, x.concurrency, x.interval, x.probe_pending])
    if (menu.dataset.revision !== revision) {
      menu.value = String(x.concurrency)
      if (x.probe_pending) menu.max = String(x.concurrency)
      else menu.removeAttribute('max')
      checkResume()
      resumed.load(x.interval)
      menu.dataset.revision = revision
    }
    $('zipBatch').hidden = !x.succeeded
    $('zipBatch').href = root + x.id + '/zip'
    $('zipBatch').textContent = '下载 ZIP · ' + x.succeeded + ' 张'
    const dimensions = x.mode==='selling'?'方图原尺寸':x.shoe_sizes?.map(format).join(' / ') ?? format(x.size)
    $('batchNote').textContent = x.scheduled_at
      ? '仅执行一次。可关闭浏览器，请保持电脑唤醒、工作台后台运行。'
      : x.status === 'pausing'
        ? '已停止派发，正在等待已发出的请求完成并保存。'
        : x.status === 'paused'
          ? x.model + ' · ' + dimensions + ' · 进度已保存，可关闭工作台，重开后继续。'
          : x.status === 'cancelling'
            ? '正在保存已发出的图片。'
            : x.model +
              '  ·  ' +
              dimensions +
              '  ·  ' +
              x.output_format.toUpperCase() +
              (x.shoe_captions ? '  ·  ZIP 含已保存图片及完整套图的配文' : '  ·  ZIP 仅含已保存的成品')
    $('batchPath').textContent = '自动保存至 ' + x.directory
    const signature = JSON.stringify([x.id, x.items, x.status, x.concurrency, busy])
    if (signature === tableKey) return
    tableKey = signature
    const captions = x.items.filter(i => i.caption)
    $('shoeResults').hidden = !captions.length
    $('shoeOutput').replaceChildren(...captions.map(i => {
      const p = document.createElement('p')
      p.textContent = '款 ' + i.product + ' · 套 ' + i.shoe_set + ' · ' + i.index + '–' + (i.index + 4) +
        (i.caption_warning ? ' · 本地 TXT 写入失败，可下载 ZIP' : '') + '\n' + i.caption
      return p
    }))
    const filtered = tools.filter(x)
    const container = $('batchRows'),
      scroll = container.scrollTop
    container.replaceChildren()
    if (!filtered.length) {
      const empty = document.createElement('p')
      empty.className = 'filterEmpty'
      empty.textContent = '当前筛选下没有任务'
      container.append(empty)
    }
    for (const i of filtered) {
      const row = document.createElement('div')
      row.className = 'taskRow ' + i.status
      const label = document.createElement('strong'),
        meta = document.createElement('span')
      label.textContent = String(i.index).padStart(3, '0') + '   ' + names[i.status]
      if (i.retry_pending && i.status === 'waiting')
        label.textContent = String(i.index).padStart(3, '0') + '   待重试'
      meta.textContent =
        (i.status === 'missing'
          ? i.error
          : i.actual_size
            ? (i.resized ? format(i.source_size) + ' → ' : '') + format(i.actual_size)
            : i.error || '') + (i.attempts > 1 ? ' · 第 ' + i.attempts + ' 次' : '')
      row.append(label, meta)
      tools.rowMeta(x, i, row, label)
      if (i.status === 'waiting' && x.status === 'paused' && !s.queue_error) {
        const omit = document.createElement('button')
        omit.id = 'omit' + i.index
        omit.className = 'plain'
        omit.textContent = '移除'
        omit.onclick = () => control(omit.id, 'omit', i.index)
        row.append(omit)
      }
      if (i.reference_error && !busy) {
        const label = document.createElement('label'),
          input = document.createElement('input')
        label.className = 'file'
        label.textContent = '换图'
        input.type = 'file'
        input.id = 'repair' + i.index
        input.accept = 'image/jpeg,image/png,image/webp'
        input.setAttribute('aria-label', '更换第 ' + i.index + ' 张的异常参考图')
        input.onchange = () => {
          const file = input.files[0]
          input.value = ''
          if (!file) return
          act(input.id, async () => {
            const { batch } = await submitWithFiles(
              (url, data, final) => request(final ? root + x.id + '/replace' : '/v1' + url, data),
              { index: i.index, provider: s.active, connection_id: s.connection_id },
              [file],
            )
            select(batch)
            render(await request('/api/state'))
            notify('已替换该参考图，确认后可重试。', true)
          })
        }
        label.append(input)
        row.append(label)
      }
      if (i.status === 'succeeded' || (i.status === 'failed' && !i.reference_error && !busy)) {
        const button = document.createElement('button')
        button.id = 'batchItem' + i.index
        button.className = 'plain'
        button.textContent = i.status === 'succeeded' ? '查看' : '重试'
        if (i.status === 'failed') {
          button.dataset.retryItem = 'true'
          button.disabled = resumeInput.getAttribute('aria-invalid') === 'true'
        }
        button.onclick = () =>
          i.status === 'succeeded' ? show(x, i) : control(button.id, 'retry', i.index)
        if (i.status === 'succeeded') {
          const thumb = label.querySelector('.thumb')
          if (thumb) {
            thumb.onclick = button.onclick
            thumb.title = '放大查看 ' + i.filename
          }
        }
        row.append(button)
      }
      if (i.status === 'uncertain' && !busy) {
        const controls = document.createElement('div')
        controls.className = 'reviewControls'
        for (const [op, label] of [
          ['skip', '跳过'],
          ['resubmit', '确认重发'],
        ]) {
          const btn = document.createElement('button')
          btn.id = op + 'Item' + i.index
          btn.className = 'plain'
          btn.textContent = label
          btn.onclick = () => control(btn.id, op, i.index)
          controls.append(btn)
        }
        row.append(controls)
      }
      container.append(row)
    }
    container.scrollTop = scroll
  }
  return { ...composer, setMode, setSection, render: paint, mode: () => mode, select, release }
}
