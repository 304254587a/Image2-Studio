import { preferredModel, preferredQuality } from './web/options.mjs'
import { readReferences } from './references.mjs'
import { withReferences, checkMapping } from './web/options.mjs'
import { batchCommands, batchRun } from './batch-client.mjs'
import { readFile, writeFile, lstat, stat } from 'node:fs/promises'
import { join, resolve, dirname, extname } from 'node:path'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { detectFormat } from './images.mjs'
import { formats, textByteLimit, decodePrompt } from './web/options.mjs'

const help = `在 image2-studio 目录运行 node scripts/client.mjs 加以下命令
  status                 当前账号通道和任务状态
  models                 当前通道的模型列表
  jobs                   近期任务，含编号、状态和实际格式
  generate --file "提示词.txt" --out "结果.png"
    [--provider key|codex] [--model gpt-image-2.6-sunburst] [--size 1024x1024]
    [--quality max] [--background auto] [--request-id 自定编号]
  generate、batch、plan 可重复加 --reference "参考图.png"。默认共用，批量可加 --reference-mode shared|line|output|group。
  多图一词用 --reference-mode group --reference-counts 2,3，或只填每组相同的张数。每组 1–8 张。
  模板用 --mode lines --file "模板.txt" --variables "变量.json"。变量写成 {{主体}}，值按行对齐，单值共用。
  --file 支持 UTF-8 CSV、TSV，自动识别提示词列，或 --prompt-column 列名。--variables 也支持带表头的 CSV、TSV。
  plan 可加 --show-prompts 查看展开文本，默认隐藏。
  batch --mode repeat --count 4 --file "单条.txt" --provider codex --size 1536x1024 [--wait]
  batch --mode lines --file "逐行.txt" --provider codex --format png [--wait]
  plan --mode selling --file "商品分组.json" --show-prompts
  plan --mode smart --file "多组套图.json" --show-prompts
  plan --mode combined --file "分组共图.json"
  plan --mode separate --file "逐组.txt" --reference-counts 3,2 --copies 2 --group-copies 2,4 --reference-dir "图片文件夹"
  分组逐图每个非空行一组，图片按组依次分配，每次只用一张。--copies 为默认每图张数，--group-copies 逐组覆盖。
  plan --mode shoes --file "多款白底图.json" --portrait 1 --square 1
  plan --mode shoes --reference "白底图.png" --portrait 1 --square 1 [--together] [--captions]
  鞋类每套 5 张，默认每张一款、竖版 1 套、方图 0 套。可加 --scene 街角散步、--extra "拍摄要求" 或 --no-trim。
  提交时把 plan 改为 batch 并指定 --provider。默认只生成图片。
  plan --mode lines --file "逐行.txt" [--copies 2] [--dedupe]    本地预览，不提交
  plan / batch --mode lines --file "逐行.txt" --reference-dir "参考图文件夹"
    仅读取顶层静态 PNG、JPEG、WebP，按文件名数字排序。先查看 plan 的 folder_files 和 reference_mapping。
    用 --reference-order 2,1,3 手动指定每条提示词对应的清单序号，序号从 1 开始，不重复。
    batch 可加 --reference-check 预览校验值，防止图片、顺序或提示词变化后误提交。
  plan、batch、resume、retry 可指定正整数，例如 --concurrency 8。默认 1，继续或重试沿用原值。限流恢复前不可调高。
  plan 与 batch 支持 --start-at "2030-08-01T21:00:00+08:00" 单次预约，省略时区使用电脑本地时间。单张用 repeat --count 1。
  同样支持 --interval 5 或 --interval-min 3 --interval-max 8，单位秒。默认间隔 0。
  间隔按全批相邻请求的开始时间计算。临时限流自动降低并发并等待，额度异常会停止。
  大型任务自动分段，每段 50 张，合计最多 5000 张。大图逐张加密暂存，到生成时校验与压缩，plan 不提交图片。
  逐行 batch 同样支持 --copies 每行张数 和 --dedupe 去重。默认每行一张，保留重复行。
  batches | progress --id 批次编号 [--filter all|pending|saved|issues] | watch --id 批次编号
  omit --id 批次编号 --index 序号   暂停后移除一个排队项，不改变其他编号
  resume [--id 批次编号] [--wait]  续跑唯一暂停的批次，跳过已保存和结果未知的图片
  logs --id 批次编号      查看最近 100 条运行记录及完整日志文件位置
  pause | cancel | retry  均须 --id 批次编号，retry 可加 --index 序号
  skip --id 批次编号 --index 序号   跳过已发出但未收到结果的任务
  resubmit --id 批次编号 --index 序号 --confirm-charge   仅确认需要再次计费时重发待核对项
  replace --id 批次编号 --index 成品序号 --reference "新图片.png" 仅修复异常参考图，核对后另行 retry
  zip --id 批次编号 --out "本批.zip"
  download --id 任务编号 --out "新文件.png" [--original]
默认保存所选尺寸，--original 仅供下载未经调整的上游原图。尺寸 auto 保留上游尺寸。
生成可能计费。提交后中断请先执行 jobs，再用 download 保存，不要直接重新生成。`

export async function run(
  args,
  { dir = join(process.env.LOCALAPPDATA, 'Image2Studio'), port = 4183 } = {},
) {
  const optionNames = [
    'file',
    'out',
    'model',
    'size',
    'quality',
    'format',
    'id',
    'background',
    'provider',
    'request-id',
    'count',
    'mode',
    'index',
    'copies',
    'concurrency',
    'interval',
    'start-at',
    'interval-min',
    'interval-max',
    'filter',
    'prompt-column',
    'variables',
    'reference-counts',
    'group-copies',
    'reference-dir',
    'reference-order',
    'reference-check',
    'portrait', 'square', 'scene', 'extra',
  ]
  const options = Object.fromEntries(optionNames.map((k) => [k, { type: 'string' }]))
  const { values: v, positionals: cmd } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ...options,
      together: { type: 'boolean' },
      captions: { type: 'boolean' },
      'no-trim': { type: 'boolean' },
      reference: { type: 'string', multiple: true },
      'reference-mode': { type: 'string' },
      'show-prompts': { type: 'boolean' },
      wait: { type: 'boolean' },
      dedupe: { type: 'boolean' },
      'confirm-charge': { type: 'boolean' },
      original: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (v.help || args.length === 0) {
    console.log(help)
    return
  }
  const action = cmd[0]
  if (['portrait','square','scene','extra','together','captions','no-trim'].some(k => v[k] !== undefined)
      && (!['batch','plan'].includes(action) || v.mode !== 'shoes'))
    throw Error('鞋类套图参数请配合 plan 或 batch --mode shoes 使用。')
  if (v['group-copies'] !== undefined && (v.mode !== 'separate' || !['batch','plan'].includes(action)))
    throw Error('--group-copies 只适用于分组逐图。')
  if (v['show-prompts'] && action !== 'plan') throw Error('--show-prompts 仅用于 plan。')
  if (
    v.variables !== undefined ||
    v['prompt-column'] !== undefined ||
    v['reference-counts'] !== undefined
  ) {
    if (!['plan', 'batch'].includes(action)) throw Error('只有预览和新建批次支持变量和分组。')
    if (v.mode === undefined) v.mode = 'lines'
    if (v['reference-counts'] !== undefined && v['reference-mode'] !== 'group' && v.mode !== 'separate')
      throw Error('分组张数请配合 --reference-mode group 使用。')
  }
  if (
    v['reference-dir'] !== undefined ||
    v['reference-order'] !== undefined ||
    v['reference-check'] !== undefined
  ) {
    if (!['plan', 'batch'].includes(action) || !v['reference-dir'])
      throw Error('请在 plan 或 batch 中使用 --reference-dir 指定图片文件夹。')
    if (v['reference-check'] !== undefined && action !== 'batch')
      throw Error('--reference-check 只适用于 batch。')
    if (v.mode === undefined) v.mode = 'lines'
  }
  if (
    (v.reference || v['reference-mode'] !== undefined) &&
    !['generate', 'batch', 'plan', 'replace'].includes(action)
  )
    throw Error('仅新建和预览可指定参考图，继续和重试沿用原图。')
  if (v.original && action !== 'download') throw Error('--original 只适用于 download。')
  if (
    !['status', 'models', 'jobs', 'generate', 'download', ...batchCommands].includes(action) ||
    cmd.length !== 1
  )
    throw Error(help)
  if (
    !batchCommands.includes(action) &&
    [
      'count',
      'index',
      'mode',
      'wait',
      'confirm-charge',
      'copies',
      'filter',
      'dedupe',
      'concurrency',
      'interval',
      'start-at',
      'interval-min',
      'interval-max',
    ].some((k) => v[k] !== undefined)
  )
    throw Error('批量参数请使用 batch 命令。')
  if (action === 'generate' && v.id != null) throw Error('按任务编号取图请使用 download。')
  if (action === 'plan') return batchRun(action, v)
  const key = await readFile(join(dir, 'runtime.key'), 'utf8').catch(() => null)
  if (!key) throw Error('请先启动 Image 2 Studio。')
  const warmDeadline = Date.now() + 35000
  const api = async (path, body, requestId) => {
    const headers = { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }
    if (body instanceof FormData) delete headers['Content-Type']
    if (body instanceof Blob) headers['Content-Type'] = 'application/octet-stream'
    if (requestId) headers['Idempotency-Key'] = requestId
    let r
    try {
      r = await fetch('http://127.0.0.1:' + port + '/v1/' + path, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        headers,
        body:
          body instanceof FormData || body instanceof Blob
            ? body
            : body
              ? JSON.stringify(body)
              : undefined,
        signal: AbortSignal.timeout(path.endsWith('/zip') ? 600000 : 30000),
      })
      if (r.ok && path.endsWith('/zip')) return r
      if (r.ok && /\/(image|original)$/.test(path)) return Buffer.from(await r.arrayBuffer())
    } catch {
      throw Error(
        body
          ? batchCommands.includes(action)
            ? '未收到批次确认，请先用 batches 核对进度，避免重复提交。'
            : '未收到提交确认。请先执行 jobs 查找任务，避免重复计费。'
          : '本机连接中断。请检查启动窗口，执行 jobs 查看近期任务。',
      )
    }
    const d = await r.json().catch(() => {
      throw Error('本机响应不完整。请执行 jobs 查找任务。')
    })
    if (!r.ok) throw Error(d.error?.message || '本机请求失败。')
    if (path === 'status' && !body && d.warming_up && !['status', 'models', 'jobs'].includes(action)) {
      if (Date.now() >= warmDeadline) throw Error('工作台仍在连接网关，请稍后核对状态。没有提交新请求。')
      await wait(500)
      return api('status')
    }
    return d
  }
  if (batchCommands.includes(action)) return batchRun(action, v, api)
  if (['status', 'models', 'jobs'].includes(action)) {
    const data = await api(action === 'jobs' ? 'images/jobs' : action)
    console.log(JSON.stringify(data))
    return data
  }
  if (!v.out) throw Error('需要 --out 输出文件。')
  const out = resolve(v.out)
  try {
    await lstat(out)
    throw Error('输出文件已存在，请换一个文件名。')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const normalize = (s) => s.toLowerCase().replace(/^jpg$/, 'jpeg')
  const fmt = normalize(extname(out).slice(1))
  if (!formats.includes(fmt)) throw Error('请使用 PNG、JPEG 或 WebP 文件名。')
  if (v.format != null && normalize(v.format) !== fmt) throw Error('输出格式与文件扩展名不符。')
  if (
    !(await stat(dirname(out))
      .then((s) => s.isDirectory())
      .catch(() => false))
  )
    throw Error('输出目录不存在。')
  let id = v.id
  if (action === 'generate') {
    if (!v.file) throw Error('需要 --file 提示词文本。')
    const file = await stat(v.file)
    if (!file.isFile() || file.size > textByteLimit)
      throw Error('请选择 1 MB 以内的 UTF-8 文本文件。')
    const prompt = decodePrompt(await readFile(v.file))
    const refs = await readReferences(v.reference)
    const mode = v['reference-mode'] ?? (refs.length ? 'shared' : undefined)
    checkMapping(mode, refs.length)
    const state = await api('status')
    if (!state.connected) throw Error('请打开 http://127.0.0.1:' + port + '/#/oauth 完成连接。')
    if (v.provider != null && v.provider !== state.provider)
      throw Error('通道不符，已取消提交。请先用 status 确认当前连接。')
    const requestId = v['request-id'] ?? randomUUID()
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(requestId))
      throw Error('请求编号仅可用 1–128 位英文字母、数字、点、下划线、冒号或连字符。')
    console.log('请求编号 ' + requestId)
    const { job } = await api(
      'images/jobs',
      withReferences(
        {
          reference_mode: mode,
          model: v.model ?? preferredModel,
          provider: state.provider,
          connection_id: state.connection_id,
          prompt,
          size: v.size,
          quality: v.quality ?? preferredQuality(v.model),
          background: v.background,
          output_format: fmt,
        },
        refs,
      ),
      requestId,
    )
    id = job.id
    console.log('任务编号 ' + id)
  }
  if (!/^[0-9a-f-]{36}$/.test(id || '')) throw Error('任务编号无效。')
  for (let n = 0; n < 315; n++) {
    const { job } = await api('images/jobs/' + id)
    if (job.status === 'succeeded') {
      const bytes = await api('images/jobs/' + id + (v.original ? '/original' : '/image'))
      const found = detectFormat(bytes)
      if (found !== fmt)
        throw Error('请用 download --id ' + id + ' --out "结果.' + found + '" 保存实际格式。')
      await writeFile(out, bytes, { flag: 'wx' })
      if (job.actual_size)
        console.log(
          v.original
            ? '上游原图 ' + job.source_size
            : '输出 ' + job.actual_size + (job.resized ? '（上游 ' + job.source_size + '）' : ''),
        )
      console.log(out)
      return
    }
    if (job.status !== 'running') throw Error(job.error || '任务未完成。')
    await wait(2000)
  }
  throw Error('等待超时，请先执行 jobs 查看任务，不要重复提交。')
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)
  run(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
