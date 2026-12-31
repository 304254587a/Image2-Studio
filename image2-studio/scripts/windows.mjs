import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const endpoints = ['auth.openai.com', 'chatgpt.com', 'api.openai.com']
const loopback = ['localhost', '127.0.0.1', '::1']

// Resolve Windows Internet Options, including bypass/PAC decisions, for known HTTPS hosts.
// The PowerShell program is fixed. Neither a URL nor user input becomes command text.
export async function systemProxy() {
  const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const code = [
    "$ErrorActionPreference='Stop'",
    '$proxy=[System.Net.WebRequest]::GetSystemWebProxy()',
    '$result=@{}',
    "foreach($name in @('auth.openai.com','chatgpt.com','api.openai.com')){",
    "$target=[Uri]('https://'+$name+'/')",
    '$address=$proxy.GetProxy($target)',
    "if(!$address -or $address -eq $target){ $result[$name]='' }",
    'else { $result[$name]=$address.AbsoluteUri }',
    '}',
    '$result | ConvertTo-Json -Compress',
  ].join('\n')
  const { stdout } = await execute(ps, ['-NoProfile', '-NonInteractive', '-Command', code], {
    windowsHide: true,
    timeout: 12000,
    maxBuffer: 8192,
  })
  return JSON.parse(stdout.trim().replace(/^\uFEFF/, ''))
}

export function gatewayEnvironment(routes, source = process.env) {
  const env = Object.fromEntries(
    Object.entries(source).filter(([key]) =>
      /^(systemroot|windir|path|temp|tmp|userprofile|appdata|localappdata|homedrive|homepath|programdata|SSL_CERT_FILE)$/i.test(
        key,
      ),
    ),
  )
  const skip = [...loopback]
  const proxies = new Set()
  for (const host of endpoints) {
    const value = routes[host]
    if (value === '') {
      skip.push(host)
      continue
    }
    if (typeof value !== 'string') throw Error('Missing system proxy result')
    const url = new URL(value)
    if (
      !['http:', 'https:', 'socks5:', 'socks5h:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      !['', '/'].includes(url.pathname) ||
      url.search ||
      url.hash
    )
      throw Error('Unsupported system proxy')
    proxies.add(url.protocol + '//' + url.host)
  }
  // CLIProxyAPI uses a single proxy per scheme. Never silently route a host to a different proxy.
  if (proxies.size > 1) throw Error('Multiple HTTPS proxies')
  if (proxies.size) env.HTTPS_PROXY = [...proxies][0]
  env.NO_PROXY = (proxies.size ? skip : loopback).join(',')
  return env
}

export function browserCandidates(env = process.env, exists = existsSync) {
  const dirs = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)
  const found = []
  for (const [name, path] of [
    ['Chrome', 'Google/Chrome/Application/chrome.exe'],
    ['Edge', 'Microsoft/Edge/Application/msedge.exe'],
  ]) {
    const exe = dirs.map((dir) => join(dir, path)).find(exists)
    if (exe) found.push({ name, exe })
  }
  found.push({ name: 'Windows', exe: join(env.SystemRoot, 'System32', 'rundll32.exe') })
  return found
}

// Only launch the local app or its single-use authorization redirect. Never pass OAuth data to a process.
export async function openExternal(address, candidates = browserCandidates(), launch = spawn) {
  const url = new URL(address)
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/(?:authorize\/[a-f0-9]{64})?$/.test(url.pathname)
  )
    throw Error('Expected a local Studio URL')
  for (const { name, exe } of candidates) {
    const args = name === 'Windows' ? ['url.dll,FileProtocolHandler', url.href] : [url.href]
    try {
      await new Promise((resolve, reject) => {
        const child = launch(exe, args, {
          stdio: 'ignore',
          detached: true,
          windowsHide: false,
          shell: false,
        })
        child.once('error', reject)
        child.once('spawn', () => {
          child.unref()
          resolve()
        })
      })
      return name
    } catch {}
  }
  throw Error('Could not launch a browser')
}
