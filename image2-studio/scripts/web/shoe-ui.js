import { shoePlan, scenes, captionText, angles, sizeLabel, pad } from './shoes.mjs'
import { checkFiles, pageStart, partSize, intervalLabel } from './options.mjs'

export function shoeEditor($, update, notify, getGroups=()=>null) {
  let rows = [], together = false, captions = false, plan, key
  const count = $('shoeFileCount'), drop = $('shoeDrop')
  for (const [n, scene] of scenes.entries()) $('shoeScene').add(new Option(scene[0], String(n)))

  function draw() {
    count.textContent = '已选 ' + rows.length + ' 张'
    $('shoeFilesBox').hidden = !rows.length
    const start = pageStart($, 'shoe', rows.length)
    const list = $('shoeThumbs')
    list.replaceChildren()
    for (let n = start; n < Math.min(rows.length, start + partSize); n++) {
      const row = rows[n], box = document.createElement('div')
      const img = new Image(), label = document.createElement('span'), del = document.createElement('button')
      img.loading = 'lazy'
      img.src = row.url
      img.alt = '底图 ' + (n+1)
      label.textContent = label.title = (n+1) + ' · ' + row.file.name
      del.type = 'button'
      del.textContent = '×'
      del.setAttribute('aria-label', '移除底图 ' + (n+1))
      del.onclick = () => {
        URL.revokeObjectURL(row.url)
        rows.splice(n,1)
        draw()
        update()
      }
      box.append(img,del,label)
      list.append(box)
    }
    key = null
  }
  function add(files) {
    if (!files.length) return
    try {
      checkFiles([...rows.map(r => r.file), ...files])
      if (files.some(f => !/^image\/(png|jpeg|webp)$/i.test(f.type) && !/\.(jpe?g|png|webp)$/i.test(f.name)))
        throw Error('请选用 JPG、PNG 或 WebP 白底图。')
      if (rows.length + files.length > 1000) throw Error('最多 1000 张底图，请分批导入。')
      rows.push(...files.map(file => ({ file, url:URL.createObjectURL(file) })))
      notify()
      draw()
      update()
    } catch (e) { notify(e.message) }
  }
  function erase() {
    rows.forEach(r => URL.revokeObjectURL(r.url))
    rows = []
    draw()
  }
  function reset() {
    together = captions = false
    erase()
  }
  $('shoePage').onchange = draw
  $('shoeFiles').onchange = e => { add([...e.target.files]); e.target.value = '' }
  $('shoeClear').onclick = () => { erase(); update() }
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('drag') }
  drop.ondragleave = () => drop.classList.remove('drag')
  drop.ondrop = e => {
    e.preventDefault()
    drop.classList.remove('drag')
    add([...e.dataTransfer.files])
  }
  for (const id of ['shoeTogether','shoeEach','shoeText','shoeOnly']) {
    $(id).onclick = () => {
      if (id === 'shoeTogether' || id === 'shoeEach') together = id === 'shoeTogether'
      else captions = id === 'shoeText'
      update()
    }
  }
  for (const field of [$('shoePortrait'),$('shoeSquare')]) {
    const change = n => {
      field.value = Math.min(1000,Math.max(0,(Number(field.value) || 0) + n))
      update()
    }
    field.previousElementSibling.onclick = () => change(-1)
    field.nextElementSibling.onclick = () => change(1)
  }
  $('shoePanel').addEventListener('input', update)
  $('shoePanel').addEventListener('change', update)
  function read(options) {
    const grouped=getGroups()
    const sources=grouped?.rows ?? rows
    const scene = Number($('shoeScene').value)
    const shoes = {
      together:grouped?false:together, groups:grouped?.groups, captions, scene, trim: $('shoeTrim').checked, extra: $('shoeExtra').value,
      portrait: $('shoePortrait').valueAsNumber, square: $('shoeSquare').valueAsNumber,
    }
    const signature = JSON.stringify([options, shoes, sources.length,grouped?.revision])
    if (key === signature) return plan
    key = signature
    plan = null
    for (const [id, value] of Object.entries({shoeTogether:together,shoeEach:!together,shoeText:captions,shoeOnly:!captions}))
      $(id).setAttribute('aria-pressed',String(value))
    for (const field of [$('shoePortrait'),$('shoeSquare')]) {
      field.closest('.shoeSize').classList.toggle('active',field.valueAsNumber > 0)
      field.previousElementSibling.disabled = !(field.valueAsNumber > 0)
      field.nextElementSibling.disabled = field.valueAsNumber >= 1000
    }
    $('shoeCaptionHint').hidden = !captions
    $('shoeGrouping').textContent = (together ? '同款共用全部底图，最多 7 张。' : '每张底图独立生成，不混用不同鞋款。') +
      '仅处理本机副本，确认后才发送到所选通道。'
    $('shoeSceneHint').textContent = scene === -1 ? scenes.map(s => s[0]).join(' / ') : scenes[scene].slice(1,3).join(' · ')
    $('concurrencyHint').textContent = '不同套可并发。每套先生成一张，再派发其余角度。'
    const total = $('shoeTotal')
    $('shoeReview').hidden = true
    $('shoePreview').replaceChildren()
    try {
      plan = shoePlan({ ...options, shoes }, sources.length)
      total.classList.remove('bad')
      total.textContent = plan.products + ' 款 × ' + plan.per + ' 套 × 5 张 = ' + plan.total + ' 张' +
        (captions ? ' · ' + plan.sets.length + ' 条配文' : '')
      $('shoeReview').hidden = false
      preview()
    } catch (e) {
      total.classList.toggle('bad', Boolean(sources.length))
      total.textContent = e.message
    }
    return plan
  }
  function preview() {
    const box = $('shoePreview')
    box.replaceChildren()
    if (!$('shoeReview').open || !plan) return
    const title = document.createElement('p')
    title.textContent = '每套依次拍摄 · ' + angles.map(a => a[0]).join(' / ')
    box.append(title)
    for (const set of plan.sets) {
      const p = document.createElement('p')
      p.textContent = pad(set.first) + '–' + pad(set.last) + ' · ' + sizeLabel(set.size) + ' · ' +
        (set.indices?'款 '+set.product+' · 共同参考 #'+set.indices.join('、#'):together ? '同款 ' + rows.length + ' 张底图' : '款 ' + set.product + ' · ' + rows[set.product-1].file.name) +
        '\n' + scenes[set.style].slice(0,3).join(' · ') + (captions ? '\n配文：' + captionText(set.style, set.number, plan.config.scene) : '')
      box.append(p)
    }
  }
  $('shoeReview').ontoggle = preview
  function snapshot() {
    if (!plan) throw Error('请先核对鞋类套图清单。')
    const c = plan.config
    const grouped=getGroups()
    const sources=grouped?.rows ?? rows
    return {
      files: sources.map(r => r.file), sources: sources.map(r => r.url),
      mode: grouped?'group':together ? 'shared' : 'line',
      note: (grouped?'每组一款，组内共同参考':together ? '同款多角度' : '每张一款') + ' · ' + sources.length + ' 张白底图 · ' + plan.products + ' 款\n' +
        '每款竖版 ' + c.portrait + ' 套，方图 ' + c.square + ' 套，每套 5 张。' +
        (captions ? '配文 ' + plan.sets.length + ' 条。' : '仅图片。') + '\n' +
        intervalLabel(plan.interval) + '。本机加密暂存后发送底图，后续视角同时发送本套首张成功图。\n',
    }
  }
  return { read, snapshot, erase, reset }
}
