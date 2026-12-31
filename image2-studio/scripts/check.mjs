import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const client = join(import.meta.dirname, 'client.mjs')
const endpoint = 'http://127.0.0.1:4183/health'

async function query(command) {
  const { stdout } = await execute(process.execPath, [client, command], {
    windowsHide: true,
    timeout: 7000,
    maxBuffer: 65536,
  })
  return JSON.parse(stdout)
}

async function inspect() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  const info = { skill: 'image2-studio', node: process.versions.node }
  if (
    process.platform !== 'win32' ||
    process.arch !== 'x64' ||
    major < 22 ||
    (major === 22 && minor < 16)
  ) {
    return {
      ...info,
      environment: 'unsupported',
      message: '需要 Windows x64 和 Node.js 22.16 以上版本。',
    }
  }
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  info.version = manifest.version
  try {
    const { default: sharp } = await import('sharp')
    const { exactOutput } = await import('./output.mjs')
    const bytes = await sharp({
      create: { width: 6, height: 4, channels: 4, background: '#bde8f1' },
    })
      .png()
      .toBuffer()
    const sample = await exactOutput({ bytes, fmt: 'png' }, '4x4')
    const { info: decoded } = await sharp(sample.bytes).raw().toBuffer({ resolveWithObject: true })
    if (decoded.width !== 4 || decoded.height !== 4 || sample.source_size !== '6x4') throw Error()
    info.environment = 'ready'
  } catch {
    return {
      ...info,
      environment: 'invalid',
      message: '图片处理自检失败，请核对 Windows x64、Node.js 和随包依赖。',
    }
  }
  if (process.argv.includes('--offline')) return info
  let response
  try {
    response = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(2500) })
  } catch (error) {
    return { ...info, service: error.cause?.code === 'ECONNREFUSED' ? 'stopped' : 'unreachable' }
  }
  const body = await response.json().catch(() => null)
  if (!response.ok || body?.app !== 'image2-studio' || body.ok !== true)
    return { ...info, service: 'port_in_use' }
  if (response.headers.get('x-studio-version') !== info.version)
    return { ...info, service: 'version_mismatch' }
  try {
    const { connected, provider, proxy_mode, running, batch, queue_error, warming_up } = await query('status')
    const result = {
      ...info,
      service: 'ready',
      connected,
      warming_up: !!warming_up,
      provider,
      proxy_mode,
      running,
      batch,
      queue_error,
    }
    if (connected) {
      const list = await query('models')
      result.models_reported = list.models_reported
      result.models = list.data.map((item) => item.id)
    }
    return result
  } catch {
    return { ...info, service: 'local_api_unavailable' }
  }
}

// Optional retrospective diagnosis only. Never treat a historical log as a live quota
// check or a reason to refuse a manually confirmed request after credit recovery.
async function lastImageLimit() {
  const { readdir, open } = await import('node:fs/promises')
  const { throttleInfo, limitDescription } = await import('./pacing.mjs')
  if (!process.env.LOCALAPPDATA) return null
  const dir = join(process.env.LOCALAPPDATA, 'Image2Studio', 'logs')
  const logs = (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .map(entry => entry.isFile() && entry.name.match(/^error-v1-images-(?:edits|generations)-(\d{4}-\d{2}-\d{2}T\d{6})-[a-f0-9]+\.log$/i))
    .filter(Boolean).sort((a,b) => b[1].localeCompare(a[1])).slice(0,16)
  let result = null
  for (const match of logs) {
    let f
    try {
      f = await open(join(dir,match[0]),'r')
      const meta = await f.stat()
      const size = Math.min(meta.size, 32768)
      const tail = Buffer.alloc(size)
      await f.read(tail,0,size,meta.size-size)
      const text = tail.toString('utf8')
      const pos = text.lastIndexOf('=== RESPONSE ===')
      if (pos < 0) continue
      const section = text.slice(pos)
      if (!/^Status:\s*429\s*$/mi.test(section)) continue
      const body = section.match(/^\{"error":.*\}\s*$/m)
      if (!body) continue
      const payload = JSON.parse(body[0])
      const after = section.match(/^Retry-After:\s*([^\r\n]+)$/mi)
      const headers = new Headers()
      if (after) headers.set('retry-after', after[1].trim())
      const at = Math.floor(meta.mtimeMs/1000)*1000
      const info = throttleInfo({status:429,headers},payload,at)
      if (!result) result = {
        historical: true, observed_at:new Date(at).toISOString(), http:429,
        kind:info.quota?'quota_exhausted':'rate_limit', message:limitDescription(info),
        reset_at:info.quotaResetAt ? new Date(info.quotaResetAt).toISOString() : undefined,
        limit_window_minutes:info.quotaWindowMin,
        retry_after_ms:info.limited ? info.retryMs || undefined : undefined,
      }
      if (!result.reset_at || result.limit_window_minutes) break
      const until = Date.parse(result.reset_at)
      if (info.quotaWindowMin && info.quotaResetAt && Math.abs(until-info.quotaResetAt) <= 4000) {
        result.limit_window_minutes = info.quotaWindowMin
        result.reset_at = new Date(info.quotaResetAt).toISOString()
        result.message = limitDescription(info)
        break
      }
    } catch { /* Ignore a rotated or incomplete response. */ }
    finally { if (f) await f.close().catch(()=>{}) }
  }
  return result
}

const result = await inspect()
if (process.argv.includes('--last-limit')) result.last_image_limit = await lastImageLimit()
console.log(JSON.stringify(result))
if (result.environment !== 'ready' || (result.service && result.service !== 'ready'))
  process.exitCode = 1
