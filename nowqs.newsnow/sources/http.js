'use strict'

const http = require('node:http')
const https = require('node:https')
const tls = require('node:tls')

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

let proxyUrl = ''

function setProxy(url) {
  proxyUrl = (url || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim()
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

function viaProxy(url, opts, timeoutMs) {
  const pu = new URL(proxyUrl)
  const target = new URL(url)
  const isHttpsProxy = pu.protocol === 'https:'
  const agent = isHttpsProxy ? https : http
  return new Promise((resolve, reject) => {
    const doRequest = (socket) => {
      const reqOpts = {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: target.pathname + target.search,
        method: opts.method || 'GET',
        headers: Object.assign({ Host: target.host, 'User-Agent': UA, Accept: '*/*' }, opts.headers || {}),
        agent: false,
      }
      if (socket) reqOpts.createConnection = () => socket
      const req = http.request(reqOpts, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (opts.redirects || 0) < 3) {
          res.resume()
          return resolve(fetchRaw(new URL(res.headers.location, target).toString(), Object.assign({}, opts, { redirects: (opts.redirects || 0) + 1 }), timeoutMs))
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const buf = Buffer.concat(chunks)
          if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode} for ${target.hostname}`))
          resolve({ ok: true, status: res.statusCode, headers: res.headers, buffer: buf, text: () => buf.toString('utf8') })
        })
      })
      req.on('error', reject)
      req.setTimeout(timeoutMs, () => req.destroy(new Error('Request timeout')))
      req.end(opts.body || undefined)
    }
    if (target.protocol !== 'https:') {
      const req = agent.request({
        hostname: pu.hostname,
        port: pu.port || (isHttpsProxy ? 443 : 80),
        method: 'GET',
        path: url,
        headers: Object.assign({ Host: target.host, 'User-Agent': UA }, opts.headers || {}),
      }, (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const buf = Buffer.concat(chunks)
          if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode} for ${target.hostname}`))
          resolve({ ok: true, status: res.statusCode, headers: res.headers, buffer: buf, text: () => buf.toString('utf8') })
        })
      })
      req.on('error', reject)
      req.setTimeout(timeoutMs, () => req.destroy(new Error('Proxy timeout')))
      return req.end()
    }
    const connect = agent.request({
      hostname: pu.hostname,
      port: pu.port || (isHttpsProxy ? 443 : 80),
      method: 'CONNECT',
      path: `${target.hostname}:${target.port || 443}`,
      headers: { Host: `${target.hostname}:${target.port || 443}` },
    })
    connect.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        return reject(new Error(`Proxy CONNECT ${res.statusCode}`))
      }
      const secure = tls.connect({ socket, servername: target.hostname })
      secure.on('error', reject)
      doRequest(secure)
    })
    connect.on('error', reject)
    connect.setTimeout(timeoutMs, () => connect.destroy(new Error('Proxy connect timeout')))
    connect.end()
  })
}

async function fetchRaw(url, opts = {}, timeoutMs = 10000) {
  const headers = Object.assign({
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/json,application/xml;q=0.9,*/*;q=0.8',
  }, opts.headers || {})
  if (proxyUrl) return viaProxy(url, { headers, method: opts.method, body: opts.body }, timeoutMs)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method: opts.method || 'GET', headers, body: opts.body, signal: ac.signal, redirect: 'follow' })
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${new URL(url).hostname}`)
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
