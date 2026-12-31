import { throttleInfo, limitDescription } from './pacing.mjs'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { unlinkSync } from 'node:fs'
import { models } from './web/options.mjs'
import { systemProxy, gatewayEnvironment } from './windows.mjs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
export const secret = () => randomBytes(32).toString('hex')
export function equal(a, b) {
  const x = Buffer.from(a || ''),
    y = Buffer.from(b || '')
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y)
}
export function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}
export { models }
const versionHash = 'f29bfb3ceec0b75931c6fad8eed50e55768a5fef4f7117293a39ee9e9e0d0fb4'
const host = '127.0.0.1'
export async function listen(server, port, addr = host) {
  await new Promise((resolve, reject) => {
    const error = (e) => reject(e)
    server.once('error', error)
    server.listen(port, addr, () => {
      server.off('error', error)
      resolve()
    })
  })
  return server.address().port
}
export async function jsonFetch(
  url,
  key,
  { method = 'GET', body, signal, timeout = 12000, mgmt = false } = {},
) {
  const opts = {
    redirect: 'error',
    method,
    signal: signal || AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
  }
  const isImage = url.endsWith('/images/generations') || url.endsWith('/images/edits')
  if (body instanceof FormData) {
    delete opts.headers['Content-Type']
    opts.body = body
  } else if (body) opts.body = JSON.stringify(body)
  let r
  try {
    r = await fetch(url, opts)
  } catch (e) {
    if (opts.signal.aborted) fail(504, '请求已停止或超时。上游可能已经接收任务，重试前请核对用量。')
    if (!mgmt && isImage)
      throw Object.assign(Error('等待上游响应时连接中断。'), { status: 502, uncertain: true })
    fail(502, mgmt ? '无法连接本机授权网关。' : '连接生图服务失败，请检查网络与服务状态。')
  }
  // Bound the response before decoding a large JSON/base64 string into memory.
  const limit = r.ok && isImage ? 64 * 1024 * 1024 : 4 * 1024 * 1024
  let data
  try {
    if (Number(r.headers.get('content-length')) > limit) {
      await r.body?.cancel()
      fail(502, '上游响应过大。')
    }
    const chunks = []
    let size = 0
    for await (const chunk of r.body) {
      size += chunk.length
      if (size > limit) fail(502, '上游响应过大。')
      chunks.push(chunk)
    }
    data = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch (e) {
    if (r.ok && !mgmt && isImage)
      throw Object.assign(Error('已收到上游响应，但未能完整读取图片。'), {
        status: 502,
        uncertain: true,
      })
    if (e.status) throw e
    if (opts.signal.aborted) fail(504, '等待响应超时，请先检查任务状态。')
    if (r.ok) fail(502, '服务返回了无法解析的响应，请检查网络和网关状态。')
  }
  if (!r.ok) {
    const code = data?.error?.code || data?.code
    const msgs = {
      400: '参数不受支持，请核对模型、尺寸及质量。',
      401: '凭据无效或已过期，请重新登录或检查密钥。',
      402: '请检查可用额度和计费状态。',
      403: '当前账号没有访问权限，请核对模型权限与可用地区。',
      404: '找不到模型或接口，请检查模型权限。',
      413: '文件过大。',
      429: '已达到速率或用量限制，请检查可用额度。',
      503: '没有可用的模型或账号。',
    }
    const codes = {
      billing_hard_limit_reached: '账号已达到用量上限。',
      insufficient_quota: '可用额度不足。',
      moderation_blocked: '请求未通过内容检查。',
      content_policy_violation: '请求未通过内容检查。',
      model_not_found: '所选模型不可用。',
    }
    if (isImage && !mgmt && /proxyconnect tcp|proxy connection refused/i.test(String(data?.error?.message || data?.message || ''))) {
      fail(r.status, '生图网关无法连接当前系统代理。请核对代理端口是否正在监听。')
    }
    const timing = throttleInfo(r, data)
    const limit = !mgmt && isImage && r.status === 429 ? limitDescription(timing) : ''
    const message =
      (mgmt
        ? '网关管理请求失败。'
        : limit || (Object.hasOwn(codes, code) && codes[code]) || msgs[r.status] || '上游请求失败。') +
      ' (HTTP ' +
      r.status +
      ')'
    throw Object.assign(Error(message), { status: r.status, ...timing })
  }
  return data
}
export class LocalGateway {
  constructor(dir, resolveProxy = systemProxy) {
    this.resolveProxy = resolveProxy
    this.dir = dir
    this.authDir = join(dir, 'auth')
    this.key = secret()
    this.admin = secret()
    this.pending = null
    this.listeners = []
    this.ready = false
  }
  async route() {
    try {
      const env = gatewayEnvironment(await this.resolveProxy())
      return { env, stamp: JSON.stringify([env.HTTPS_PROXY || '', env.NO_PROXY]) }
    } catch {
      fail(503, '无法读取或应用 Windows 系统代理。请检查系统代理或自动配置规则后重新连接。')
    }
  }
  async routeChanged() {
    return this.ready && (await this.route()).stamp !== this.routeStamp
  }
  async start() {
    const { env, stamp } = await this.route()
    this.proxyMode = env.HTTPS_PROXY ? 'system' : 'direct'
    const exe = join(this.dir, 'cli-proxy-api-8.1.43.exe')
    await mkdir(this.dir, { recursive: true })
    if (!(await stat(exe).catch(() => null))) {
      const script = join(import.meta.dirname, 'gateway', 'install.ps1')
      await new Promise((resolve, reject) => {
        const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script], {
          cwd: this.dir,
          windowsHide: true,
          stdio: 'ignore',
          timeout: 180000,
        })
        ps.once('error', reject)
        ps.once('exit', (code) =>
          code === 0
            ? resolve()
            : reject(
                Object.assign(
                  new Error('账号网关下载或校验失败，请检查 GitHub 连接与 PowerShell 设置。'),
                  { status: 503 },
                ),
              ),
        )
      })
    }
    if (
      createHash('sha256')
        .update(await readFile(exe))
        .digest('hex') !== versionHash
    )
      fail(500, '本地网关校验失败，请恢复原版程序。')
    await mkdir(this.authDir, { recursive: true })
    const probe = createServer()
    const port = await listen(probe, 0)
    await new Promise((r) => probe.close(r))
    this.base = 'http://' + host + ':' + port
    const cfg = join(this.dir, 'gateway-' + secret().slice(0, 16) + '.yaml')
    const text = [
      'config-version: 8',
      'server:',
      '  host: "127.0.0.1"',
      '  port: ' + port,
      '  discovery:',
      '    enabled: false',
      'management:',
      '  allow-remote: false',
      '  secret-key: "' + this.admin + '"',
      '  disable-control-panel: true',
      '  disable-auto-update-panel: true',
      'access:',
      '  api-keys:',
      '    - "' + this.key + '"',
      'oauth:',
      '  auth-dir: ' + JSON.stringify(this.authDir.replaceAll('\\', '/')),
      'routing:',
      '  retry:',
      '    request-retry: 0',
      '    max-retry-credentials: 1',
      'multimedia:',
      '  disable-image-generation: false',
      'observability:',
      '  logs:',
      '    logging-to-file: false',
      '    request-log: false',
      '  usage:',
      '    usage-statistics-enabled: false',
      '',
    ].join('\n')
    await writeFile(cfg, text, { mode: 0o600, flag: 'wx' })
    this.config = cfg
    const child = spawn(exe, ['--config', cfg, '--local-model'], {
      windowsHide: true,
      cwd: this.dir,
      env,
      stdio: 'ignore',
    })
    this.child = child
    const dead = () => {
      if (this.child === child) {
        this.ready = false
        this.child = null
        this.cleanup()
        this.removeConfig()
      }
    }
    child.on('error', dead)
    child.on('exit', dead)
    for (let i = 0; i < 70 && this.child === child; i++) {
      await pause(150)
      try {
        const r = await this.manage('credentials')
        if (this.child === child && (Array.isArray(r.files) || r.files === null)) {
          this.routeStamp = stamp
          this.ready = true
          return
        }
      } catch (e) {
        if (e.status === 401 || e.status === 403) break
      }
    }
    this.close()
    fail(503, '授权网关未能启动，请检查本机运行环境。')
  }
  manage(path, method = 'GET', body) {
    return jsonFetch(this.base + '/v8/management/' + path, this.admin, {
      method,
      body,
      timeout: 5500,
      mgmt: true,
    })
  }
  async accounts() {
    if (!this.ready) fail(503, '账号网关未运行。')
    const { files = [] } = await this.manage('credentials')
    return (files || []).filter(
      (x) => String(x.provider || x.type).toLowerCase() === 'codex' && !x.disabled,
    )
  }
  async available() {
    // The credentials endpoint comes up before the image routes are registered.
    // Only poll local GETs. A generation is never replayed by this check.
    const until = Date.now() + 25000
    const base = this.base
    do {
      if (!this.ready || base !== this.base) break
      const r = await jsonFetch(base + '/v1/models', this.key, { mgmt: true, timeout: 3000 })
      const list = models.filter((id) => r.data?.some((x) => x?.id === id))
      if (list.length) return list
      if (Date.now() >= until) break
      await pause(300)
    } while (this.ready && base === this.base)
    fail(503, '本地网关尚未列出生图模型，请检查连接。没有提交生图请求。')
  }
  cleanup() {
    clearTimeout(this.timer)
    for (const server of this.listeners) {
      server.close()
      server.closeIdleConnections()
    }
    this.listeners = []
    this.pending = null
  }
  async cancel() {
    const pending = this.pending
    this.cleanup()
    if (pending)
      await this.manage('oauth/session?state=' + encodeURIComponent(pending.state), 'DELETE').catch(
        () => {},
      )
  }
  async begin() {
    if (this.busy) fail(409, '正在打开授权窗口，请稍等。')
    if (this.pending) return { url: this.pending.url }
    this.busy = true
    try {
      if ((await this.accounts()).length) fail(409, '已有登录账号，请先退出当前账号。')
      const response = await this.manage('oauth/auth-url?provider=codex')
      const u = new URL(response.url)
      if (
        u.origin !== 'https://auth.openai.com' ||
        u.username ||
        u.password ||
        u.pathname !== '/oauth/authorize' ||
        !equal(u.searchParams.get('state'), response.state) ||
        u.searchParams.get('redirect_uri') !== 'http://localhost:1455/auth/callback' ||
        !u.searchParams.has('code_challenge')
      )
        fail(502, '未获得受信任的 OpenAI 授权地址。')
      this.pending = { state: response.state, url: u.href, used: false }
      try {
        for (const address of ['127.0.0.1', '::1']) {
          const server = createServer((req, res) => this.receive(req, res))
          try {
            await listen(server, 1455, address)
            this.listeners.push(server)
          } catch (e) {
            if (address === '::1' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(e.code)) continue
            throw e
          }
        }
      } catch {
        await this.cancel()
        fail(409, '登录回调端口 1455 已被占用，请结束其他登录流程再重试。')
      }
      this.timer = setTimeout(() => {
        this.cancel().catch(() => {})
      }, 300000)
      return { url: u.href }
    } finally {
      this.busy = false
    }
  }
  async receive(req, res) {
    const answer = (status, msg) => {
      res.writeHead(status, {
        'Content-Type': 'text/html;charset=utf-8',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      })
      res.end(
        '<!doctype html><meta charset="utf-8"><title>Image 2 · 账号授权</title><body style="font:18px system-ui;padding:10vh 8vw;color:#193853"><h2>Image 2</h2>' +
          msg +
          '</body>',
      )
    }
    try {
      const u = new URL(req.url, 'http://localhost:1455')
      const p = this.pending
      if (
        !p ||
        req.method !== 'GET' ||
        req.headers.host !== 'localhost:1455' ||
        u.pathname !== '/auth/callback' ||
        p.used ||
        !equal(p.state, u.searchParams.get('state'))
      )
        return answer(400, '本次授权无效，请回到工作台重新发起。')
      const code = u.searchParams.get('code'),
        error = u.searchParams.get('error')
      if (!code && !error) return answer(400, '未收到授权结果。')
      p.used = true
      try {
        await this.manage('oauth/callback', 'POST', {
          provider: 'codex',
          state: p.state,
          ...(error ? { error: 'access_denied' } : { code }),
        })
      } catch (e) {
        if (this.pending === p) p.used = false
        throw e
      }
      answer(
        200,
        error ? '已取消登录。可以关闭本页。' : '已收到授权结果。请返回工作台查看登录状态。',
      )
    } catch {
      answer(502, '授权回调失败，请回到工作台重试。')
    }
  }
  async status() {
    if (!this.pending) return 'idle'
    const s = this.pending.state
    const r = await this.manage('oauth/status?state=' + encodeURIComponent(s))
    if (this.pending?.state !== s) return 'idle'
    if (['ok', 'error'].includes(r.status)) this.cleanup()
    return r.status
  }
  async logout() {
    await this.cancel()
    const accounts = await this.accounts()
    if (accounts.length !== 1) fail(409, '仅允许退出工作台当前的单个账号。')
    await this.manage('credentials?name=' + encodeURIComponent(accounts[0].name), 'DELETE')
  }
  removeConfig() {
    if (!this.config) return
    try {
      unlinkSync(this.config)
      this.config = null
    } catch {}
  }
  close() {
    this.cleanup()
    this.ready = false
    if (this.child) {
      this.child.kill()
      this.child = null
    }
    this.removeConfig()
  }
}
