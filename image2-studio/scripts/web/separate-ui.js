import { checkFiles, batchLimit, pageStart, partSize, intervalLabel } from './options.mjs'
import { sortReferences } from './reference-order.mjs'
import { sellingPrompt, layoutFor, seriesPlan, seriesMode } from './smart.mjs'
import { separatePlan } from './separate.mjs'

const number = n => String(n).padStart(3,'0')
const perPage = 12

export function separateEditor($, refresh, notify, many) {
  const groups = [], list = $('sepGroups'), defaults = $('sepCopies')
  let cache, plan, revision = 0, mode='separate'
  let counts={separate:'1',combined:'2',smart:'5',selling:'6'}
  const style=$('seriesStyle'), lock=$('seriesLock')
  function switchMode(next) {
    if (next!==mode) {
      counts[mode]=defaults.value
      defaults.value=counts[next]
      for (const g of groups) {
        g.values[mode]=g.copies.value
        g.copies.value=g.values[next] ?? ''
      }
      mode=next
    }
    const series=seriesMode(mode)
    $('sellingInfo').hidden=mode!=='selling'
    $('sepUnit').textContent=series?'默认每组生成':'默认每图生成'
    $('seriesSettings').hidden=!series
    $('styleHelp').textContent=lock.checked
      ? '每组最多 7 张参考图。首张成功后，其余图片可并发生成。'
      : '每组最多 8 张参考图。仅用文字约束风格，组内可直接并发。'
    $('sepReviewTitle').textContent=mode==='selling'?'核对本组总提示词与成品编号':series?'核对逐张提示词与成品编号':'核对每张参考图与成品编号'
  }
  function topicsFor(g,count) {
    const panel=g.el.querySelector('.topicPanel')
    panel.hidden=mode!=='smart'
    if (panel.hidden || !Number.isInteger(count) || count<1 || count>batchLimit) return {}
    const source=JSON.stringify([g.prompt.value,count])
    const summary=panel.querySelector('summary')
    if (!g.custom && g.source!==source) {
      const {common,topics,listed}=layoutFor(g.prompt.value,count)
      g.common.value=common
      g.topics.value=topics.join('\n')
      g.source=source
      g.autoLabel=listed>count?'已识别 '+listed+' 个主题，超过本组张数':
        '逐张主题 · '+(listed?'识别 '+listed+' 个':'自动安排')+(listed<count?' · 补充 '+(count-listed)+' 个视角':'')+' · 可编辑'
    }
    summary.textContent=g.custom ? (g.source===source?'逐张主题 · 已手动编辑':'总要求或张数已变 · 请核对自定义主题') : g.autoLabel
    if (g.custom && g.source!==source) summary.classList.add('bad')
    else summary.classList.remove('bad')
    return g.custom ? {common:g.common.value,themes:g.topics.value.trim().split(/\r?\n/)} : {}
  }

  function changed() {
    revision++
    refresh()
  }
  function revoke(group) {
    for (const ref of group.refs) URL.revokeObjectURL(ref.url)
  }
  function drawImages(g) {
    const box = g.el.querySelector('.sepImages')
    const nav = g.el.querySelector('.sepPaging')
    const pages = Math.ceil(g.refs.length / perPage)
    g.page = Math.max(0, Math.min(g.page,pages-1))
    nav.hidden = pages < 2
    nav.firstElementChild.disabled = !g.page
    nav.lastElementChild.disabled = g.page+1 >= pages
    nav.querySelector('span').textContent = (g.page+1) + ' / ' + pages
    box.replaceChildren()
    const start = g.page * perPage
    for (let k=start; k<Math.min(g.refs.length,start+perPage); k++) {
      const ref = g.refs[k]
      const item = document.createElement('div'), image = new Image()
      image.alt = '参考图 ' + (k+1)
      image.src = ref.url
      image.loading = 'lazy'
      image.draggable = false
      const name = document.createElement('small')
      name.textContent = (k+1) + ' · ' + ref.file.name
      name.title = ref.file.name
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = '×'
      remove.setAttribute('aria-label','移除参考图 ' + (k+1) + ' ' + ref.file.name)
      remove.onclick = () => {
        URL.revokeObjectURL(ref.url)
        g.refs.splice(k,1)
        drawImages(g)
        changed()
      }
      item.append(image,name,remove)
      box.append(item)
    }
  }
  function addFiles(g, files, folder = false) {
    if (!files.length || !groups.includes(g)) return
    try {
      if (folder) files = sortReferences(files.filter(f => f.webkitRelativePath.split('/').length === 2))
      if (files.some(f => !/^image\/(jpeg|png|webp)$/i.test(f.type) && !/\.(jpe?g|png|webp)$/i.test(f.name)))
        throw Error('请选择 JPG、PNG 或 WebP 图片。')
      checkFiles(files)
      if (groups.reduce((n,row)=>n+row.refs.length, files.length) > batchLimit)
        throw Error('整批最多添加 5000 张参考图。')
      const start = g.refs.length
      g.refs.push(...files.map(file => ({file,url:URL.createObjectURL(file)})))
      g.page = Math.floor(start/perPage)
      drawImages(g)
      notify()
      changed()
    } catch (e) { notify(e.message) }
  }
  function renumber() {
    groups.forEach((g,i) => {
      const title = '第 ' + (i+1) + ' 组'
      g.el.querySelector('strong').textContent = title
      g.el.setAttribute('aria-label',title)
      g.prompt.setAttribute('aria-label',title+'提示词')
      g.shoe.setAttribute('aria-label',title+'上脚要求')
      g.copies.setAttribute('aria-label',title+'每图张数')
      g.el.querySelector('.sepFiles').setAttribute('aria-label',title+'添加图片')
      g.el.querySelector('.sepFolder').setAttribute('aria-label',title+'选择文件夹')
      g.el.querySelector('.sepDelete').hidden = groups.length === 1
    })
    $('sepAdd').disabled = groups.length >= batchLimit
  }
  function add(focus=false) {
    const el = $('sepTemplate').content.firstElementChild.cloneNode(true)
    const g = { el, page:0, refs:[], prompt:el.querySelector('.sepPrompt'), copies:el.querySelector('.sepOverride') }
    g.shoe=el.querySelector('.shoeGroupPrompt')
    g.values={}
    g.common=el.querySelector('.commonText')
    g.topics=el.querySelector('.topicText')
    g.common.oninput=g.topics.oninput=()=>{g.custom=true; g.source=JSON.stringify([g.prompt.value,g.copies.valueAsNumber || defaults.valueAsNumber])}
    el.querySelector('.restoreTopics').onclick=()=>{
      if (g.custom && !confirm('用总提示词重新分配，替换本组手动编辑的内容？')) return
      g.custom=false
      g.source=null
      changed()
    }
    groups.push(g)
    if (focus) many()
    const drop = el.querySelector('.sepDrop')
    drop.ondragover = e => { e.preventDefault(); drop.classList.add('drag') }
    drop.ondragleave = () => drop.classList.remove('drag')
    drop.ondrop = e => {
      e.preventDefault()
      drop.classList.remove('drag')
      addFiles(g,[...e.dataTransfer.files])
    }
    for (const picker of drop.querySelectorAll('input')) {
      picker.onchange = () => {
        addFiles(g,[...picker.files],picker.classList.contains('sepFolder'))
        picker.value = ''
      }
    }
    const nav = el.querySelector('.sepPaging')
    nav.firstElementChild.onclick = () => { g.page--; drawImages(g) }
    nav.lastElementChild.onclick = () => { g.page++; drawImages(g) }
    el.querySelector('.sepDelete').onclick = () => {
      if (groups.length === 1) return
      groups.splice(groups.indexOf(g),1)
      revoke(g)
      el.remove()
      renumber()
      changed()
    }
    list.append(el)
    renumber()
    revision++
    if (focus) { refresh(); (g.prompt.disabled?g.shoe:g.prompt).focus() }
  }

  function preview() {
    const box = $('sepPreview')
    box.replaceChildren()
    if (!plan || !$('sepReview').open) return
    const start = pageStart($,'sep',plan.mapping.length)
    for (const row of plan.mapping.slice(start,start+partSize)) {
      const g = groups[row.group-1]
      const item = document.createElement('div'), label = document.createElement('b')
      label.textContent = number(row.first) + (row.last > row.first ? '–' + number(row.last) : '')
      const detail = document.createElement('span')
      if (!seriesMode(mode)) detail.textContent = '第 ' + row.group + ' 组 · ' + g.refs[row.position-1].file.name + ' × ' + row.copies
      if (seriesMode(mode)) {
        const info=document.createElement('details'), title=document.createElement('summary')
        title.textContent=mode==='selling'?'第 '+row.group+' 组 · '+g.refs.length+' 张参考图 → 6 张主图':'第 '+row.group+' 组 · 共用 '+g.refs.length+' 图 · '+(row.topic || '版本 '+row.copy)
        info.append(title,document.createTextNode(mode==='selling'?sellingPrompt(plan.prompts[row.first-1]):plan.prompts[row.first-1]))
        detail.replaceChildren(info)
      }
      detail.title = seriesMode(mode)?'展开查看发送内容':g.prompt.value
      item.append(label,detail)
      box.append(item)
    }
    box.scrollTop = 0
  }

  function read(options) {
    const signature = JSON.stringify([revision,options])
    if (cache === signature) return plan
    cache = signature
    plan = null
    switchMode(options.mode)
    const series=seriesMode(mode)
    const selling=mode==='selling'
    const copies = selling?6:defaults.valueAsNumber
    if (selling) defaults.value='6'
    let override = false, requested=0, stale=false
    const config = { copies, groups:groups.map(g => {
      const custom = !selling && (g.copies.value !== '' || g.copies.validity.badInput)
      g.prompt.required=!selling
      if (selling) g.copies.value=''
      override ||= custom
      const count = custom ? g.copies.valueAsNumber : copies
      requested+=count
      g.copies.placeholder = defaults.value
      g.copies.setAttribute('aria-label',g.el.querySelector('strong').textContent+(series?'本组张数':'每图张数'))
      g.el.querySelector('.sepUnit').textContent=series?'本组':'每图'
      g.prompt.placeholder=selling?'补充要求（选填），例如保留鞋侧织纹。留空由 AI 看图策划。':mode==='smart'?'例如，童鞋详情图，分别展示软底防滑、防撞鞋头、魔术贴、舒适鞋身、整体外观。':
        series?'写一个画面要求，用本组全部参考图生成多个版本。':'一组一条提示词，每张参考图分别套用。'
      g.el.querySelector('.sepSubtotal').textContent = Number.isInteger(count) && count>0 && count<=batchLimit
        ? series ? g.refs.length+' 图共同参考 → '+count+' 张' : g.refs.length + ' 图 × ' + count + ' 张 = ' + g.refs.length*count + ' 张'
        : '请填写有效张数'
      const topics=topicsFor(g,requested>batchLimit?0:count)
      if (mode==='smart' && g.custom && g.source!==JSON.stringify([g.prompt.value,count])) stale=true
      return { prompt:g.prompt.value.trim(), references:g.refs.length, copies:custom ? count : undefined, ...topics }
    }) }
    if (series) Object.assign(config,{style:style.value,lock:selling?false:lock.checked})
    $('sepUniform').disabled = !override
    $('concurrencyHint').textContent = selling?'按商品组并发，间隔也按组计算。组内逐张保存，暂停会等在途对话结束。':series && lock.checked?'各组可同时开始，组内等首张成功后并发。':'按成品张数并发，完成顺序不影响编号。'
    const status = $('sepTotal')
    try {
      if (stale) throw Error('总提示词或张数有变化，请编辑逐张主题或按总提示词重新分配。')
      if (series) {
        const batch=seriesPlan({...options,...config})
        const mapping=batch.labels.map((r,n)=>({first:n+1,last:n+1,group:r.prompt_group,copy:r.copy,
          topic:mode==='smart'?batch.prompts[n].split('本图唯一主题：').at(-1).split('\n')[0]:''}))
        plan={...batch,mapping:selling?batch.ranges:mapping,config}
      } else plan = { ...separatePlan({ ...options,...config }), config }
      status.classList.remove('bad')
      status.textContent = groups.length+' 组 · '+groups.reduce((n,g)=>n+g.refs.length,0)+' 张参考图 · '+(selling?'预计生成 ':'共生成 ')+plan.total+' 张'
    } catch(e) {
      status.classList.toggle('bad',groups.length>1 || !!groups[0].refs.length || !!groups[0].prompt.value.trim())
      status.textContent = e.message
    }
    $('sepReview').hidden = !plan
    preview()
    return plan
  }
  function snapshot() {
    if (!plan) throw Error('请先核对分组。')
    const refs = groups.flatMap(g=>g.refs)
    if (seriesMode(mode)) {
      const lines=plan.ranges.slice(0,8).map(r=>'第 '+r.group+' 组 · '+r.references+' 图共同参考 → '+r.copies+' 张')
      return {mode,files:refs.map(r=>r.file), sources:refs.map(r=>r.url),
        note:mode==='selling'?'AI 卖点主图 · '+groups.length+' 组 · gpt-6.3-astra\n'+lines.join('\n')+(groups.length>8?'\n其余各组见清单。':'')+
          '\n每组发送全部组内参考图及总要求，目标生成 6 张独立图片，按实际调用消耗额度。请核对商品细节。\n':(mode==='smart'?'智能套图':'分组共图')+' · '+groups.length+' 组 · 每张独立生成\n'+lines.join('\n')+
          (groups.length>8?'\n其余各组见清单。':'')+'\n'+(lock.checked?'后续附本组首张成功图作风格参考。':'仅使用原始参考图。')+intervalLabel(plan.interval)+'。\n'}
    }
    const lines = plan.ranges.slice(0,8).map(r => '第 '+r.group+' 组 · '+r.references+' 图 × '+r.copies+' 张 = '+(r.last-r.first+1)+' 张')
    return {
      mode:'separate', files:refs.map(r=>r.file), sources:refs.map(r=>r.url),
      note:'分组逐图 · '+groups.length+' 组 · '+refs.length+' 张参考图\n'+lines.join('\n')+
        (groups.length>8 ? '\n其余各组详见生成清单。' : '')+
        '\n每次只发送一张参考图和对应提示词。'+intervalLabel(plan.interval)+'。\n',
    }
  }
  function reset() {
    for (const g of groups) revoke(g)
    groups.length = 0
    mode='separate'
    counts={separate:'1',combined:'2',smart:'5',selling:'6'}
    defaults.value='1'
    style.value=''
    lock.checked=true
    plan = null
    list.replaceChildren()
    $('sepPreview').replaceChildren()
    $('sepReview').open = false
    $('sepPage').selectedIndex = 0
    add()
  }
  $('sepAdd').onclick = () => add(true)
  $('sepUniform').onclick = () => {
    for (const g of groups) g.copies.value = ''
    changed()
  }
  $('sepReview').ontoggle = preview
  $('sepPage').onchange = preview
  $('separatePanel').addEventListener('input',e => {
    if (e.target.type === 'checkbox' || e.target.type === 'number' || e.target.tagName === 'TEXTAREA') changed()
  })
  add()
  function shoeGroups() {
    const refs=groups.flatMap(g=>g.refs)
    return {rows:refs, revision, groups:groups.map(g=>({references:g.refs.length,extra:g.shoe.value.trim()}))}
  }
  function showShoeGroups(enabled) {
    for (const g of groups) {
      if (g.shoe.disabled===!enabled && g.prompt.disabled===enabled) continue
      g.shoe.disabled=g.shoe.hidden=!enabled
      g.prompt.disabled=g.prompt.hidden=enabled
      g.copies.disabled=enabled
    }
    defaults.disabled=enabled
  }
  return { read, snapshot, reset, shoeGroups, showShoeGroups }
}
