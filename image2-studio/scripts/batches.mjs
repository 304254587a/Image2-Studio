import { requestSet, sellingTarget } from './responses.mjs'
import { dialogueModel, seriesMode, seriesPlan, guideText } from './web/smart.mjs'
import { expandSeparate } from './web/separate.mjs'
import { planShoes, dispatchable, guideFor, upstreamSize, captionFor } from './shoes.mjs'
import { attachments } from './references.mjs'
import { SourceDrafts, staged, loadAssigned, repairReference } from './sources.mjs'
import { checkMapping, partSize } from './web/options.mjs'
import { randomUUID, createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { join } from 'node:path'
import { QueueStore, terminal, basenameFor, hash } from './checkpoints.mjs'
import { mkdirSync, openSync, closeSync, fsyncSync, writeFileSync, lstatSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { params } from './images.mjs'
import { fail } from './gateway.mjs'
import sharp from 'sharp'
import { intervalMs, onThrottle, setPacing } from './pacing.mjs'
import { planBatch, checkedConcurrency, checkedInterval } from './web/options.mjs'
import { streamZip } from './zip.mjs'
import { BatchLog } from './activity.mjs'
const finalEvent = {
  paused: '已暂停',
  completed: '全部完成',
  review: '需核对',
  cancelled: '已结束',
  partial: '部分失败',
  failed: '批次失败',
}

export function summary(b, details = true) {
  const running = b.items.filter((i) => i.status === 'running').map((i) => i.index)
  const total = b.items.length
  const count = (s) => b.items.filter((i) => i.status === s).length
  const succeeded = count('succeeded'),
    failed = count('failed'),
    cancelled = count('cancelled')
  return {
    id: b.id,
    created: b.created,
    mode: b.options.series ? b.options.series.mode : b.options.separate ? 'separate' : b.options.shoes ? 'shoes' : b.mode,
    group_count: b.options.series?.ranges.length ?? b.options.separate?.length,
    shoe_sizes: b.options.shoes ? [...new Set(b.items.map(i => i.target_size))] : undefined,
    shoe_captions: b.options.shoes?.captions,
    model: b.options.selling ? dialogueModel : b.options.model,
    size: b.options.size,
    output_format: b.options.output_format,
    status: b.status,
    total,
    part_size: partSize,
    parts: Math.ceil(total / partSize),
    part: Math.ceil(
      (b.items.find((i) => i.status === 'running' || i.status === 'waiting')?.index ?? total) /
        partSize,
    ),
    preparing_reference: b.preparing,
    reference_errors: b.items.filter((i) => i.reference_error).length,
    succeeded,
    failed,
    cancelled,
    completed: succeeded + failed + cancelled + count('uncertain') + count('missing'),
    waiting: count('waiting'),
    uncertain: count('uncertain'),
    missing: count('missing'),
    recovered: !!b.recovered,
    log_revision: b.logRevision || 0,
    log_warning: b.logWarning || undefined,
    pause_reason: b.pauseReason,
    elapsed_ms: b.items.reduce((t, i) => t + (i.elapsed_ms || 0), 0),
    running: running[0],
    running_indices: running,
    concurrency: b.concurrency,
    requested_concurrency: b.requested_concurrency,
    start_at: b.start_at,
    scheduled_at:
      b.start_at && !b.last_dispatch_at && b.status === 'running' ? b.start_at : undefined,
    interval: b.interval,
    next_dispatch_at: count('waiting')
      ? Math.max(b.interval_until, b.cooldown_until, b.last_dispatch_at ? 0 : b.start_at || 0)
      : 0,
    cooldown_until: b.cooldown_until,
    probe_pending: b.probe_pending,
    probe_running: b.items.some((i) => i.status === 'running' && i.probe),
    rate_limit_count: b.rate_limit_count,
    in_flight: b.options.selling ? (b.conversations?.size??0) : running.length,
    peak_in_flight: b.peak_in_flight,
    directory: b.dir,
    provider: b.options.provider,
    reference_count: b.refInfo?.files.length || 0,
    reference_mode: b.refInfo?.mode,
    reference_cleanup_warning: b.cleanupWarning || undefined,
    items: details ? b.items.map(({ crc, length, sha256, ...row }) => row) : undefined,
  }
}

function plan(input) {
  let normalized
  let parsed, ranges
  try {
    if (seriesMode(input.mode)) {
      if (!input[staged]) throw Error('请先暂存各组参考图。')
      if ((input.reference_mode !== undefined && input.reference_mode !== input.mode) ||
          ['count','dedupe','prompt','reference_counts','shoes'].some(k => input[k] !== undefined))
        throw Error('请只提交本模式的分组与张数。')
      const { ranges, ...batch } = seriesPlan(input,input[staged].files.length)
      const selling=input.mode==='selling'
      if (selling && input.provider!=='codex') throw Error('AI 卖点主图仅支持 ChatGPT 通道。')
      const { prompt, ...settings } = params({ ...(selling?{size:'auto',output_format:'png'}:input), prompt:batch.prompts[0] })
      if (selling) settings.selling=true
      settings.series = { mode:input.mode, lock:selling?false:(input.lock ?? true), ranges }
      input.reference_mode = input.mode
      return { ...batch, settings, mode:'lines' }
    }
    if (input.mode === 'separate') {
      if (!input[staged]) throw Error('分组逐图需要先在本机暂存参考图。')
      if ((input.reference_mode !== undefined && input.reference_mode !== 'separate') ||
          ['count','dedupe','prompt','reference_counts'].some(k => input[k] !== undefined))
        throw Error('请只使用分组逐图的提示词和参考图配置。')
      const { ranges, ...batch } = expandSeparate(input, input[staged].files.length)
      const { prompt, ...settings } = params({ ...input, prompt:batch.prompts[0] })
      settings.separate = ranges
      input.reference_mode = 'separate'
      return { ...batch, settings, mode:'lines' }
    }
    if (input.mode === 'shoes') {
      if (!input[staged]) throw Error('鞋类套图请使用本机暂存的白底图。')
      const result = planShoes(input, input[staged].files.length)
      input.reference_mode = result.settings.shoes.counts ? 'group' : result.settings.shoes.together ? 'shared' : 'line'
      return result
    }
    parsed = planBatch(input)
    normalized = params({ ...input, prompt: parsed.groups[0].text })
    ranges = checkMapping(
      input.reference_mode,
      (input[staged]?.files ?? input[attachments])?.length || 0,
      parsed,
      input.reference_counts,
    )
  } catch (e) {
    fail(400, e.message)
  }
  const { prompt: unused, ...settings } = normalized
  const prompts = [],
    labels = []
  for (const [index, group] of parsed.groups.entries())
    for (let copy = 1; copy <= parsed.per; copy++) {
      prompts.push(group.text)
      labels.push({
        line: group.line,
        copy,
        group_size: parsed.per,
        reference_indices: ranges?.[index],
        reference_index: ranges
          ? ranges[index][0]
          : input.reference_mode === 'line'
            ? index + 1
            : input.reference_mode === 'output'
              ? prompts.length
              : undefined,
      })
    }
  return {
    prompts,
    labels,
    settings,
    mode: parsed.mode,
    concurrency: parsed.concurrency,
    interval: parsed.interval,
  }
}

// One owner at a time, including while a batch is paused or saving files.
export class Batches {
  constructor(jobs, dir) {
    this.sources = new SourceDrafts(this)
    this.jobs = jobs
    this.dir = dir
    this.root = join(dir, 'batches')
    this.log = new BatchLog(dir)
    this.all = new Map()
    this.active = null
  }
  clear() {
    clearTimeout(this.timer)
    for(const controller of this.active?.conversations??[]) controller.abort()
    this.sources.clear()
    this.all.clear()
    this.store = null
    this.error = null
    this.active = null
  }
  attach() {
    const c = this.jobs.connections
    if (!c.ready || this.attached === c.id) return
    this.clear()
    this.attached = c.id
    try {
      this.store = new QueueStore(this.dir, c)
      const rows = this.store.read(c, this.root)
      this.sources.clean(this.store)
      for (const b of rows) {
        this.all.set(b.id, b)
        if (b.status === 'paused') {
          this.active = b
          this.log.write(b, '加载断点')
          if (b.armed && b.start_at > Date.now()) {
            try {
              c.check(b.options)
              if (b.options.selling) sellingTarget(c)
              else c.target(b.options.model)
              this.prepareRefs(b)
            } catch {
              b.pauseReason = '预约已暂停，请核对当前通道、模型和参考图后继续。'
              this.save()
              continue
            }
            this.run(b, '恢复预约')
          } else if (b.armed) {
            b.pauseReason = '已错过预约时间，未自动提交。确认后可立即继续。'
            this.log.write(b, '错过预约')
            this.save()
          }
        }
      }
    } catch {
      this.error = '无法读取本机断点，已停止提交批量任务。请核对当前 Windows 用户、账号和进度文件。'
    }
  }
  guard() {
    if (this.error) fail(503, this.error)
    if (!this.store || this.store.owner !== this.jobs.connections.queueOwner)
      fail(409, '请连接原账号后再操作批量任务。')
  }
  save() {
    this.guard()
    try {
      this.store.write(this.all)
    } catch {
      if (this.active) {
        this.active.status = 'paused'
        this.active.processing = false
        this.log.write(this.active, '断点保存失败')
      }
      this.error =
        '无法写入批次断点，已停止后续提交。请检查本机磁盘和 Windows 数据保护服务，重开工作台后核对进度。'
      fail(503, this.error)
    }
  }
  list() {
    return [...this.all.values()].reverse().map((b) => summary(b, false))
  }
  get(id) {
    const b = this.all.get(id)
    if (!b) fail(404, '未找到这批任务，请检查编号或到自动保存目录查找成品。')
    return b
  }
  checkFree() {
    if (this.active || this.jobs.current) fail(409, '请先完成或结束当前批次或单图任务。')
  }
  submit(input, key) {
    const { prompts, labels, settings, mode, concurrency, interval } = plan(input)
    this.guard()
    const c = this.jobs.connections
    c.check(input)
    if (settings.selling) sellingTarget(c)
    else c.target(settings.model)
    if (key !== undefined && !/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) fail(400, '请求编号格式无效。')
    const refs = input[attachments]
    const draft = input[staged]
    const refInfo = draft
      ? { mode: input.reference_mode, indexed: true, files: draft.files }
      : refs
        ? {
            mode: input.reference_mode,
            files: refs.map((r) => ({ fmt: r.fmt, hash: r.hash, length: r.bytes.length })),
          }
        : undefined
    const fingerprint = [
      mode,
      prompts.length > partSize
        ? {
            length: prompts.length,
            unique: [...new Set(prompts)],
            order: (() => {
              const map = new Map()
              return prompts.map((p) => {
                if (!map.has(p)) map.set(p, map.size)
                return map.get(p)
              })
            })(),
          }
        : prompts,
      settings,
      c.active,
    ]
    const start = input.start_at
    if (start !== undefined) {
      if (!Number.isSafeInteger(start) || start <= 0 || start > 253402300799999)
        fail(400, '预约时间必须为有效的毫秒时间戳。')
      fingerprint.push({ start_at: start })
    }
    if (refInfo)
      fingerprint.push(
        refInfo,
        labels.map((row) => row.reference_indices ?? row.reference_index),
      )
    const digest = createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex')
    if (key) {
      const prior = [...this.all.values()].find((b) => b.key === key)
      if (prior) {
        if (prior.digest !== digest) fail(409, '该请求编号已用于其他批次参数。')
        return prior
      }
    }
    this.checkFree()
    const id = draft?.id ?? randomUUID()
    const created = Date.now()
    if (start !== undefined && start <= created) fail(400, '预约时间已过，请选择未来的日期和时间。')
    const dir = join(this.root, new Date(created).toISOString().slice(0, 10) + '_' + id)
    try {
      mkdirSync(this.root, { recursive: true })
      mkdirSync(dir)
    } catch {
      fail(500, '无法创建批次目录，请检查本机磁盘。')
    }
    const options = { ...settings, provider: c.active, connection_id: c.id }
    const b = {
      id,
      mode,
      concurrency,
      refAssets: refs,
      refInfo,
      start_at: start,
      peak_in_flight: 0,
      requested_concurrency: concurrency,
      interval,
      interval_until: 0,
      last_dispatch_at: 0,
      rate_streak: 0,
      rate_limit_count: 0,
      cooldown_until: 0,
      probe_pending: false,
      dir,
      options,
      key,
      digest,
      created,
      prompts,
      items: prompts.map((_, n) => ({
        index: n + 1,
        ...labels[n],
        status: 'waiting',
        attempts: 0,
      })),
    }
    if (draft) this.sources.commit(draft)
    this.all.set(id, b)
    let oldest
    if (this.all.size > 20) {
      oldest = [...this.all.values()].find(
        (x) => x !== b && !x.items.some((i) => i.status === 'uncertain'),
      )
      if (oldest) {
        this.all.delete(oldest.id)
      }
    }
    this.run(b, start ? '已预约' : '开始批次')
    if (oldest?.refInfo) {
      try {
        this.store.discardRefs(oldest)
      } catch (e) {
        if (e.code !== 'ENOENT') b.cleanupWarning = true
      }
    }
    return b
  }
  prepareRefs(b) {
    try {
      this.store.loadRefs(b)
    } catch {
      fail(409, '本批加密参考图缺失或无法校验。请恢复原断点文件后继续，未发出任何请求。')
    }
  }
  control(b, op, input) {
    this.guard()
    let concurrency, interval
    if (input.concurrency !== undefined || input.interval !== undefined) {
      if (!['resume', 'retry'].includes(op)) fail(400, '只有继续和重试失败项时可调整并发和间隔。')
      try {
        if (input.concurrency !== undefined) concurrency = checkedConcurrency(input.concurrency)
        if (input.interval !== undefined) interval = checkedInterval(input.interval)
        if (b.probe_pending && concurrency > b.concurrency)
          throw Error('限流恢复前请保持或降低并发。')
      } catch (e) {
        fail(400, e.message)
      }
    }
    if (op === 'omit') {
      if (this.active !== b || b.status !== 'paused' || b.processing)
        fail(409, '请先暂停批次，等待当前图片保存完成。')
      const row = b.items.find((i) => i.index === input.index && i.status === 'waiting')
      if (!row) fail(409, '只允许移除排队中或被限流待重试的任务。')
      row.status = 'cancelled'
      delete row.error
      delete row.retry_pending
      b.prompts[row.index - 1] = null
      this.log.write(b, '跳过任务', row)
      this.finish(b)
      return
    }
    if (op === 'resubmit' || op === 'skip') {
      this.checkFree()
      const row = b.items.find((i) => i.index === input.index && i.status === 'uncertain')
      if (!row) fail(409, '请指定一张待核对的图片。')
      if (op === 'skip') {
        row.status = 'cancelled'
        delete row.error
        b.prompts[row.index - 1] = null
        this.log.write(b, '跳过任务', row)
        this.finish(b)
        return
      }
      if (input.confirm_charge !== true) fail(400, '重发可能再次计费，需要明确确认。')
    }
    if (op === 'retry' || op === 'resubmit') {
      this.checkFree()
      this.jobs.connections.check(b.options)
      if (b.options.selling) sellingTarget(this.jobs.connections)
      else this.jobs.connections.target(b.options.model)
      const rows = b.items.filter(
        (i) =>
          !i.reference_error &&
          i.status === (op === 'retry' ? 'failed' : 'uncertain') &&
          (input.index === undefined || i.index === input.index),
      )
      if (!rows.length)
        fail(
          409,
          b.items.some((i) => i.reference_error)
            ? '请先替换异常参考图，再重试。'
            : '没有匹配的失败项。',
        )
      this.prepareRefs(b)
      for (const i of rows) {
        i.status = 'waiting'
        delete i.error
      }
      this.all.delete(b.id)
      this.all.set(b.id, b)
      setPacing(b, interval, concurrency)
      this.run(b, op === 'retry' ? '重试失败项' : '确认重发')
      return
    }
    if (this.active !== b) fail(409, '该批次已经结束。')
    if (op === 'pause' && b.status === 'running') {
      b.status = 'pausing'
      this.save()
      this.log.write(b, '请求暂停')
      this.pump(b)
    } else if (op === 'resume' && b.status === 'paused') {
      this.jobs.connections.check(b.options)
      if (b.options.selling) sellingTarget(this.jobs.connections)
      else this.jobs.connections.target(b.options.model)
      this.prepareRefs(b)
      setPacing(b, interval, concurrency)
      if (b.start_at && !b.last_dispatch_at && b.start_at <= Date.now()) delete b.start_at
      this.run(b, '继续生成')
    } else if (op === 'cancel' && ['running', 'pausing', 'paused'].includes(b.status)) {
      for (const i of b.items)
        if (i.status === 'waiting') {
          i.status = 'cancelled'
          delete i.error
          delete i.retry_pending
          b.prompts[i.index - 1] = null
        }
      b.status = 'cancelling'
      this.log.write(b, '请求结束')
      if (!b.processing) this.finish(b)
      else {
        this.save()
        this.pump(b)
      }
    } else fail(409, '批次状态已变化，请刷新后重试。')
  }
  finish(b) {
    delete b.loaded
    b.processing = false
    clearTimeout(this.timer)
    b.status = terminal(b)
    if (b.status !== 'paused') b.probe_pending = false
    if (!b.items.some((i) => ['failed', 'uncertain', 'waiting'].includes(i.status))) b.prompts = []
    if (this.active === b && b.status !== 'paused') this.active = null
    this.save()
    this.log.write(b, finalEvent[b.status])
    if (b.status !== 'paused') this.store.releaseRefs(b)
  }
  run(b, event = '开始批次') {
    this.active = b
    b.recovered = false
    delete b.pauseReason
    b.status = 'running'
    b.processing = true
    this.save()
    this.log.write(b, event, { start_at: b.start_at })
    b.failures = 0
    this.pump(b)
  }
  // One coordinator controls the whole batch, including all concurrency slots.
  // No worker can reserve another item while a timer or a recovery probe is pending.
  pump(b) {
    if (this.active !== b || this.error || !b.processing || b.preparing || b.scheduled) return
    clearTimeout(this.timer)
    try {
      let dispatched = 0
      for (;;) {
        const active = b.options.selling ? b.conversations?.size??0 : b.items.filter((i) => i.status === 'running').length
        // Preserve automatic segment boundaries for ordinary jobs. A larger
        // concurrency budget can draw work from subsequent segments, in order.
        const first = b.items.find((i) => i.status === 'waiting' || i.status === 'running')
        const end =
          b.concurrency > partSize
            ? b.items.length
            : first
              ? Math.ceil(first.index / partSize) * partSize
              : 0
        const next =
          b.items.find((i) => i.index <= end && i.status === 'waiting' && i.retry_pending && dispatchable(b, i)) ??
          b.items.find((i) => i.index <= end && i.status === 'waiting' && dispatchable(b, i))
        if (b.status !== 'running' || !next) {
          if (!active) this.finish(b)
          return
        }
        if (active >= b.concurrency || (b.probe_pending && active)) return
        if (b.start_at && !b.last_dispatch_at) {
          const ms = b.start_at - Date.now()
          if (ms > 0) {
            // Recheck wall time after sleep, clock changes and long waits.
            this.timer = setTimeout(() => this.pump(b), Math.min(ms, 15000))
            return
          }
          if (ms < -60000) {
            b.pauseReason = '已错过预约时间，未自动提交。确认后可立即继续。'
            this.log.write(b, '错过预约')
            this.finish(b)
            return
          }
        }
        const delay = Math.max(b.interval_until, b.cooldown_until) - Date.now()
        if (delay > 0) {
          this.timer = setTimeout(() => this.pump(b), Math.min(delay, 2147483647))
          return
        }
        const guide = guideFor(b, next)
        if (b.refInfo?.indexed && (b.loaded?.index !== (next.reference_index ?? 0) ||
            b.loaded?.guide !== guide?.index)) {
          // Leave the row waiting during local I/O. A crash here has no upstream effect.
          b.preparing = next.index
          loadAssigned(this.store, b, next, guide)
            .then(
              (loaded) => {
                if (this.active !== b || this.error) return
                if (b.status === 'running') b.loaded = loaded
              },
              (e) => {
                if (this.active !== b || this.error || b.status !== 'running') return
                if (e.status === 422) {
                  for (const row of b.items)
                    if (row.status === 'waiting' && row.reference_index === next.reference_index) {
                      row.status = 'failed'
                      row.reference_error = true
                      row.invalid_ref = e.invalid_ref
                      row.error = e.message + ' 已跳过，未调用生图服务。'
                      delete row.retry_pending
                      this.log.write(b, '参考图校验失败', row, 422)
                    }
                  this.save()
                } else {
                  b.status = 'pausing'
                  b.pauseReason = e.message
                  this.log.write(b, '参考图读取中断', next)
                }
              },
            )
            .then(
              () => {
                delete b.preparing
                this.pump(b)
              },
              () => this.queueFailure(b),
            )
          return
        }
        if (b.loaded) {
          if (next.shoe_set || next.smart_guide) {
            next.guide = b.loaded.guide
            next.trimmed = b.loaded.trimmed
          }
          next.optimized_references = b.loaded.optimized
          next.attachment_sizes = b.loaded.refs.map((ref) => ref.details.attachment_size)
        }
        delete next.reference_error
        if(b.options.selling){
          const rows=b.items.filter(row=>row.status==='waiting' && row.prompt_group===next.prompt_group)
          this.startConversation(b,rows,b.loaded.refs)
          if(this.error) return
          continue
        }
        next.probe = b.probe_pending
        next.status = 'running'
        next.attempts++
        next.started_at = Date.now()
        for (const field of [
          'error',
          'job_id',
          'ended_at',
          'elapsed_ms',
          'request_started_at',
          'response_at',
          'retry_pending',
        ])
          delete next[field]
        b.peak_in_flight = Math.max(b.peak_in_flight, active + 1)
        const gap = intervalMs(b.interval)
        if (b.start_at && !b.last_dispatch_at)
          this.log.write(b, '预约到时', { start_at: b.start_at })
        b.last_dispatch_at = next.started_at
        b.interval_until = next.started_at + gap
        // Persist intent before the provider can receive any bytes.
        this.save()
        this.generate(b, next, gap).then(
          () => this.pump(b),
          () => this.queueFailure(b),
        )
        if (this.error) return
        // Yield between bursts of synchronous checkpoint writes. This is
        // not a slot limit: earlier requests remain in flight. A pause, 429,
        // or disconnect can take effect before the next burst starts.
        if (++dispatched === 8 && active + 1 < b.concurrency) {
          b.scheduled = true
          setImmediate(() => {
            delete b.scheduled
            this.pump(b)
          })
          return
        }
      }
    } catch {
      this.queueFailure(b)
    }
  }
  queueFailure(b) {
    if (this.active !== b) return
    clearTimeout(this.timer)
    b.processing = false
    b.status = 'paused'
    this.log.write(b, '队列异常')
    if (!this.error) this.error = '无法更新队列，已暂停。请重开工作台并核对进度。'
  }
  startConversation(b,rows,refs) {
    const ctrl=new AbortController()
    b.conversations??=new Set()
    b.conversations.add(ctrl)
    const started=Date.now()
    const brief=b.prompts[rows[0].index-1]
    for(const row of rows) {
      row.status='running'
      row.started_at=row.request_started_at=started
      row.attempts++
      row.attachment_sizes=refs.map(r=>r.details.attachment_size)
      delete row.error
      delete row.ended_at
      delete row.elapsed_ms
    }
    b.peak_in_flight=Math.max(b.peak_in_flight,b.conversations.size)
    b.last_dispatch_at=started
    b.interval_until=started+intervalMs(b.interval)
    this.save()
    this.log.write(b,'开始对话生图',rows[0])
    const connection=this.jobs.connections
    const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(1200000)])
    const execute=async()=>{
      let submitted=false
      try {
        connection.check(b.options)
        sellingTarget(connection)
        const folder=lstatSync(b.dir)
        if(!folder.isDirectory()||folder.isSymbolicLink()) fail(409,'批次目录发生变化。')
        if (connection.gateway.routeChanged && await connection.gateway.routeChanged())
          fail(409,'系统代理已变更。请等在途对话完成，重新打开工作台后再试。')
        signal.throwIfAborted()
        connection.check(b.options)
        submitted=true
        await requestSet(connection,refs,brief,rows.length,signal,async (image,k)=>{
          if (this.active!==b || this.error || signal.aborted) throw Error('stopped')
          const row=rows[k]
          row.ended_at=row.response_at=Date.now()
          row.elapsed_ms=row.ended_at-started
          this.saveResult(b,row,image)
          if (row.status==='missing') row.error='自动保存失败，请检查磁盘。未自动重新生成。'
        })
      } catch(e) {
        if(this.active!==b || this.error) return
        const unknown=submitted && ![400,401,403,404,413,422,429].includes(e.status)
        const message=e.status ? e.message : '对话中断或无法读取图片，请核对已保存结果和用量。'
        for(const row of rows) if(row.status==='running'){
          row.status=unknown?'uncertain':'failed'
          row.ended_at=Date.now()
          row.elapsed_ms=row.ended_at-started
          row.error=message
          this.log.write(b,'对话结果未收到',row,e.status)
        }
        if (b.status==='running' && b.items.some(i=>i.status==='waiting')) {
          b.status='pausing'
          b.pauseReason=message
        }
      } finally {
        b.conversations.delete(ctrl)
        if(this.active===b && !this.error){this.save();this.pump(b)}
      }
    }
    execute().catch(()=>this.queueFailure(b))
  }
  async generate(b, i, gap) {
    let j
    try {
      const folder = lstatSync(b.dir, { throwIfNoEntry: false })
      if (!folder) mkdirSync(b.dir)
      else if (!folder.isDirectory() || folder.isSymbolicLink())
        fail(500, '自动保存目录已改变，请检查本机目录。')
      const refs =
        b.loaded?.refs ??
        (i.reference_indices
          ? i.reference_indices.map((n) => b.refAssets?.[n - 1])
          : i.reference_index
            ? [b.refAssets?.[i.reference_index - 1]]
            : b.refAssets)
      if (b.refInfo && (!refs?.length || refs.some((x) => !x)))
        fail(500, '参考图缺失，已停止生成。')
      j = this.jobs.submit(
        { ...b.options,
          size: i.shoe_set ? upstreamSize(i.target_size) : b.options.size,
          prompt: b.prompts[i.index - 1] + (i.guide
            ? i.smart_guide ? guideText : '最后一张是本套上脚定妆照，沿用同一模特、服装、环境、光线与色调，只改变动作与机位。鞋子细节以白底图为准。'
            : ''),
        },
        undefined,
        b.concurrency,
        refs,
        i.target_size,
      )
      i.job_id = j.id
      // Space the actual start of requests, including the time taken by fsync.
      i.request_started_at = b.last_dispatch_at = j.request_started_at
      b.interval_until = b.last_dispatch_at + gap
      this.log.write(b, '开始生成', i)
      if (gap) this.save()
      await j.done
      if (this.active !== b || this.error) return
      i.started_at = j.created
      i.ended_at = j.ended
      i.response_at = j.response_at
      i.elapsed_ms = j.ended - j.created
      if (j.status !== 'succeeded') fail(j.code || 502, j.error)
    } catch (e) {
      if (this.active !== b || this.error) return
      if (j?.limited) {
        if (b.status === 'cancelling') {
          i.status = 'cancelled'
          b.prompts[i.index - 1] = null
        } else {
          onThrottle(b, i, j)
          this.log.write(b, '限流降速', i, 429)
        }
        delete i.probe
        this.save()
        return
      }
      const unknown =
        j && (j.code === 504 || j.code === 408 || j.status === 'cancelled' || j.uncertain)
      i.status = unknown ? 'uncertain' : 'failed'
      i.error = unknown
        ? '请求已发出，结果未知。重发前请先核对用量。'
        : e.status
          ? e.message
          : '生成失败，请检查本机目录或服务连接。'
      if (
        ([401, 402, 403, 429, 500, 503].includes(e.status) || j?.quota || unknown || i.probe) &&
        ['running', 'pausing'].includes(b.status)
      ) {
        b.status = 'pausing'
        b.pauseReason = j?.quota && e.status !== 429
          ? '用量或计费受限，请先核对额度，已停止自动重试。'
          : i.error
      }
      delete i.probe
      if (
        ++b.failures >= 3 &&
        b.status === 'running' &&
        b.items.some((item) => item.status === 'waiting')
      ) {
        b.status = 'pausing'
        b.pauseReason = '连续 3 张失败，已暂停后续任务。请检查通道、模型和报错后再继续。'
      }
      this.save()
      this.log.write(
        b,
        unknown ? '结果待核对' : j?.quota ? '额度受限' : '生成失败',
        i,
        j?.code || e.status,
      )
      return
    }
    b.failures = 0
    if (i.probe) {
      b.probe_pending = false
      b.cooldown_until = 0
      b.rate_streak = 0
      this.log.write(b, '限流解除', i)
    }
    delete i.probe

    this.saveResult(b,i,j)
  }
  saveResult(b,i,j) {
    const filename = basenameFor(i.index, j.fmt)
    Object.assign(i, {
      filename,
      actual_size: j.actual_size,
      source_size: j.source_size,
      resized: j.resized,
      length: j.bytes.length,
      crc: crc32(j.bytes),
      sha256: hash(j.bytes),
      status: 'saving',
    })
    b.prompts[i.index - 1] = null
    this.save()
    try {
      const fd = openSync(join(b.dir, filename), 'wx')
      try {
        writeFileSync(fd, j.bytes)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      i.status = 'succeeded'
      if (i.smart_guide) b.items[i.index-i.copy].style_source ??= i.index
    } catch {
      i.status = 'missing'
      i.error = '已生成但自动保存失败。请从近期任务下载该图，保留原文件名。'
      if (b.status === 'running') b.status = 'pausing'
    }
    const caption = captionFor(b, i)
    if (caption) {
      const first = b.items[i.index - i.copy]
      first.caption = caption.text
      try {
        writeFileSync(join(b.dir, caption.filename), caption.text, { flag: 'wx' })
      } catch {
        first.caption_warning = true
      }
    }
    this.save()
    this.log.write(b, i.status === 'succeeded' ? '已保存' : '保存失败', i)
  }
  async route(req, res, path, parse, send) {
    if (path === '/v1/batches') {
      if (req.method === 'GET') return send({ batches: this.list(), queue_error: this.error })
      if (req.method === 'POST') {
        const input = await parse(req)
        if (input[attachments] && input.local_source !== undefined)
          fail(400, '请只选择一种参考图来源。')
        const draft = this.sources.take(input)
        let b
        try {
          b = this.submit(input, req.headers['idempotency-key'])
        } finally {
          if (draft && this.sources.entries.has(draft.id)) this.sources.remove(draft)
        }
        return send({ batch: summary(b) }, 202)
      }
    }
    const m = path.match(
      /^\/v1\/batches\/([a-f0-9-]{36})(?:\/(pause|resume|retry|resubmit|skip|omit|cancel|zip|logs|replace|thumb\/\d+|image\/\d+))?$/,
    )
    if (!m) fail(404, '没有此批次接口。')
    const [, id, op] = m
    if (req.method === 'POST' && op === 'replace') {
      const input = await parse(req)
      const batch = this.get(id)
      await repairReference(this, batch, input)
      this.log.write(batch, '已替换参考图', batch.items[input.index - 1])
      return send({ batch: summary(batch) })
    }
    if (
      req.method === 'POST' &&
      ['pause', 'resume', 'retry', 'resubmit', 'skip', 'omit', 'cancel'].includes(op)
    ) {
      const input = await parse(req)
      const b = this.get(id)
      this.control(b, op, input)
      return send({ batch: summary(b) })
    }
    const b = this.get(id)
    if (req.method === 'GET') {
      if (!op) return send({ batch: summary(b) })
      if (op === 'logs') return send(await this.log.tail(b))
      if (op === 'zip') return streamZip(res, b)
      if (op.startsWith('image/') || op.startsWith('thumb/')) {
        const i = b.items[Number(op.slice(6)) - 1]
        if (i?.status !== 'succeeded') fail(404, '图片尚未保存。')
        const bytes = await readFile(join(b.dir, i.filename))
        if (bytes.length !== i.length || crc32(bytes) !== i.crc) fail(409, '图片已在磁盘上改变。')
        if (op.startsWith('thumb/')) {
          const thumbnail = await sharp(bytes, { limitInputPixels: 32 * 1024 * 1024 })
            .autoOrient()
            .resize(120, 120, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 78 })
            .toBuffer()
          res.writeHead(200, { 'Content-Type': 'image/webp', 'Content-Length': thumbnail.length })
          return res.end(thumbnail)
        }
        res.writeHead(200, {
          'Content-Type': 'image/' + i.filename.split('.')[1],
          'Content-Length': bytes.length,
        })
        return res.end(bytes)
      }
    }
    fail(404, '没有此批次操作。')
  }
}
