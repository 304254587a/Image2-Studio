import { stat, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { fail, models } from './gateway.mjs'

const official = 'https://api.openai.com/v1'
export const authRoutes = new Set([
  '/api/login',
  '/api/poll',
  '/api/cancel-login',
  '/api/key',
  '/api/disconnect',
])

function codexOwner(a) {
  const identity = a.account_id || a.accountId || a.email || a.name || a.id
  return identity ? createHash('sha256').update('codex:' + String(identity)).digest('hex') : null
}

export class Connections {
  constructor(dir, gateway, call) {
    this.marker = join(dir, 'authorized')
    this.gateway = gateway
    this.call = call
    this.busy = false
    this.reset()
  }
  reset() {
    this.active = 'none'
    this.queueOwner = null
    this.id = null
    this.key = ''
    this.list = null
    this.error = ''
  }
  get ready() {
    return this.active === 'key' || (this.active === 'codex' && this.gateway.ready)
  }
  state() {
    return {
      active: this.active,
      ready: this.ready,
      warming_up: !!(this.refreshing || (this.busy && !this.gateway.pending)),
      gateway: this.gateway.ready,
      proxy_mode: this.gateway.ready ? this.gateway.proxyMode : undefined,
      pending: !!this.gateway.pending,
      models: this.list ?? models,
      models_reported: this.list !== null,
      connection_id: this.id,
      error: this.error,
    }
  }
  check(input) {
    if (this.busy) fail(409, '正在更改账号连接，请稍后再试。')
    if (
      (input.connection_id != null && input.connection_id !== this.id) ||
      (input.provider != null && input.provider !== this.active)
    )
      fail(409, '账号连接已变化，请刷新页面并核对当前账号。')
  }
  target(model) {
    if (!this.ready || this.gateway.pending) fail(409, '请先完成账号登录或连接官方 API Key。')
    if (this.list && !this.list.includes(model))
      fail(400, '当前通道未列出所选模型，请查看模型列表并手动选择。')
    return this.active === 'codex'
      ? { url: this.gateway.base + '/v1', key: this.gateway.key }
      : { url: official, key: this.key }
  }
  async boot() {
    if (this.gateway.ready) return
    try {
      await this.gateway.start()
    } catch (e) {
      this.gateway.close()
      throw e
    }
  }
  async connect() {
    const accounts = await this.gateway.accounts()
    if (accounts.length > 1)
      fail(409, '网关中有多个可用账号，无法确定使用哪个账号。请先在本机确认授权记录。')
    if (!accounts.length) return false
    const list = await this.gateway.available()
    if (!this.gateway.ready) fail(503, '网关连接已中断，请重新连接。')
    await writeFile(this.marker, 'codex')
    this.list = list.length ? list : null
    this.id = randomUUID()
    this.active = 'codex'
    this.queueOwner = codexOwner(accounts[0])
    this.error = ''
    return true
  }
  async prepareImages(drain) {
    if (this.active !== 'codex' || !this.gateway.routeChanged) return
    if (this.routeCheck) return this.routeCheck
    const id = this.id
    const owner = this.queueOwner
    this.routeCheck = (async () => {
      const gw = this.gateway
      if (!(await gw.routeChanged())) return
      // Finish all requests that have left the process. Concurrent new jobs wait
      // on the same preflight and obtain the new endpoint before dispatch.
      await drain()
      if (!owner || this.id !== id || this.active !== 'codex' || gw.pending || this.busy)
        fail(409, '账号连接已变化。已停止派发，请核对连接。')
      this.refreshing = true
      try {
        gw.close()
        await gw.start()
        const accounts = await gw.accounts()
        if (accounts.length !== 1 || codexOwner(accounts[0]) !== owner)
          fail(409, '重新载入的账号与工作台不一致。没有提交生图请求。')
        const list = await gw.available()
        if (!gw.ready || this.id !== id || this.active !== 'codex')
          fail(409, '工作台连接已停止。没有提交生图请求。')
        this.list = list
      } catch (e) {
        gw.close()
        this.error = e.status ? e.message : '更新系统代理失败，请检查模型连接。'
        throw e
      } finally {
        this.refreshing = false
      }
    })()
    try {
      await this.routeCheck
    } finally {
      this.routeCheck = null
    }
  }
  async restore() {
    this.busy = true
    try {
      if ((await stat(this.marker).catch(() => null))?.isFile()) {
        await this.boot()
        if (!(await this.connect())) {
          this.error = '本机未找到上次的授权记录，请重新连接。'
          this.gateway.close()
        }
      }
    } catch (e) {
      this.gateway.close()
      this.error = e.status ? e.message : '恢复登录失败，请重新连接。'
    } finally {
      this.busy = false
    }
  }
  // Only one change may run at a time, including OAuth polling and startup restore.
  async change(path, input, clearJobs) {
    this.check(input)
    this.busy = true
    try {
      switch (path) {
        case '/api/login': {
          if (this.active !== 'none') fail(409, '请先断开当前通道。')
          this.error = ''
          await this.boot()
          if (this.gateway.pending) return await this.gateway.begin()
          if (await this.connect()) return { connected: true }
          return await this.gateway.begin()
        }
        case '/api/poll': {
          if (!this.gateway.pending) return
          const result = await this.gateway.status()
          if (result === 'error') {
            this.error = '授权未完成或已取消。请检查 Windows 代理及网络后重新登录。'
            this.gateway.close()
          }
          if (result === 'ok' && !(await this.connect()))
            this.error = '尚未检测到授权记录，请再次点击连接。'
          return
        }
        case '/api/cancel-login':
          if (this.gateway.pending) await this.gateway.cancel()
          if (this.active === 'none') this.gateway.close()
          this.error = ''
          return
        case '/api/key': {
          if (this.active !== 'none' || this.gateway.pending)
            fail(409, '请先结束当前账号连接或授权。')
          const key = typeof input.key === 'string' ? input.key.trim() : ''
          if (!/^sk-[\x21-\x7e]{10,450}$/.test(key)) fail(400, '请输入有效的 OpenAI API Key。')
          const r = await this.call(official + '/models', key, { timeout: 18000 })
          if (!Array.isArray(r?.data)) fail(502, '上游未返回有效的模型列表。')
          const supported = models.filter((id) => r.data.some((m) => m?.id === id))
          // Empty lists are also used by local adapters that cannot enumerate models.
          this.list = r.data.length ? supported : null
          this.gateway.close()
          this.key = key
          this.active = 'key'
          this.queueOwner = createHash('sha256')
            .update('key:' + key)
            .digest('hex')
          this.id = randomUUID()
          this.error = ''
          return
        }
        case '/api/disconnect':
          if (this.active === 'codex') {
            if (input.confirm !== true) fail(400, '请确认退出登录。')
            if (!this.gateway.ready) await this.boot()
            await this.gateway.logout()
            await rm(this.marker, { force: true })
          } else await this.gateway.cancel()
          this.gateway.close()
          this.reset()
          clearJobs()
      }
    } finally {
      this.busy = false
    }
  }
}
