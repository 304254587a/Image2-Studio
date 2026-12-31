import { parseUpload, attachments } from './references.mjs'
import { checkMapping, refTotalBytes } from './web/options.mjs'
import { createServer } from 'node:http'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { readFileSync, unlinkSync } from 'node:fs'
import { openExternal } from './windows.mjs'
import { join, resolve } from 'node:path'
import { Connections, authRoutes } from './connections.mjs'
import { Batches, summary } from './batches.mjs'
import { Jobs, describe } from './jobs.mjs'
export { extract } from './images.mjs'
import { LocalGateway, secret, equal, fail, listen, jsonFetch } from './gateway.mjs'
const files = {
  '/': 'index.html',
  '/ui.js': 'ui.js',
  '/smart.mjs': 'smart.mjs',
  '/separate.mjs': 'separate.mjs',
  '/separate-ui.js': 'separate-ui.js',
  '/shoes.mjs': 'shoes.mjs',
  '/shoe-ui.js': 'shoe-ui.js',
  '/templates.mjs': 'templates.mjs',
  '/template-ui.js': 'template-ui.js',
  '/submit-files.mjs': 'submit-files.mjs',
  '/reference-ui.js': 'reference-ui.js',
  '/reference-order.mjs': 'reference-order.mjs',
  '/queue.js': 'queue.js',
  '/batch-tools.js': 'batch-tools.js',
  '/options.mjs': 'options.mjs',
  '/style.css': 'style.css',
}
const types = {
  'index.html': 'text/html',
  'ui.js': 'text/javascript',
  'smart.mjs': 'text/javascript',
  'separate.mjs': 'text/javascript',
  'separate-ui.js': 'text/javascript',
  'shoes.mjs': 'text/javascript',
  'shoe-ui.js': 'text/javascript',
  'templates.mjs': 'text/javascript',
  'template-ui.js': 'text/javascript',
  'submit-files.mjs': 'text/javascript',
  'reference-ui.js': 'text/javascript',
  'reference-order.mjs': 'text/javascript',
  'queue.js': 'text/javascript',
  'batch-tools.js': 'text/javascript',
  'options.mjs': 'text/javascript',
  'style.css': 'text/css',
}
async function parse(req) {
  const type = req.headers['content-type'] || ''
  const multipart =
    /^multipart\/form-data\s*;/i.test(type) &&
    ['/v1/images/jobs', '/v1/images/generations', '/v1/batches'].includes(req.url.split('?')[0])
  if (!multipart && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
    fail(415, '请使用 JSON 请求。')
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (
      length >
      (multipart
        ? refTotalBytes + 256 * 1024
        : req.url.split('?')[0] === '/v1/batches'
          ? 7 * 1024 * 1024
          : 150000)
    )
      fail(413, '请求体太大。')
    chunks.push(chunk)
  }
  if (multipart) return parseUpload(Buffer.concat(chunks), type)
  try {
    const body = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)))
    if (body && typeof body === 'object' && !Array.isArray(body)) return body
  } catch {}
  fail(400, '无效 JSON。')
}
const msg = (e) => (e.status ? e.message : '请求未完成，请检查本地服务。')
export async function start({
  port = 4183,
  dir = join(process.env.LOCALAPPDATA, 'Image2Studio'),
  call = jsonFetch,
  gateway = new LocalGateway(dir),
  openBrowser = openExternal,
  jobOptions,
} = {}) {
  const localKey = secret(),
    session = secret()
  const connection = new Connections(dir, gateway, call)
  const jobs = new Jobs(connection, call, jobOptions)
  const batches = new Batches(jobs, dir)
  let launchTicket
  const state = () => ({
    ...connection.state(),
    queue_error: batches.error,
    running: jobs.current ? describe(jobs.current) : null,
    jobs: jobs.list(),
    batches: batches.list(),
    batch: batches.active ? summary(batches.active) : null,
    latest: !batches.active && batches.all.size ? summary([...batches.all.values()].at(-1)) : null,
  })
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    )
    function send(data, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    try {
      const base = '127.0.0.1:' + server.address().port
      if (req.headers.host !== base || !req.url.startsWith('/') || req.url.startsWith('//'))
        fail(403, '仅限本机访问。')
      const path = req.url.split('?')[0],
        op = req.method + ' ' + path
      const origin = req.headers.origin
      if (origin && origin !== 'http://' + base) fail(403, '拒绝跨站请求。')
      if (req.method === 'GET' && Object.hasOwn(files, path)) {
        const filename = files[path]
        const content = await readFile(join(import.meta.dirname, 'web', filename))
        if (path === '/')
          res.setHeader(
            'Set-Cookie',
            'img2studio=' + session + '; Path=/; HttpOnly; SameSite=Strict',
          )
        res.writeHead(200, { 'Content-Type': types[filename] + ';charset=utf-8' })
        res.end(content)
        return
      }
      if (op === 'GET /health') {
        res.setHeader('X-Studio-Version', '3.8.0')
        return send({ app: 'image2-studio', ok: true })
      }
      if (req.method === 'GET' && path.startsWith('/authorize/')) {
        const ticket = launchTicket
        if (
          !ticket ||
          ticket.expires <= Date.now() ||
          gateway.pending !== ticket.pending ||
          !equal(path, ticket.path)
        )
          fail(410, '授权入口已失效，请返回工作台重新打开。')
        launchTicket = null
        res.writeHead(303, { Location: ticket.pending.url })
        return res.end()
      }
      const cookie = req.headers.cookie
        ?.split(/;\s*/)
        .find((s) => s.startsWith('img2studio='))
        ?.slice(11)
      const ui =
        equal(cookie, session) &&
        req.headers['x-studio'] === '1' &&
        req.headers['sec-fetch-site'] === 'same-origin'
      const api = equal(req.headers.authorization, 'Bearer ' + localKey)
      if (path.startsWith('/api/') && !ui) fail(403, '请刷新工作台后重试。')
      const zipDownload =
        req.method === 'GET' &&
        /^\/v1\/batches\/[a-f0-9-]{36}\/zip$/.test(path) &&
        equal(cookie, session) &&
        req.headers['sec-fetch-site'] === 'same-origin' &&
        req.headers['sec-fetch-mode'] === 'navigate'
      if (!ui && !api && !zipDownload) fail(401, '本地 API 需要调用密钥。')
      if (op === 'GET /api/state') return send(state())
      if (op === 'POST /api/token') return send({ key: localKey })
      if (req.method === 'POST' && authRoutes.has(path)) {
        const input = await parse(req)
        if (batches.active) fail(409, '请先完成或结束当前批次。')
        if (jobs.current) fail(409, '正在生成图片，请稍后再更改账号。')
        const result = await connection.change(path, input, () => {
          jobs.all.clear()
          batches.clear()
        })
        batches.attach()
        if (!gateway.pending) launchTicket = null
        if (
          path === '/api/login' &&
          input.open_external === true &&
          result?.url &&
          gateway.pending
        ) {
          const target = new URL(result.url)
          if (
            target.origin !== 'https://auth.openai.com' ||
            target.pathname !== '/oauth/authorize' ||
            target.username ||
            target.password ||
            result.url !== gateway.pending.url
          )
            fail(502, '未获得受信任的授权地址。')
          launchTicket = {
            path: '/authorize/' + secret(),
            expires: Date.now() + 60000,
            pending: gateway.pending,
          }
          try {
            const browser = await openBrowser('http://' + base + launchTicket.path)
            return send({ external: true, browser })
          } catch {
            launchTicket = null
            return send({ external: false, url: result.url })
          }
        }
        return send(result ?? state())
      }
      if (op === 'GET /v1/status')
        return send({
          connected: connection.ready,
          warming_up: !!(connection.refreshing || (connection.busy && !gateway.pending)),
          queue_error: batches.error,
          provider: connection.active,
          proxy_mode: gateway.ready ? gateway.proxyMode : undefined,
          connection_id: connection.id,
          running: !!jobs.current,
          batch: batches.active ? summary(batches.active, false) : null,
        })
      if (op === 'GET /v1/models') {
        const { models, models_reported } = connection.state()
        return send({
          object: 'list',
          models_reported,
          data: models.map((id) => ({ id, object: 'model' })),
        })
      }
      if (path === '/v1/sources' || path.startsWith('/v1/sources/'))
        return await batches.sources.route(req, path, parse, send)
      if (path === '/v1/batches' || path.startsWith('/v1/batches/'))
        return await batches.route(req, res, path, parse, send)
      if (op === 'GET /v1/images/jobs') return send({ jobs: jobs.list() })
      if (op === 'POST /v1/images/generations' || op === 'POST /v1/images/jobs') {
        const single = await parse(req)
        try {
          checkMapping(single.reference_mode, single[attachments]?.length || 0)
        } catch (e) {
          fail(400, e.message)
        }
        if (batches.active) fail(409, '请先完成或结束当前批次。')
        const j = jobs.submit(single, req.headers['idempotency-key'], 1, single[attachments])
        res.setHeader('X-Job-Id', j.id)
        if (path.endsWith('/jobs')) return send({ job: describe(j) }, 202)
        await j.done
        if (j.status !== 'succeeded') fail(j.code || 502, j.error)
        return send({
          created: Math.floor(j.created / 1000),
          data: [{ b64_json: j.bytes.toString('base64') }],
          usage: j.usage,
          output_format: j.fmt,
          source_size: j.source_size,
          actual_size: j.actual_size,
          resized: j.resized,
        })
      }
      const found = path.match(
        /^\/v1\/images\/jobs\/([a-f0-9-]{36})(?:\/(image|original|cancel|result))?$/,
      )
      if (found) {
        const j = jobs.get(found[1])
        if (found[2] === 'cancel' && req.method === 'POST') {
          if (!j.ended && batches.active) fail(409, '请通过批次面板暂停或结束任务。')
          if (!j.ended) j.ctrl.abort()
          return send({ ok: true })
        }
        if (req.method === 'GET' && ['image', 'original'].includes(found[2])) {
          const raw = found[2] === 'original'
          const bytes = raw ? (j.original ?? j.bytes) : j.bytes
          if (!bytes) fail(409, '图片暂不可用。')
          res.writeHead(200, {
            'Content-Type': 'image/' + j.fmt,
            'Content-Disposition':
              'attachment; filename="image2-' + j.id + (raw ? '-original' : '') + '.' + j.fmt + '"',
            'Content-Length': bytes.length,
          })
          res.end(bytes)
          return
        }
        if (req.method === 'GET' && (!found[2] || found[2] === 'result'))
          return send({ job: describe(j) })
      }
      fail(404, '接口不存在。')
    } catch (e) {
      if (!res.headersSent) send({ error: { message: msg(e) } }, e.status || 500)
      else res.end()
    }
  })
  server.requestTimeout = 35000
  const runtime = join(dir, 'runtime.key')
  const stop = () => {
    batches.clear()
    jobs.stop()
    gateway.close()
    connection.reset()
    server.close()
    server.closeAllConnections()
    try {
      if (equal(readFileSync(runtime, 'utf8'), localKey)) unlinkSync(runtime)
    } catch {}
  }
  try {
    await listen(server, port)
  } catch (e) {
    batches.clear()
    jobs.stop()
    throw e
  }
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(runtime, localKey, { mode: 0o600 })
  } catch (e) {
    stop()
    throw e
  }
  await connection.restore()
  batches.attach()
  return { port: server.address().port, stop, gateway }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const url = 'http://127.0.0.1:4183/'
  const open = async () => {
    if (process.argv.includes('--no-open')) return
    try {
      console.log('External browser: ' + (await openExternal(url)))
    } catch {
      console.warn('Open this URL in a desktop browser: ' + url)
    }
  }
  try {
    const app = await start()
    console.log('Image 2 Studio  http://127.0.0.1:' + app.port + '/   |   Ctrl+C to stop')
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'])
      process.once(s, () => {
        app.stop()
        process.exit(0)
      })
    process.on('exit', app.stop)
    await open()
  } catch (e) {
    if (e.code === 'EADDRINUSE') {
      const existing = await fetch(url + 'health', {
        signal: AbortSignal.timeout(1800),
        redirect: 'error',
      })
        .then(async (r) => ({ ...(await r.json()), version: r.headers.get('x-studio-version') }))
        .catch(() => null)
      if (existing?.app === 'image2-studio' && existing.ok === true) {
        if (existing.version !== '3.8.0') {
          console.error(
            'An older Studio is running. Save your images and stop the previous server before starting this version.',
          )
          process.exitCode = 1
        } else {
          await open()
          console.log('Already running: ' + url)
        }
      } else {
        console.error('Port 4183 is already in use.')
        process.exitCode = 1
      }
    } else {
      console.error(msg(e))
      process.exitCode = 1
    }
  }
}
