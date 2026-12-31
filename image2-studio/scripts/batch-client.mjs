import { dialogueModel, sellingPrompt, seriesMode, seriesPlan } from './web/smart.mjs'
import { separatePlan } from './web/separate.mjs'
import { shoePlan, scenes, shoePrompt, angles } from './web/shoes.mjs'
import { preferredModel, preferredQuality } from './web/options.mjs'
import { directoryReferences } from './reference-directory.mjs'
import { submitWithFiles } from './web/submit-files.mjs'
import { lazySet, partSize } from './web/options.mjs'
import { fileSources, validated } from './references.mjs'
import { expandTemplate, tableRows, tableVariables, promptColumn } from './web/templates.mjs'
import { checkMapping, refModes, groupCounts } from './web/options.mjs'
import { readFile, stat, open, unlink } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { resolve, extname, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { params } from './images.mjs'
import {
  decodePrompt,
  textByteLimit,
  checkedConcurrency,
  concurrencyValue,
  checkedInterval,
  intervalLabel,
  timingLabel,
  planBatch,
  matchesFilter,
} from './web/options.mjs'

export const batchCommands = [
  'batch',
  'plan',
  'omit',
  'batches',
  'progress',
  'watch',
  'logs',
  'pause',
  'resume',
  'cancel',
  'retry',
  'skip',
  'resubmit',
  'replace',
  'zip',
]
const endpoint = 'batches'
const detail = (b) => {
  console.log(JSON.stringify(b))
  return b
}
const active = (b) => ['running', 'pausing', 'cancelling'].includes(b.status)
async function watch(b, api) {
  let last
  for (;;) {
    const line =
      b.status +
      (b.reference_count
        ? ' · ' + refModes[b.reference_mode] + ' ' + b.reference_count + ' 张'
        : '') +
      ' · ' +
      b.completed +
      '/' +
      b.total +
      ' · ' +
      Math.floor((100 * b.completed) / b.total) +
      '% · 待生成 ' +
      b.waiting +
      ' · 成功 ' +
      b.succeeded +
      ' · 失败 ' +
      b.failed +
      (b.uncertain ? ' · 待核对 ' + b.uncertain : '') +
      (b.missing ? ' · 文件异常 ' + b.missing : '') +
      (b.parts > 1 ? ' · 分段 ' + b.part + '/' + b.parts : '') +
      ' · 并发 ' +
      b.in_flight +
      '/' +
      b.concurrency +
      ' · ' +
      intervalLabel(b.interval) +
      (b.rate_limit_count ? ' · 已限流 ' + b.rate_limit_count + ' 次' : '') +
      (timingLabel(b) ? ' · ' + timingLabel(b) : '') +
      (b.running ? ' · 正在生成第 ' + b.running_indices.join('、') + ' 张' : '') +
      (b.pause_reason && b.status === 'paused' ? ' · ' + b.pause_reason : '')
    if (line !== last) {
      console.log(line)
      last = line
    }
    if (!active(b)) return detail(b)
    await wait(1500)
    b = (await api(endpoint + '/' + b.id)).batch
  }
}
export async function batchRun(action, v, api) {
  const shoeMode = v.mode === 'shoes' && ['plan', 'batch'].includes(action)
  const separate = v.mode === 'separate' && ['plan','batch'].includes(action)
  const series = seriesMode(v.mode) && ['plan','batch'].includes(action)
  const allowed = series
    ? ['mode','file','model','size','format','quality','background','concurrency','start-at',
       ...(action==='plan'?['show-prompts']:['provider','request-id','wait'])]
    : separate
    ? ['mode','file','copies','group-copies','reference-counts','reference','reference-dir',
       'reference-order','reference-check','model','quality','format','size','background','concurrency','start-at',
       'prompt-column', ...(action === 'plan' ? ['show-prompts'] : ['provider','request-id','wait'])]
    : shoeMode
    ? ['mode', 'file', 'portrait', 'square', 'together', 'captions', 'no-trim', 'scene', 'extra',
       'concurrency', 'start-at', 'reference', 'model', 'format', 'quality',
       ...(action === 'plan' ? ['show-prompts'] : ['provider', 'request-id', 'wait'])]
    : action === 'replace'
      ? ['id', 'index', 'reference']
      : action === 'progress'
        ? ['id', 'filter']
        : action === 'plan'
          ? [
              'mode',
              'count',
              'copies',
              'concurrency',
              'dedupe',
              'size',
              'model',
              'format',
              'quality',
              'background',
              'file',
            ]
          : action === 'omit' || action === 'skip'
            ? ['id', 'index']
            : action === 'resubmit'
              ? ['id', 'index', 'confirm-charge', 'wait']
              : action === 'batch'
                ? [
                    'mode',
                    'copies',
                    'concurrency',
                    'dedupe',
                    'file',
                    'count',
                    'provider',
                    'model',
                    'size',
                    'quality',
                    'format',
                    'background',
                    'request-id',
                    'wait',
                  ]
                : action === 'batches'
                  ? []
                  : action === 'zip'
                    ? ['id', 'out']
                    : action === 'retry'
                      ? ['id', 'index', 'wait', 'concurrency']
                      : action === 'resume'
                        ? ['id', 'wait', 'concurrency']
                        : ['id']
  if (!shoeMode && !separate && !series && ['plan', 'batch'].includes(action))
    allowed.push(
      'start-at',
      'prompt-column',
      'variables',
      'show-prompts',
      'reference-counts',
      'reference',
      'reference-mode',
      'reference-dir',
      'reference-order',
      'reference-check',
    )
  if (['plan', 'batch', 'resume', 'retry'].includes(action))
    allowed.push('interval', 'interval-min', 'interval-max')
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw Error('此命令不支持 --' + k)
  const fixed = v.interval,
    min = v['interval-min'],
    max = v['interval-max']
  let interval
  if (fixed !== undefined || min !== undefined || max !== undefined) {
    const seconds = (value) => {
      if (!/^\d+(?:\.\d{1,3})?$/.test(value ?? ''))
        throw Error('请填写间隔秒数。随机间隔需同时提供 --interval-min 和 --interval-max。')
      return Number(value)
    }
    if (fixed !== undefined && (min !== undefined || max !== undefined))
      throw Error('固定间隔与随机间隔不能同时设置。')
    interval = checkedInterval(
      fixed !== undefined
        ? { mode: 'fixed', seconds: seconds(fixed) }
        : { mode: 'random', min: seconds(min), max: seconds(max) },
    )
  }
  const concurrency =
    v.concurrency === undefined ? undefined : checkedConcurrency(concurrencyValue(v.concurrency))
  if (action === 'batches' || (action === 'resume' && !v.id)) {
    const list = await api(endpoint)
    if (action === 'batches') return detail(list)
    if (list.queue_error) throw Error(list.queue_error)
    const pending = list.batches.filter((b) => b.status === 'paused' && b.waiting > 0)
    if (pending.length !== 1)
      throw Error('没有唯一可续跑的批次，请先使用 batches 核对连接、批次和待核对项。')
    v.id = pending[0].id
  }
  async function submitBatch(input, refs) {
    const state = await api('status')
    if (!state.connected || !['codex', 'key'].includes(v.provider) || v.provider !== state.provider)
      throw Error('请连接账号并用 --provider 指明当前通道 codex 或 key。')
    const key = v['request-id'] ?? randomUUID()
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) throw Error('请求编号无效。')
    const body = {
      ...input,
      model: v.model ?? preferredModel,
      size: v.size,
      output_format: v.format === 'jpg' ? 'jpeg' : v.format,
      quality: v.quality ?? preferredQuality(v.model),
      background: v.background,
      provider: state.provider,
      connection_id: state.connection_id,
    }
    const { batch } = refs.length
      ? await submitWithFiles(
          (path, data, commit) => api(path.slice(1), data, commit ? key : undefined),
          body,
          refs,
          (i, n, done) => {
            if (process.stderr.isTTY && (i === 1 || i === n || i % 25 === 0))
              console.error(done ? '已完成本机加密暂存，正在提交' : '本机暂存 ' + i + ' / ' + n)
          },
        )
      : await api(endpoint, body, key)
    if (!v.wait) return detail(batch)
    console.log('批次编号 ' + batch.id)
    return watch(batch, api)
  }
  if (action === 'batch' || action === 'plan') {
    let start_at
    if (v['start-at'] !== undefined) {
      const raw = v['start-at'].trim().replace(' ', 'T')
      const parts =
        /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)?$/.exec(
          raw,
        )
      start_at = Date.parse(raw)
      const stamp = new Date(start_at)
      if (
        !parts ||
        !Number.isFinite(start_at) ||
        new Date(parts[1] + 'T00:00:00Z').toISOString().slice(0, 10) !== parts[1] ||
        (!parts[5] && (stamp.getHours() !== +parts[2] || stamp.getMinutes() !== +parts[3]))
      )
        throw Error('请用 --start-at 指定有效日期时间，如 2030-08-01T21:00:00+08:00。')
      if (start_at <= Date.now()) throw Error('预约时间必须晚于当前时间。')
    }
    if (series) {
      if (!v.file || (await stat(v.file)).size>6*textByteLimit) throw Error('请用 --file 指定 6 MiB 内的 JSON 文件。')
      if (v.mode==='selling' && ['model','quality','size','background','format'].some(k=>v[k]!==undefined))
        throw Error('AI 卖点主图使用固定对话模型和原始方图 PNG，请移除图片模型与尺寸参数。')
      const doc=JSON.parse((await readFile(v.file,'utf8')).replace(/^\uFEFF/,''))
      if (!Array.isArray(doc?.groups)) throw Error('JSON 需要 groups 数组。')
      const paths=[]
      const groups=doc.groups.map((g,n)=>{
        if (!Array.isArray(g?.references) || g.references.length>8 ||
            g.references.some(p=>typeof p!=='string' || !isAbsolute(p))) throw Error('第 '+(n+1)+' 组需要参考图绝对路径数组，最多 8 张。')
        paths.push(...g.references)
        return {prompt:g.prompt,references:g.references.length,copies:g.copies,common:g.common,themes:g.themes}
      })
      const input={mode:v.mode,reference_mode:v.mode,groups,copies:doc.copies,style:doc.style,lock:doc.lock,
        concurrency,interval,start_at}
      const plan=seriesPlan(input,paths.length)
      const refs=await fileSources(paths)
      if (action==='plan' && v.mode==='selling') return detail({mode:v.mode,model:dialogueModel,total:plan.total,requests:plan.ranges.length,
        ranges:plan.ranges.map(r=>({...r,reference_indices:plan.labels[r.first-1].reference_indices,
          ...(v['show-prompts']?{prompt:sellingPrompt(plan.prompts[r.first-1])}:{})}))})
      const settings=params({model:v.model??preferredModel,quality:v.quality??preferredQuality(v.model),
        output_format:v.format==='jpg'?'jpeg':v.format,size:v.size,background:v.background,prompt:plan.prompts[0]})
      delete settings.prompt
      if (action==='plan') return detail({...settings,mode:v.mode,total:plan.total,ranges:plan.ranges,
        concurrency:plan.concurrency,interval:plan.interval,start_at,lock:input.lock??true,
        items:plan.labels.map((r,n)=>({...r,index:n+1,...(v['show-prompts']?{prompt:plan.prompts[n]}:{})}))})
      return submitBatch(input,refs)
    }
    if (v.mode === 'shoes') {
      let groups, paths=v.reference
      if (v.file) {
        if (v.reference || v.together || (await stat(v.file)).size>6*textByteLimit)
          throw Error('分款文件需小于 6 MiB，请勿同时指定 --reference 或 --together。')
        const doc=JSON.parse((await readFile(v.file,'utf8')).replace(/^\uFEFF/,''))
        if (!Array.isArray(doc?.groups)) throw Error('请按鞋款提供 groups 数组。')
        paths=[]
        groups=doc.groups.map(g=>{
          if (!Array.isArray(g?.references) || g.references.length>7 ||
              g.references.some(p=>typeof p!=='string' || !isAbsolute(p))) throw Error('每款需提供 1–7 张白底图绝对路径。')
          paths.push(...g.references)
          return {references:g.references.length,extra:g.prompt??''}
        })
      }
      const refs = await fileSources(paths)
      const scene = v.scene === undefined ? -1 : scenes.findIndex(([name]) => name === v.scene)
      if (v.scene !== undefined && scene < 0)
        throw Error('可选场景为 ' + scenes.map(s => s[0]).join('、') + '。')
      const sets = (v) => /^\d+$/.test(v) ? Number(v) : NaN
      const input = {
        mode: 'shoes', start_at, concurrency, interval,
        shoes: {
          portrait: sets(v.portrait ?? '1'), square: sets(v.square ?? '0'),
          together: !!v.together, captions: !!v.captions, trim: !v['no-trim'],
          scene, groups, extra: v.extra ?? '',
        },
      }
      const plan = shoePlan(input, refs.length)
      const { prompt, size, ...settings } = params({
        model: v.model ?? preferredModel, quality: v.quality ?? preferredQuality(v.model),
        output_format: v.format === 'jpg' ? 'jpeg' : v.format, prompt:'鞋类套图', background:'opaque',
      })
      if (action === 'plan') {
        return detail({
          mode:'shoes', ...settings, start_at, products:plan.products,
          total:plan.total, captions:v.captions ? plan.sets.length : 0,
          concurrency:plan.concurrency, interval:plan.interval, trim:plan.config.trim,
          reference_count:refs.length, deferred_validation:true,
          angles:angles.map(a => a[0]),
          reference_mapping: plan.sets.map(set => ({
            ...set, scene:scenes[set.style][0],
            reference_indices:set.indices ?? (v.together ? refs.map((_,n)=>n+1) : [set.product]),
            prompts:v['show-prompts'] ? angles.map((_,k)=>shoePrompt(set,k,[plan.config.extra,groups?.[set.product-1].extra].filter(Boolean).join('。'))) : undefined,
          })),
        })
      }
      return submitBatch(input, refs)
    }
    if (!v.file || !['repeat', 'lines','separate'].includes(v.mode))
      throw Error('请指定 --file 和 --mode repeat、lines 或 separate。')
    if (v.mode === 'lines' && v.count != null) throw Error('逐行模式不需要 --count。')
    const f = await stat(v.file)
    if (!f.isFile() || f.size > textByteLimit) throw Error('请使用 1 MiB 以内的 UTF-8 文件。')
    let prompt = decodePrompt(await readFile(v.file), v.mode !== 'repeat')
    const tableFormat = (path) => extname(path).toLowerCase().slice(1)
    const tableFile = (path) => ['csv', 'tsv'].includes(tableFormat(path))
    if (tableFile(v.file)) {
      if (v.mode === 'repeat') throw Error('从表格导入请使用 --mode lines 或 separate。')
      prompt = promptColumn(tableRows(prompt, tableFormat(v.file)), v['prompt-column'])
    } else if (v['prompt-column'] !== undefined)
      throw Error('--prompt-column 需要 CSV 或 TSV 文件。')
    if (separate) {
      const lines = prompt.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
      const numbers = (s, key) => {
        const values = s.split(/[,，]/).map(x=>x.trim())
        if (!values.every(x=>/^[0-9]+$/.test(x) && Number(x)>0 && Number(x)<=5000) ||
            (values.length !== 1 && values.length !== lines.length))
          throw Error(key + ' 请填一个正整数或按提示词顺序填 ' + lines.length + ' 个正整数。')
        return values.length === 1 ? Array(lines.length).fill(+values[0]) : values.map(Number)
      }
      const counts = v['reference-counts'] !== undefined
        ? numbers(v['reference-counts'],'--reference-counts')
        : lines.length === 1 && !v['reference-dir'] ? [v.reference?.length ?? 0] : null
      if (!counts) throw Error('多组或文件夹导入请用 --reference-counts 指定每组底图张数，例如 3,2。')
      const per = v['group-copies'] === undefined ? [] : numbers(v['group-copies'],'--group-copies')
      const input = {
        mode:'separate', start_at, concurrency, interval, reference_mode:'separate',
        copies:v.copies === undefined ? 1 : concurrencyValue(v.copies),
        groups:lines.map((prompt,i)=>({ prompt, references:counts[i], copies:per[i] })),
      }
      const plan = separatePlan(input)
      const folderPlan = { mode:'lines', groups:plan.mapping.map(r=>({
        line:r.group, first:r.first, last:r.last,
        ...(r.position === 1 ? { text:lines[r.group-1] } : {}),
      })) }
      const folder = v['reference-dir'] ? await directoryReferences(v,folderPlan,action==='plan') : null
      const refs = folder ? folder.refs : await fileSources(v.reference)
      if (refs && plan.mapping.length !== refs.length)
        throw Error('按分组共需要 ' + plan.mapping.length + ' 张参考图，当前为 ' + refs.length + ' 张。')
      const { prompt:unused, ...settings } = params({prompt:lines[0],model:v.model??preferredModel,
        size:v.size,quality:v.quality??preferredQuality(v.model),background:v.background,
        output_format:v.format==='jpg'?'jpeg':v.format})
      if (action === 'plan') return detail({
        ...settings,...folder?.listing,mode:'separate',reference_mode:'separate',ready:!!refs,
        total:plan.total,groups:plan.ranges,concurrency:plan.concurrency,interval:plan.interval,start_at,
        reference_count:refs?.length ?? folder?.listing.reference_count, deferred_validation:true,
        reference_mapping:plan.mapping.map((r,i)=>({
          ...(folder ? folder.listing.reference_mapping[i] : { reference_indices:[r.reference_index] }), ...r
        })),
        prompts:v['show-prompts'] ? lines : undefined,
      })
      return submitBatch(input,refs)
    }
    if (v.variables !== undefined) {
      if (v.mode !== 'lines') throw Error('批量替换变量请用 --mode lines。')
      let vars
      try {
        const meta = await stat(v.variables)
        if (!meta.isFile() || meta.size > textByteLimit) throw Error()
        const raw = decodePrompt(await readFile(v.variables), true)
        vars = tableFile(v.variables)
          ? tableVariables(tableRows(raw, tableFormat(v.variables)), prompt)
          : JSON.parse(raw)
      } catch (e) {
        if (e.message && !e.code && !(e instanceof SyntaxError)) throw e
        throw Error('请提供 1 MiB 以内的 UTF-8 JSON、CSV 或 TSV 变量文件。')
      }
      prompt = expandTemplate(prompt, vars)
    }
    if (v.mode === 'repeat' && (v.copies !== undefined || v.dedupe))
      throw Error('同词多图请用 --count 指定张数。')
    const input = {
      start_at,
      mode: v.mode,
      concurrency,
      interval,
      prompt,
      count: v.count === undefined ? undefined : Number(v.count),
      copies: v.copies === undefined ? undefined : Number(v.copies),
      dedupe: v.dedupe,
    }
    const parsed = planBatch(input)
    const { groups, ...totals } = parsed
    if (start_at) {
      totals.start_at = start_at
      totals.start_local = new Date(start_at).toLocaleString('zh-CN', { hour12: false })
    }
    totals.parts = Math.ceil(parsed.total / partSize)
    totals.part_size = partSize
    if (action === 'plan' && v['show-prompts']) totals.prompts = groups.map((g) => g.text)
    const directory =
      v['reference-dir'] !== undefined
        ? await directoryReferences(v, parsed, action === 'plan')
        : null
    const refs = directory ? (directory.refs ?? []) : await fileSources(v.reference)
    if (directory && action === 'plan' && !directory.listing.ready)
      return detail({ ...totals, ...directory.listing, groups: groups.map(({ text, ...g }) => g) })
    const deferred =
      refs.length > 0 && (lazySet(refs) || parsed.total > partSize || prompt.length > 32000)
    const mode = v['reference-mode'] ?? (directory ? 'line' : refs.length ? 'shared' : undefined)
    if (mode === 'group') {
      input.reference_counts = groupCounts(v['reference-counts'], groups.length, refs.length)
      totals.reference_counts = input.reference_counts
    }
    const ranges = checkMapping(mode, refs.length, parsed, input.reference_counts)
    if (refs.length) {
      input.reference_mode = mode
      if (action === 'plan') {
        totals.deferred_validation = deferred
        totals.reference_bytes = refs.reduce((v, f) => v + f.size, 0)
        totals.reference_files = deferred
          ? refs.map((f) => ({ bytes: f.size, pending: true }))
          : (await validated(refs)).map((r) => r.details)
        if (directory) Object.assign(totals, directory.listing)
        else
          totals.reference_mapping = groups.map((g) => ({
            line: g.line,
            first: g.first,
            last: g.last,
            reference_indices: ranges
              ? ranges[Math.floor((g.first - 1) / parsed.per)]
              : mode === 'line'
                ? [Math.floor((g.first - 1) / parsed.per) + 1]
                : mode === 'output'
                  ? Array.from({ length: g.last - g.first + 1 }, (_, k) => g.first + k)
                  : refs.map((_, j) => j + 1),
          }))
      }
      totals.reference_mode = mode
      totals.reference_count = refs.length
      totals.reference_indices = Array.from({ length: parsed.total }, (_, i) =>
        ranges
          ? ranges[Math.floor(i / parsed.per)]
          : mode === 'line'
            ? [Math.floor(i / parsed.per) + 1]
            : mode === 'output'
              ? [i + 1]
              : refs.map((_, j) => j + 1),
      )
    }
    const { prompt: omit, ...settings } = params({
      ...input,
      prompt: groups[0].text,
      model: v.model ?? preferredModel,
      size: v.size,
      quality: v.quality ?? preferredQuality(v.model),
      background: v.background,
      output_format: v.format === 'jpg' ? 'jpeg' : v.format,
    })
    if (action === 'plan')
      return detail({ ...totals, ...settings, groups: groups.map(({ text, ...g }) => g) })
    return submitBatch(input, refs)
  }
  if (!/^[a-f0-9-]{36}$/.test(v.id || '')) throw Error('请指定有效的 --id 批次编号。')
  const path = endpoint + '/' + v.id
  if (action === 'logs') return detail(await api(path + '/logs'))
  if (action === 'replace') {
    const index = Number(v.index)
    if (!Number.isInteger(index) || index < 1 || v.reference?.length !== 1)
      throw Error('请指定 --index 成品序号和一张 --reference。')
    const files = await fileSources(v.reference)
    const state = await api('status')
    const { batch } = await submitWithFiles(
      (url, body, final) => api(final ? path + '/replace' : url.slice(1), body),
      { index, connection_id: state.connection_id, provider: state.provider },
      files,
    )
    return detail(batch)
  }
  if (action === 'zip') {
    if (!v.out || extname(v.out).toLowerCase() !== '.zip') throw Error('请用 --out 指定 ZIP 路径。')
    const out = resolve(v.out)
    const file = await open(out, 'wx').catch(() => {
      throw Error('请选择可写目录和未使用的文件名。')
    })
    try {
      const response = await api(path + '/zip')
      if (response.headers.get('content-type') !== 'application/zip') throw Error('未收到 ZIP。')
      await pipeline(response.body, file.createWriteStream())
      const bytes = (await stat(out)).size
      if (!bytes || bytes !== Number(response.headers.get('content-length')))
        throw Error('ZIP 不完整。')
      return detail({ id: v.id, out, bytes })
    } catch (e) {
      await file.close().catch(() => {})
      await unlink(out).catch(() => {})
      throw e
    }
  }
  const read = action === 'progress' || action === 'watch'
  const index = v.index == null ? undefined : Number(v.index)
  if (index !== undefined && (!Number.isInteger(index) || index < 1))
    throw Error('请指定从 1 开始的失败项序号。')
  if (['omit', 'skip', 'resubmit'].includes(action) && index === undefined)
    throw Error('需要指定 --index 任务序号。')
  if (action === 'resubmit' && !v['confirm-charge'])
    throw Error('重发可能重复计费，请核对后明确指定 --confirm-charge。')
  const { batch } = read
    ? await api(path)
    : await api(path + '/' + action, {
        index,
        concurrency,
        interval,
        confirm_charge: v['confirm-charge'],
      })
  if (v.filter !== undefined) batch.items = batch.items.filter((i) => matchesFilter(i, v.filter))
  return action === 'watch' || v.wait ? watch(batch, api) : detail(batch)
}
