import { start } from './image2-studio/scripts/studio.mjs'
import { openExternal } from './image2-studio/scripts/windows.mjs'
import { readFile, copyFile, mkdir, mkdtemp, rm, lstat, link, constants } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'

const production = 'http://127.0.0.1:4183/'
const home = import.meta.dirname
const binary = 'cli-proxy-api-8.1.43.exe'
const version = '3.8.0'
const packageRoot = join(home, 'image2-studio')
const selfTest = process.argv.includes('--self-test')
let app,
  finishing = false
function stop() {
  if (app) {
    const current = app
    app = null
    current.stop()
  }
}
process.once('exit', stop)
function emit(event) {
  process.stdout.write(event + '\n')
}
async function check(url) {
  const res = await fetch(url + 'health', { redirect: 'error', signal: AbortSignal.timeout(3000) })
  const info = await res.json()
  if (
    !res.ok ||
    info.app !== 'image2-studio' ||
    !info.ok ||
    res.headers.get('x-studio-version') !== version
  )
    throw Error('PORT')
}
async function browse() {
  try {
    emit('BROWSER_' + (await openExternal(production)).toUpperCase())
  } catch {
    emit('MANUAL')
  }
}
async function provision(dir, test = false) {
  await mkdir(dir, { recursive: true })
  const dest = join(dir, binary)
  const existing = await lstat(dest).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (existing) {
    if (!existing.isFile() || existing.isSymbolicLink()) throw Error('GATEWAY')
    return
  }
  // Only a missing gateway is installed. Studio verifies the pinned digest on start.
  const from = join(home, binary)
  if (test)
    try {
      await link(from, dest)
      return
    } catch {}
  try {
    await copyFile(from, dest, constants.COPYFILE_EXCL)
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
}
async function isolated() {
  const dir = await mkdtemp(join(tmpdir(), 'Image2Studio-check-'))
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(packageRoot, 'scripts', 'check.mjs'), '--offline'],
      { cwd: packageRoot, windowsHide: true, timeout: 20000 },
    )
    const info = JSON.parse(stdout)
    if (info.environment !== 'ready' || info.version !== version) throw Error('CHECK')
    emit('CODEC_OK')
    await provision(dir, true)
    app = await start({ dir, port: 0 })
    const url = 'http://127.0.0.1:' + app.port + '/'
    await check(url)
    const page = await (await fetch(url)).text()
    if (
      !page.includes('id="startAt"') ||
      !page.includes('id="openTable"') ||
      !page.includes('id="templatePanel"') ||
      !page.includes('id="groupCounts"') ||
      !page.includes('id="sellingMode"') ||
      !page.includes('id="smartMode"') ||
      !page.includes('id="combinedMode"') ||
      !page.includes('id="separateMode"') ||
      !page.includes('id="sepGroups"') ||
      !page.includes('id="shoesMode"') ||
      !page.includes('id="shoePanel"') ||
      !page.includes('id="shoeTogether"') ||
      !page.includes('id="shoeText"')
    )
      throw Error('UI')
    for (const file of [
      'separate-ui.js',
      'smart.mjs',
      'separate.mjs',
      'shoe-ui.js',
      'shoes.mjs',
      'templates.mjs',
      'reference-ui.js',
      'ui.js',
      'template-ui.js',
      'style.css',
    ]) {
      if (!(await fetch(url + file)).ok) throw Error('UI')
    }
    const { planShoes, guideFor, dispatchable, captionFor } = await import('./image2-studio/scripts/shoes.mjs')
    for (const together of [false, true]) {
      const shoes = { portrait:1, square:1, trim:true, captions:true, together, scene:-1, extra:'' }
      const { labels, prompts, settings } = planShoes({ shoes }, 3)
      if (labels.length !== (together ? 10 : 30) || prompts.length !== labels.length) throw Error('TOTAL')
      const batch = { options: settings, items: labels.map((l,n)=>({...l,index:n+1,status:'waiting'})) }
      const [first, second] = batch.items
      first.status = 'running'
      if (dispatchable(batch, second) || captionFor(batch, first)) throw Error('ORDER')
      first.status = 'succeeded'
      if (guideFor(batch,second) !== first || guideFor(batch,batch.items[5])) throw Error('GUIDE')
      for (const row of batch.items) {
        if (row.target_size !== ((row.index-1)%10 < 5 ? '1440x1920' : '1600x1600')) throw Error('SIZE')
        if (!together && row.reference_index !== Math.ceil(row.index/10)) throw Error('GROUP')
        row.status = 'succeeded'
      }
      if (!captionFor(batch,first)?.text) throw Error('CAPTION')
    }
    const multi=planShoes({shoes:{portrait:1,square:0,trim:true,captions:false,together:false,scene:-1,
      extra:'',groups:[{references:3,extra:'鞋跟'},{references:2,extra:'鞋带'}]}},5)
    if (multi.labels.length!==10 || multi.labels[5].reference_indices.join()!=='4,5' ||
        !multi.prompts[5].includes('鞋带') || multi.prompts[0].includes('鞋带')) throw Error('SHOE GROUPS')
    emit('SHOES_OK')
    const { seriesPlan } = await import('./image2-studio/scripts/web/smart.mjs')
    const selling=seriesPlan({mode:'selling',groups:[{references:2},{references:1}]},3)
    if(selling.total!==12||selling.labels[5].reference_indices.join()!=='1,2'||selling.labels[6].reference_indices.join()!=='3') throw Error('SELLING')
    await import('./image2-studio/scripts/responses.mjs')
    const smart=seriesPlan({mode:'smart',groups:[
      {prompt:'童鞋详情图，分别展示鞋底、鞋头、魔术贴、鞋身、整体',references:3},
      {prompt:'背包',references:2,copies:2}]},5)
    const frames={items:smart.labels.map((l,n)=>({...l,index:n+1,status:'waiting'}))}
    const head=frames.items[0]
    head.status='running'
    if (smart.total!==7 || smart.prompts[0].includes('魔术贴') || !smart.prompts[1].includes('鞋头') ||
        dispatchable(frames,frames.items[1]) || !dispatchable(frames,frames.items[5]) ||
        smart.labels[5].reference_indices.join()!=='4,5') throw Error('SMART')
    head.status='succeeded'
    if (guideFor(frames,frames.items[4])!==head || guideFor(frames,frames.items[5])) throw Error('SMART GUIDE')
    const { expandSeparate } = await import('./image2-studio/scripts/web/separate.mjs')
    const separate = expandSeparate({copies:2,groups:[
      {prompt:'A',references:3}, {prompt:'B',references:2,copies:4}
    ]},5)
    if (separate.labels.map(i=>i.reference_index).join() !== '1,1,2,2,3,3,4,4,4,4,5,5,5,5' ||
        separate.prompts.join('') !== 'AAAAAABBBBBBBB') throw Error('SEPARATE')
    emit('SEPARATE_OK')
    emit('WEB_OK')
    await app.gateway.start()
    if (!app.gateway.ready) throw Error('GATEWAY')
    emit('GATEWAY_OK')
    stop()
  } finally {
    stop()
    if (dirname(dir) === resolve(tmpdir()) && dir.startsWith(join(tmpdir(), 'Image2Studio-check-')))
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

async function run() {
  if (selfTest) {
    await isolated()
    emit('TEST_OK')
    return
  }
  const dir = join(process.env.LOCALAPPDATA, 'Image2Studio')
  await provision(dir)
  emit('CONNECTING')
  try {
    app = await start({ dir })
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e
    try {
      await check(production)
    } catch {
      emit('PORT')
      process.exitCode = 2
      return
    }
  }
  const owned = Boolean(app)
  emit(owned ? 'READY' : 'REUSED')
  const key = (await readFile(join(dir, 'runtime.key'), 'utf8')).trim()
  async function status() {
    const r = await fetch(production + 'v1/status', {
      headers: { Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
    })
    if (!r.ok) throw Error()
    const state = await r.json()
    if (typeof state.connected !== 'boolean' || typeof state.running !== 'boolean') throw Error()
    return state
  }
  let polling = false,
    prev = '',
    failures = 0
  async function refresh() {
    if (polling || finishing) return
    polling = true
    try {
      const s = await status()
      const b = s.batch
      const n = (x) => (Number.isSafeInteger(x) && x >= 0 ? x : 0)
      const message = [
        'STATE',
        s.connected && ['key', 'codex'].includes(s.provider) ? s.provider : 'none',
        ['system', 'direct'].includes(s.proxy_mode) ? s.proxy_mode : 'none',
        s.queue_error
          ? 'error'
          : b?.scheduled_at
            ? 'scheduled'
            : b?.status === 'paused'
              ? 'paused'
              : b
                ? (['shoes','separate','smart','combined','selling'].includes(b.mode) ? b.mode : 'batch')
                : s.running
                  ? 'single'
                  : 'idle',
        n(b?.completed),
        n(b?.total),
        n(b?.scheduled_at),
      ].join('|')
      if (prev !== message) emit(message)
      prev = message
      failures = 0
    } catch {
      if (++failures === 2) {
        emit('OFFLINE')
        prev = ''
      }
      if (!owned && failures >= 3) process.exit(2)
    } finally {
      polling = false
    }
  }
  const input = createInterface({ input: process.stdin, terminal: false })
  input.on('line', async (line) => {
    if (line === 'OPEN') return browse()
    if (line === 'CLOSE' && !owned) process.exit(0)
    if (line !== 'STOP' || !owned || finishing) return
    finishing = true
    try {
      const state = await status()
      if (state.running || (state.batch && state.batch.status !== 'paused')) {
        emit('BUSY')
        return
      }
      emit('STOPPED')
      stop()
      process.exit(0)
    } catch {
      emit('UNCHECKED')
    } finally {
      finishing = false
    }
  })
  input.once('close', () => {
    stop()
    process.exit(0)
  })
  setInterval(refresh, 2500)
  await refresh()
  await browse()
}
run().catch(() => {
  emit(selfTest ? 'CHECK_FAILED' : 'START_FAILED')
  stop()
  process.exit(1)
})
