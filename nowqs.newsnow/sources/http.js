'use strict'

const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const tls = require('node:tls')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

// 与 fetch 的 20 跳上限保持一致
const MAX_REDIRECTS = 20
// 只有「连不上代理本身」的错误码才归为代理不可用；其余（代理已转发后的目标/链路错误）保持原样
const PROXY_UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

let proxyUrl = ''

function setProxy(url) {
  // 仅使用用户在设置页显式配置的代理，避免系统环境变量代理干扰直连抓取
  proxyUrl = String(url || '').trim()
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
}

function stripTags(s) {
  const raw = String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  return decodeEntities(raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')).trim()
}

function decodeGBK(buf) {
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    return Buffer.from(buf).toString('utf8')
  }
}

function parseRelativeDate(text, now = Date.now()) {
  const s = String(text || '').trim()
  if (!s) return now
  let m = /(\d+)\s*(?:秒|sec|s)(?:钟)?前/.exec(s)
  if (m) return now - Number(m[1]) * 1000
  m = /(\d+)\s*(?:分|分钟|min|m)(?:钟)?前/.exec(s)
  if (m) return now - Number(m[1]) * 60000
  m = /(\d+)\s*(?:小时|时|hour|hr|h)(?:前|之前)?/.exec(s)
  if (m) return now - Number(m[1]) * 3600000
  m = /(\d+)\s*天前/.exec(s)
  if (m) return now - Number(m[1]) * 86400000
  if (/今天|今日|today/.test(s)) {
    const t = /(\d{1,2}):(\d{2})/.exec(s)
    const d = new Date(now)
    d.setHours(t ? Number(t[1]) : 0, t ? Number(t[2]) : 0, 0, 0)
    return d.getTime()
  }
  if (/昨天|昨日|yesterday/.test(s)) {
    const t = /(\d{1,2}):(\d{2})/.exec(s)
    const d = new Date(now - 86400000)
    d.setHours(t ? Number(t[1]) : 0, t ? Number(t[2]) : 0, 0, 0)
    return d.getTime()
  }
  const ts = Date.parse(s.replace(/-/g, '/'))
  return Number.isFinite(ts) ? ts : now
}

function safeDecode(s) {
  try { return decodeURIComponent(s) } catch { return s }
}

// 代理分支拿到的是 Node 原生 headers（值为字符串或数组），直连分支是 WHATWG Headers；
// 统一转成 Headers，保证 fetchers 里的 getSetCookie()/get() 在代理下也能取到 Set-Cookie。
function toHeaders(raw) {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw || {})) {
    if (value == null) continue
    for (const one of Array.isArray(value) ? value : [value]) {
      try { headers.append(key, String(one)) } catch {}
    }
  }
  return headers
}

// 与 fetch 的 redirect: 'follow' 对齐：301/302 的 POST 与 303 的非 GET/HEAD 降级为 GET 并丢弃请求体
// （连同由请求体派生的头），307/308 保持原方法与原请求体。
function redirectOptions(status, opts) {
  const next = Object.assign({}, opts, { redirects: (opts.redirects || 0) + 1 })
  const method = String(opts.method || 'GET').toUpperCase()
  const toGet = (status === 303 && method !== 'GET' && method !== 'HEAD') ||
    ((status === 301 || status === 302) && method === 'POST')
  if (toGet) {
    next.method = 'GET'
    next.body = undefined
    if (next.headers) {
      const kept = Object.assign({}, next.headers)
      for (const key of Object.keys(kept)) {
        if (/^content-(length|type|encoding|language|location)$/i.test(key)) delete kept[key]
      }
      next.headers = kept
    }
  }
  return next
}

function viaProxy(url, opts, timeoutMs) {
  let pu
  try {
    pu = new URL(proxyUrl)
  } catch {
    return Promise.reject(new Error(`Proxy unavailable: invalid proxy URL "${proxyUrl}"`))
  }
  const target = new URL(url)
  const isHttpsProxy = pu.protocol === 'https:'
  const transport = isHttpsProxy ? https : http
  const proxyName = `${pu.protocol}//${pu.host}`
  const proxyPort = pu.port || (isHttpsProxy ? 443 : 80)
  const startedAt = Date.now()
  const proxyUnavailable = (detail) => new Error(`Proxy unavailable (${proxyName}): ${detail}`)
  // 代理 URL 内嵌 user:pass 时附带 Basic 认证头（设置页不新增该项）
  const proxyAuth = pu.username || pu.password
    ? { 'Proxy-Authorization': 'Basic ' + Buffer.from(`${safeDecode(pu.username)}:${safeDecode(pu.password)}`).toString('base64') }
    : null
  // IP 字面量不能作为 SNI（RFC 6066 / Node 会直接抛错），此时只发无 SNI 的握手并用 IP 校验证书
  const bareHost = target.hostname.replace(/^\[|\]$/g, '')
  const isIpTarget = net.isIP(bareHost) !== 0
  return new Promise((resolve, reject) => {
    // 单一硬截止：一次尝试（CONNECT + TLS 握手 + 请求 + 响应体）共享同一份预算。
    // 不能用 socket 的「不活动计时」——TCP 重传会重置它，实测总耗时会翻倍到约 2×timeoutMs。
    let settled = false
    let timer = null
    let activeReq = null
    let activeSocket = null
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const fail = (err) => finish(reject, err)
    const done = (value) => finish(resolve, value)
    const timeoutError = () => {
      const err = new Error(`Request timeout for ${target.hostname}`)
      err.viaProxyTimeout = true
      return err
    }
    timer = setTimeout(() => {
      fail(timeoutError())
      // 已结算后再断开底层连接，避免泄漏；不带 error 参数，防止产生无人监听的 error 事件
      for (const s of [activeSocket, activeReq]) {
        if (s && typeof s.destroy === 'function') {
          try { s.destroy() } catch {}
        }
      }
    }, timeoutMs)

    const handleResponse = (res) => {
      res.on('error', fail)
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        if ((opts.redirects || 0) >= MAX_REDIRECTS) return fail(new Error(`Too many redirects for ${target.hostname}`))
        // 跳转沿用剩余预算（下限 500ms），避免每跳各领一份完整超时
        const left = Math.max(500, timeoutMs - (Date.now() - startedAt))
        return done(fetchRaw(new URL(res.headers.location, target).toString(), redirectOptions(res.statusCode, opts), left))
      }
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const buf = Buffer.concat(chunks)
        // 与 fetch 一致：非 2xx（含没有 Location 的 3xx）一律当错误，除非显式 allowError
        if ((res.statusCode < 200 || res.statusCode >= 300) && !opts.allowError) {
          return fail(new Error(`HTTP ${res.statusCode} for ${target.hostname}`))
        }
        // 直连分支返回 WHATWG Headers，代理分支统一成同一形态，fetchers 的 getSetCookie()/get() 才可用
        done({ ok: true, status: res.statusCode, headers: toHeaders(res.headers), buffer: buf, text: () => buf.toString('utf8') })
      })
    }

    const body = opts.body
    const hasBodyLength = typeof body === 'string' || Buffer.isBuffer(body)
    const requestHeaders = Object.assign(
      { Host: target.host, 'User-Agent': UA, Accept: '*/*' },
      hasBodyLength ? { 'Content-Length': Buffer.byteLength(body) } : {},
      opts.headers || {}
    )

    // 明文 http 目标：向代理发送 absolute-form 请求（http://host/path），由代理转发
    if (target.protocol !== 'https:') {
      const req = transport.request({
        hostname: pu.hostname,
        port: proxyPort,
        method: opts.method || 'GET',
        path: url,
        headers: proxyAuth ? Object.assign({}, requestHeaders, proxyAuth) : requestHeaders,
      }, handleResponse)
      activeReq = req
      req.on('error', (e) => fail(e.viaProxyTimeout || !PROXY_UNREACHABLE_CODES.has(e.code) ? e : proxyUnavailable(e.message)))
      req.end(opts.body || undefined)
      return
    }

    // https 目标：先与代理建立 CONNECT 隧道，再在隧道上完成 TLS 握手后发送明文 HTTP
    const connect = transport.request({
      hostname: pu.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${target.hostname}:${target.port || 443}`,
      headers: Object.assign({ Host: `${target.hostname}:${target.port || 443}` }, proxyAuth || {}),
    })
    activeReq = connect
    connect.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        return fail(proxyUnavailable(`CONNECT ${res.statusCode}`))
      }
      activeSocket = socket
      const secure = tls.connect({
        socket,
        // host 既用于证书身份校验（servername 缺失时的回落项），也不会发起新连接（socket 已给出）
        host: bareHost,
        servername: isIpTarget ? undefined : target.hostname,
        ALPNProtocols: ['http/1.1'],
        // 与直连（fetch/undici）保持一致：校验证书链与主机名
        rejectUnauthorized: true,
      })
      activeSocket = secure
      secure.on('error', fail)
      const req = http.request({
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname + target.search,
        method: opts.method || 'GET',
        headers: requestHeaders,
        // 关键：不能设置 agent:false——那会让 Node 新建默认 Agent 接管连接并忽略
        // 这里的 createConnection（表现为绕过隧道、明文直连 443 而失败）。
        // 仅在 agent 留空且提供 createConnection 时，请求才复用已建立的隧道 socket。
        createConnection: () => secure,
      }, handleResponse)
      activeReq = req
      req.on('error', fail)
      req.end(opts.body || undefined)
    })
    connect.on('error', (e) => fail(proxyUnavailable(e.message)))
    connect.end()
  })
}

async function fetchRaw(url, opts = {}, timeoutMs = 10000) {
  const headers = Object.assign({
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/json,application/xml;q=0.9,*/*;q=0.8',
  }, opts.headers || {})
  if (proxyUrl) return viaProxy(url, { headers, method: opts.method, body: opts.body, allowError: opts.allowError, redirects: opts.redirects }, timeoutMs)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method: opts.method || 'GET', headers, body: opts.body, signal: ac.signal, redirect: 'follow' })
    if (!res.ok && !opts.allowError) throw new Error(`HTTP ${res.status} for ${new URL(url).hostname}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    return { ok: true, status: res.status, headers: res.headers, buffer, text: () => buffer.toString('utf8') }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchWithRetry(url, opts = {}, timeoutMs = 10000, retries = 2) {
  let last
  for (let i = 0; i <= retries; i++) {
    try {
      return await fetchRaw(url, opts, timeoutMs)
    } catch (e) {
      last = e
      if (i < retries) await new Promise((r) => setTimeout(r, 250 * (i + 1)))
    }
  }
  throw last
}

async function fetchText(url, opts = {}, timeoutMs = 8000) {
  return (await fetchWithRetry(url, opts, timeoutMs, 1)).text()
}

async function fetchJson(url, opts = {}, timeoutMs = 8000) {
  const text = await fetchText(url, opts, timeoutMs)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`Invalid JSON from ${new URL(url).hostname}`)
  }
}

async function fetchBuffer(url, opts = {}, timeoutMs = 8000) {
  return (await fetchWithRetry(url, opts, timeoutMs, 1)).buffer
}

function tagText(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i')
  const m = re.exec(block)
  return m ? stripTags(m[1]) : ''
}

function parseRSS(xml) {
  const text = String(xml || '')
  const blocks = [...text.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)]
  return blocks.map((m) => {
    const b = m[2]
    const linkMatch = /<link(?:\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*)?>([\s\S]*?)<\/link>|<link(?:\s[^>]*href\s*=\s*["']([^"']+)["']\s*\/?)/i.exec(b)
    const link = linkMatch ? decodeEntities((linkMatch[1] || linkMatch[3] || stripTags(linkMatch[2] || '')).trim()) : ''
    const title = tagText(b, 'title')
    const desc = tagText(b, 'description') || tagText(b, 'summary')
    const date = tagText(b, 'pubDate') || tagText(b, 'updated') || tagText(b, 'published')
    const guid = tagText(b, 'guid') || tagText(b, 'id') || link
    return {
      id: guid || title,
      title,
      url: link,
      pubDate: date ? Date.parse(date.replace(/-/g, '/')) || undefined : undefined,
      extra: desc ? { hover: desc.slice(0, 300) } : undefined,
    }
  }).filter((i) => i.title && i.url)
}

module.exports = {
  UA,
  setProxy,
  getProxy: () => proxyUrl,
  decodeEntities,
  stripTags,
  decodeGBK,
  parseRelativeDate,
  fetchRaw,
  fetchText,
  fetchJson,
  fetchBuffer,
  parseRSS,
  defineRSSSource: (url) => async () => {
    const items = parseRSS(await fetchText(url))
    if (!items.length) throw new Error('Empty RSS feed')
    return items
  },
  defineRSSHubSource: (route, base = 'https://rsshub.rssforever.com') => async () => {
    const u = new URL(route, base)
    u.searchParams.set('format', 'json')
    const data = await fetchJson(u.toString())
    return (data.items || []).map((i) => ({
      id: i.id || i.url,
      title: i.title,
      url: i.url,
      pubDate: i.date_published,
      extra: i.content_html ? { hover: stripTags(i.content_html).slice(0, 300) } : undefined,
    })).filter((i) => i.title && i.url)
  },
}
