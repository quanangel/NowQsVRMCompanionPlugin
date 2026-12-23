'use strict'
// NowQsVRMCompanion sidecar: NDJSON JSON-RPC over stdin/stdout.
// Source definitions & fetchers adapted from newsnext/newsnow (MIT, © ourongxing).
const readline = require('readline')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const catalog = require('./sources/catalog.json')
const H = require('./sources/http')
const { FETCHERS, hasFetcher } = require('./sources/fetchers')

const PLUGIN_ID = 'nowqs.newsnow'
const OUT_BASE = 100000

let config = {}
let LANG = 'zh'
let PLUGIN_DIR = ''
let DATA_DIR = ''
let CACHE_FILE = ''
let PREFS_FILE = ''
let SETTINGS_FILE = ''

const DEFAULTS = {
  defaultColumn: 'all',
  enabledSources: '',
  cacheMinutes: '30',
  minIntervalMinutes: '2',
  maxItemsPerSource: '20',
  autoSpeak: false,
  apiBaseUrl: '',
  proxyUrl: '',
  customRss: '',
}
let SETTINGS_STATE = { base: {}, overrides: {} }

let CACHE = {}
let PREFS = { enabled: {}, focus: [], column: 'all' }
let CUSTOM = []
let inflight = new Map()
let outSeq = 1
const hostPending = new Map()

const m = (zh, en) => (LANG === 'en' ? en : zh)
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')
const log = (msg) => process.stderr.write(`[${PLUGIN_ID}] ${msg}\n`)

function resolveDataDir() {
  const base = process.platform === 'win32'
    ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'))
  return path.join(base, 'NowQsVRMCompanion', 'plugin-data', PLUGIN_ID)
}

function numConfig(key, fallback, min, max) {
  const n = Number(config[key])
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

const apiBase = () => String(config.apiBaseUrl || '').trim().replace(/\/+$/, '')
const ttlMs = () => numConfig('cacheMinutes', 30, 1, 1440) * 60000
const minIntervalMs = () => numConfig('minIntervalMinutes', 2, 1, 240) * 60000
const maxItems = () => numConfig('maxItemsPerSource', 20, 1, 30)

function loadState() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'))
      if (parsed && typeof parsed === 'object') CACHE = parsed
    }
  } catch (e) { log(`load cache failed: ${e.message}`) }
  try {
    if (fs.existsSync(PREFS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        PREFS = {
          enabled: parsed.enabled && typeof parsed.enabled === 'object' ? parsed.enabled : {},
          focus: Array.isArray(parsed.focus) ? parsed.focus : [],
          column: parsed.column || config.defaultColumn || 'all',
        }
      }
    }
  } catch (e) { log(`load prefs failed: ${e.message}`) }
}

function writeJson(file, data) {
  try {
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8')
    fs.renameSync(tmp, file)
  } catch (e) { log(`save ${path.basename(file)} failed: ${e.message}`) }
}

const saveCache = () => writeJson(CACHE_FILE, CACHE)
const savePrefs = () => writeJson(PREFS_FILE, PREFS)
const saveSettingsState = () => writeJson(SETTINGS_FILE, SETTINGS_STATE)

function normalizeSettings(patch) {
  const out = {}
  for (const k of Object.keys(DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, k)) continue
    const v = patch[k]
    if (k === 'defaultColumn') {
      out[k] = catalog.columns[v] ? v : 'all'
    } else if (k === 'cacheMinutes') {
      out[k] = String(numVal(v, 30, 1, 1440))
    } else if (k === 'minIntervalMinutes') {
      out[k] = String(numVal(v, 2, 1, 240))
    } else if (k === 'maxItemsPerSource') {
      out[k] = String(numVal(v, 20, 1, 30))
    } else if (k === 'autoSpeak') {
      out[k] = v === true || v === 'true' || v === 1 || v === '1'
    } else if (k === 'apiBaseUrl' || k === 'proxyUrl') {
      const u = String(v == null ? '' : v).trim().replace(/\/+$/, '')
      if (u && !/^https?:\/\//i.test(u)) {
        throw new Error(m(`${k === 'apiBaseUrl' ? 'API 兜底地址' : '代理地址'}须以 http:// 或 https:// 开头`, `${k} must start with http:// or https://`))
      }
      out[k] = u
    } else if (k === 'enabledSources') {
      out[k] = String(v == null ? '' : v).trim()
    } else if (k === 'customRss') {
      const raw = String(v == null ? '' : v).trim()
      for (const part of raw.split(';').filter(Boolean)) {
        const idx = part.indexOf('|')
        const name = idx > 0 ? part.slice(0, idx).trim() : ''
        const url = idx > 0 ? part.slice(idx + 1).trim() : ''
        if (!name || !/^https?:\/\//i.test(url)) {
          throw new Error(m('自定义 RSS 格式须为「显示名|RSS地址」，多项用分号分隔', 'Custom RSS must be "Name|RSS URL", separated by semicolons'))
        }
      }
      out[k] = raw
    }
  }
  return out
}

function numVal(v, fallback, min, max) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function settingsView() {
  return {
    ok: true,
    settings: Object.assign({}, DEFAULTS, config, {
      autoSpeak: config.autoSpeak === 'true' || config.autoSpeak === true,
    }),
    changedInPanel: Object.keys(SETTINGS_STATE.overrides),
  }
}

function loadSettingsState(incoming) {
  let saved = null
  try {
    if (fs.existsSync(SETTINGS_FILE)) saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))
  } catch (e) { log(`load settings failed: ${e.message}`) }
  const sameBase = Boolean(saved && saved.base && JSON.stringify(saved.base) === JSON.stringify(incoming))
  SETTINGS_STATE = sameBase
    ? { base: Object.assign({}, incoming), overrides: saved.overrides && typeof saved.overrides === 'object' ? saved.overrides : {} }
    : { base: Object.assign({}, incoming), overrides: {} }
  config = Object.assign({}, DEFAULTS, SETTINGS_STATE.base, SETTINGS_STATE.overrides)
  if (!sameBase) saveSettingsState()
}

function applySettings(patch) {
  const norm = normalizeSettings(patch)
  Object.assign(config, norm)
  for (const k of Object.keys(norm)) {
    if (JSON.stringify(norm[k]) === JSON.stringify(SETTINGS_STATE.base[k])) delete SETTINGS_STATE.overrides[k]
    else SETTINGS_STATE.overrides[k] = norm[k]
  }
  saveSettingsState()
  H.setProxy(config.proxyUrl)
  parseCustomRss()
  if (Object.prototype.hasOwnProperty.call(norm, 'defaultColumn')) {
    PREFS.column = norm.defaultColumn
  }
  savePrefs()
  return settingsView()
}

function parseCustomRss() {
  CUSTOM = []
  const raw = String(config.customRss || '').trim()
  if (!raw) return
  for (const part of raw.split(';')) {
    const idx = part.indexOf('|')
    if (idx <= 0) continue
    const name = part.slice(0, idx).trim()
    const url = part.slice(idx + 1).trim()
    if (!name || !/^https?:\/\//i.test(url)) continue
    const id = `custom.${CUSTOM.length + 1}`
    CUSTOM.push({
      id, name, nameEn: name, icon: name.slice(0, 1), title: 'RSS', titleEn: 'RSS',
      tone: 'purple', color: 'indigo', column: 'world', type: 'realtime',
      interval: 600000, home: new URL(url).origin, customUrl: url,
    })
  }
}

function allSources() {
  const list = Object.assign({}, catalog.sources)
  for (const c of CUSTOM) list[c.id] = c
  return list
}

function resolveId(id) {
  if (!id) return ''
  const list = allSources()
  let cur = String(id).trim()
  for (let i = 0; i < 4 && list[cur] && list[cur].redirect; i++) cur = list[cur].redirect
  return list[cur] ? cur : ''
}

function sourceInfo(id) {
  const list = allSources()
  const s = list[id]
  if (!s) return null
  const enabledList = String(config.enabledSources || '').trim()
  const cfgEnabled = enabledList ? enabledList.split(/[,，\s]+/).filter(Boolean).map(resolveId).includes(id) : true
  const prefEnabled = PREFS.enabled[id] !== false
  const local = Boolean(s.customUrl || hasFetcher(id))
  const entry = CACHE[id]
  return Object.assign({}, s, {
    enabled: Boolean(cfgEnabled && prefEnabled),
    local: local || Boolean(apiBase()),
    localFetcher: local,
    cached: Boolean(entry && Array.isArray(entry.items) && entry.items.length),
    updated: entry ? entry.updated || 0 : 0,
    count: entry && Array.isArray(entry.items) ? entry.items.length : 0,
    status: entry ? entry.status || '' : '',
  })
}

function sourceLabel(s) {
  const name = LANG === 'en' ? (s.nameEn || s.name) : s.name
  const title = LANG === 'en' ? (s.titleEn || s.title) : (s.title || '')
  return title ? `${name} · ${title}` : name
}

function columnLabel(col) {
  const c = catalog.columns[col]
  if (!c) return col
  return LANG === 'en' ? c.en : c.zh
}

function intervalFor(id) {
  const s = allSources()[id]
  const iv = s && Number(s.interval) > 0 ? Number(s.interval) : 600000
  return Math.max(minIntervalMs(), iv)
}

function cleanItems(items) {
  if (!Array.isArray(items)) return []
  const lim = maxItems()
  return items.slice(0, lim).map((i) => {
    const out = {
      id: String(i.id != null ? i.id : (i.url || i.title || '')),
      title: String(i.title || '').trim(),
      url: String(i.url || '').trim(),
    }
    if (i.mobileUrl) out.mobileUrl = String(i.mobileUrl)
    if (i.pubDate) out.pubDate = i.pubDate
    if (i.extra && typeof i.extra === 'object') {
      const e = {}
      if (i.extra.info) e.info = String(i.extra.info)
      if (i.extra.hover) e.hover = String(i.extra.hover)
      if (i.extra.date) e.date = i.extra.date
      const badge = i.extra.badge || (typeof i.extra.icon === 'string' ? i.extra.icon : '')
      if (badge && /^(热|新|爆|荐|沸|热搜|Hot|New|Boiling)$/i.test(String(badge).trim())) {
        e.badge = String(badge).trim()
      }
      if (Object.keys(e).length) out.extra = e
    }
    return out
  }).filter((i) => i.title && i.url).slice(0, lim)
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(m(`${label}抓取超时`, `${label} fetch timeout`))), ms)
    promise.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

async function fetchViaApi(id) {
  const base = apiBase()
  if (!base) throw new Error('No apiBaseUrl')
  const url = `${base}/api/s?id=${encodeURIComponent(id)}&latest=true`
  const res = await H.fetchJson(url, {}, 9000)
  if (!res || !Array.isArray(res.items)) throw new Error('Invalid apiBaseUrl response')
  return { status: res.status || 'success', items: cleanItems(res.items) }
}

async function doFetchOne(id) {
  const info = sourceInfo(id)
  if (!info) throw new Error(m(`未知数据源：${id}`, `Unknown source: ${id}`))
  const s = allSources()[id]
  const now = Date.now()

  if (s.customUrl) return cleanItems(H.parseRSS(await H.fetchText(s.customUrl, {}, 9000)))
  if (hasFetcher(id)) return cleanItems(await FETCHERS[id]())
  return (await fetchViaApi(id)).items
}

async function fetchOne(id, force = false, timeoutMs = 24000) {
  const realId = resolveId(id)
  if (!realId) throw new Error(m(`未知数据源：${id}`, `Unknown source: ${id}`))
  const info = sourceInfo(realId)
  if (!info || !info.enabled) throw new Error(m(`数据源未启用：${realId}`, `Source disabled: ${realId}`))
  const now = Date.now()
  const cached = CACHE[realId]

  if (!force && cached && Array.isArray(cached.items) && cached.items.length) {
    const age = now - (cached.updated || 0)
    if (age >= 0 && age < intervalFor(realId)) {
      return { id: realId, status: 'success', updated: cached.updated, updatedTime: now, items: cached.items }
    }
    if (age >= 0 && age < ttlMs()) {
      return { id: realId, status: 'cache', updated: cached.updated, updatedTime: cached.updated, items: cached.items }
    }
  }

  if (inflight.has(realId)) return inflight.get(realId)
  const task = (async () => {
    const started = Date.now()
    let items = null
    let fromApi = false
    let err = null
    try {
      const fetchBudget = Math.max(2000, timeoutMs - 9000)
      items = await withTimeout(doFetchOne(realId), fetchBudget, sourceLabel(info))
    } catch (e) {
      err = e
      log(`fetch ${realId} failed: ${e.message}`)
    }
    if ((!items || !items.length) && apiBase()) {
      const apiBudget = Math.max(1000, Math.min(9000, timeoutMs - (Date.now() - started)))
      try {
        const apiRes = await withTimeout(fetchViaApi(realId), apiBudget, 'apiBaseUrl')
        if (apiRes.items.length) {
          items = apiRes.items
          fromApi = true
          err = null
        }
      } catch (e2) {
        log(`api fallback ${realId} failed: ${e2.message}`)
      }
    }
    if (items && items.length) {
      const ts = Date.now()
      CACHE[realId] = { items, updated: ts, status: 'success', fromApi }
      saveCache()
      return { id: realId, status: 'success', updated: ts, updatedTime: ts, items, fromApi }
    }
    if (cached && Array.isArray(cached.items) && cached.items.length) {
      return { id: realId, status: 'cache', updated: cached.updated, updatedTime: cached.updated, items: cached.items, error: err ? err.message : '' }
    }
    throw new Error(m(`无法获取「${sourceLabel(info)}」：${err ? err.message : '无数据'}`, `Cannot fetch ${sourceLabel(info)}: ${err ? err.message : 'no data'}`))
  })().finally(() => inflight.delete(realId))

  inflight.set(realId, task)
  return task
}

function idsForColumn(column) {
  const list = allSources()
  const col = column || config.defaultColumn || 'all'
  const usable = (id) => {
    const s = sourceInfo(id)
    if (!s || !s.enabled) return false
    if (col === 'focus') return PREFS.focus.includes(id)
    if (col === 'hottest') return s.type === 'hottest'
    if (col === 'realtime') return s.type === 'realtime'
    return s.column === col
  }
  return Object.keys(list).filter((k) => !list[k].redirect && usable(k))
}

async function mapLimit(ids, limit, fn) {
  const out = new Array(ids.length)
  let i = 0
  const workers = Array.from({ length: Math.min(limit, ids.length) }, async () => {
    while (i < ids.length) {
      const idx = i++
      try { out[idx] = await fn(ids[idx], idx) }
      catch (e) { out[idx] = { id: ids[idx], error: e.message } }
    }
  })
  await Promise.all(workers)
  return out
}

async function getColumn(column, force = false, maxSources = 24) {
  const col = column || config.defaultColumn || 'all'
  const ids = idsForColumn(col).slice(0, maxSources)
  const deadline = Date.now() + 22000
  const results = await mapLimit(ids, 8, async (id) => {
    const budget = Math.max(1500, Math.min(24000, deadline - Date.now()))
    const r = await fetchOne(id, force, budget)
    return { id, status: r.status, updated: r.updated, items: r.items, error: '' }
  })
  const cards = []
  const errors = {}
  for (const r of results) {
    const info = sourceInfo(r.id)
    if (!info) continue
    if (r.error) {
      errors[r.id] = r.error
      if (CACHE[r.id] && CACHE[r.id].items) {
        cards.push({ source: info, status: 'cache', updated: CACHE[r.id].updated, items: CACHE[r.id].items, error: r.error })
      }
    } else {
      cards.push({ source: info, status: r.status, updated: r.updated, items: r.items, error: '' })
    }
  }
  cards.sort((a, b) => (b.updated || 0) - (a.updated || 0))
  return { ok: true, column: col, updatedAt: Date.now(), cards, errors }
}

function searchCache(q, limit = 20) {
  const kw = String(q || '').trim().toLowerCase()
  if (!kw) return []
  const out = []
  for (const id of Object.keys(CACHE)) {
    const entry = CACHE[id]
    const info = sourceInfo(id)
    if (!entry || !Array.isArray(entry.items) || !info) continue
    for (const item of entry.items) {
      if (String(item.title || '').toLowerCase().includes(kw) || String((item.extra && item.extra.hover) || '').toLowerCase().includes(kw)) {
        out.push({ sourceId: id, sourceName: info.name, sourceNameEn: info.nameEn, tone: info.tone, item })
      }
    }
  }
  return out.slice(0, limit)
}

function safeArgs(args) {
  if (typeof args === 'string') {
    try { return JSON.parse(args) } catch { return { text: args } }
  }
  return args && typeof args === 'object' ? args : {}
}

function relativeTime(ts) {
  if (!ts) return m('尚未更新', 'Not updated')
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000))
  if (mins < 1) return m('刚刚更新', 'Just now')
  if (mins < 60) return m(`${mins} 分钟前更新`, `${mins} min ago`)
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return m(`${hrs} 小时前更新`, `${hrs} h ago`)
  return m(`${Math.floor(hrs / 24)} 天前更新`, `${Math.floor(hrs / 24)} d ago`)
}

function notify(text, chat = false) {
  send({ id: OUT_BASE + outSeq++, method: 'notify', params: { text, speak: false, chat } })
}

function hostCall(method, params, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const id = OUT_BASE + outSeq++
    const timer = setTimeout(() => { hostPending.delete(id); reject(new Error(`${method} timeout`)) }, timeoutMs)
    hostPending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v) },
      reject: (e) => { clearTimeout(timer); reject(e) },
    })
    send({ id, method, params: params || {} })
  })
}

function formatItems(items, sourceName, limit) {
  return items.slice(0, limit).map((it, i) => {
    const badge = it.extra && it.extra.badge ? ` [${it.extra.badge}]` : ''
    const info = it.extra && it.extra.info ? ` — ${it.extra.info}` : ''
    return `${i + 1}. ${it.title}${badge}${info}`
  }).join('\n')
}

async function handleCommand(name, args) {
  const speak = config.autoSpeak === 'true' || config.autoSpeak === true
  const a = safeArgs(args)
  const text = String(a.text || '').trim()

  if (name === 'nn_ui_state') {
    return { ok: true, language: LANG, column: PREFS.column || config.defaultColumn || 'all', cacheMinutes: numConfig('cacheMinutes', 30, 1, 1440), minIntervalMinutes: numConfig('minIntervalMinutes', 2, 1, 240), apiFallback: Boolean(apiBase()), localFetchers: Object.keys(FETCHERS).filter((k) => !catalog.sources[k] || !catalog.sources[k].redirect).length, focus: PREFS.focus }
  }

  if (name === 'nn_ui_sources') {
    const list = allSources()
    const sources = Object.keys(list).filter((k) => !list[k].redirect).map(sourceInfo)
    return { ok: true, columns: catalog.columns, column: PREFS.column || config.defaultColumn || 'all', sources, focus: PREFS.focus }
  }

  if (name === 'nn_ui_prefs') {
    if (Array.isArray(a.focus)) PREFS.focus = a.focus.map(resolveId).filter(Boolean)
    if (a.enabled && typeof a.enabled === 'object') {
      for (const k of Object.keys(a.enabled)) {
        const rid = resolveId(k)
        if (rid) PREFS.enabled[rid] = Boolean(a.enabled[k])
      }
    }
    if (a.column && catalog.columns[a.column]) PREFS.column = a.column
    savePrefs()
    return { ok: true, focus: PREFS.focus, column: PREFS.column }
  }

  if (name === 'nn_ui_settings') {
    return settingsView()
  }

  if (name === 'nn_ui_set_settings') {
    const patch = a.settings && typeof a.settings === 'object' ? a.settings : a
    return applySettings(patch)
  }

  if (name === 'nn_ui_open_source') {
    const sid = resolveId(a.sourceId || text)
    const info = sourceInfo(sid)
    if (!info) return { ok: false, message: m(`未知数据源：${a.sourceId || text}`, `Unknown source: ${a.sourceId || text}`) }
    const title = sourceLabel(info)
    const rect = await hostCall('open', { page: 'source', kind: 'news', id: sid, title, width: 520, height: 640 })
    return { ok: true, sourceId: sid, title, rect }
  }

  if (name === 'nn_ui_source_items') {
    const sid = resolveId(a.sourceId || text)
    if (!sid) return { ok: false, message: m('缺少数据源 ID', 'Missing sourceId') }
    try {
      const r = await fetchOne(sid, Boolean(a.force))
      return { ok: true, source: sourceInfo(sid), status: r.status, updated: r.updated, items: r.items, message: '' }
    } catch (e) {
      const cached = CACHE[sid]
      return { ok: false, source: sourceInfo(sid), status: 'cache', updated: cached ? cached.updated : 0, items: cached && cached.items ? cached.items : [], message: e.message }
    }
  }

  if (name === 'nn_ui_news') {
    return getColumn(a.column || PREFS.column || config.defaultColumn || 'all', Boolean(a.force))
  }

  if (name === 'nn_ui_search') {
    return { ok: true, keyword: a.q || a.query || text, results: searchCache(a.q || a.query || text, 30) }
  }

  if (name === 'nn_ui_refresh') {
    if (a.sourceId) {
      try {
        const r = await fetchOne(a.sourceId, true)
        return { ok: true, source: sourceInfo(r.id), status: r.status, updated: r.updated, items: r.items }
      } catch (e) {
        return { ok: false, message: e.message }
      }
    }
    return getColumn(a.column || PREFS.column || config.defaultColumn || 'all', true)
  }

  if (name === 'nn_ui_open_link') {
    const url = String(a.url || '').trim()
    if (!/^https?:\/\//i.test(url)) return { ok: false, message: m('无效的链接', 'Invalid URL') }
    const title = String(a.title || url).slice(0, 120)
    notify(`${title}\n${url}`, true)
    return { ok: true, url, title }
  }

  if (name === 'news_sources') {
    const list = allSources()
    const enabled = Object.keys(list).filter((k) => !list[k].redirect && sourceInfo(k).enabled)
    const localCount = enabled.filter((k) => hasFetcher(k) || list[k].customUrl).length
    const cols = Object.keys(catalog.columns).map((c) => `${c}(${columnLabel(c)})`).join(' / ')
    return {
      text: [
        m(`已启用 ${enabled.length} 个数据源（本地抓取 ${localCount} 个${apiBase() ? '，已开启 API 兜底' : ''}）`, `${enabled.length} sources enabled (${localCount} local fetchers${apiBase() ? ', API fallback on' : ''})`),
        m(`栏目：${cols}`, `Columns: ${cols}`),
        m(`示例：/news tech、/news zhihu、/news_refresh weibo`, `Examples: /news tech, /news zhihu, /news_refresh weibo`),
      ].join('\n'),
      speak,
    }
  }

  if (name === 'news_search') {
    const results = searchCache(text, 10)
    if (!results.length) return { text: m(`缓存中未找到「${text}」，请先执行 /news 或 /news_refresh 加载数据。`, `No cached items matching "${text}". Run /news or /news_refresh first.`), speak }
    const lines = results.map((r, i) => `${i + 1}. [${LANG === 'en' ? (r.sourceNameEn || r.sourceName) : r.sourceName}] ${r.item.title}\n   ${r.item.url}`)
    return { text: m(`搜索「${text}」找到 ${results.length} 条：\n`, `Found ${results.length} results for "${text}":\n`) + lines.join('\n'), speak }
  }

  if (name === 'news_refresh') {
    const sid = resolveId(text)
    if (sid) {
      try {
        const r = await fetchOne(sid, true)
        return { text: m(`已刷新「${sourceLabel(sourceInfo(sid))}」，共 ${r.items.length} 条：\n`, `Refreshed ${sourceLabel(sourceInfo(sid))} (${r.items.length} items):\n`) + formatItems(r.items, '', 8), speak }
      } catch (e) {
        return { text: e.message, speak }
      }
    }
    const col = catalog.columns[text] ? text : (config.defaultColumn || 'all')
    const r = await getColumn(col, true, 12)
    return { text: m(`已强制刷新「${columnLabel(col)}」：成功 ${r.cards.length} 个源。`, `Force-refreshed ${columnLabel(col)}: ${r.cards.length} sources OK.`) + (Object.keys(r.errors).length ? m(`\n失败 ${Object.keys(r.errors).length} 个源，已使用旧缓存或跳过。`, `\n${Object.keys(r.errors).length} sources failed; using cache or skipped.`) : ''), speak }
  }

  if (name === 'news' || name === 'news_hot') {
    const sid = resolveId(text)
    if (sid) {
      const r = await fetchOne(sid, false)
      return { text: m(`【${sourceLabel(sourceInfo(sid))}】${relativeTime(r.updated)}\n`, `[${sourceLabel(sourceInfo(sid))}] ${relativeTime(r.updated)}\n`) + formatItems(r.items, '', 10), speak }
    }
    const col = name === 'news_hot' ? 'hottest' : (catalog.columns[text] ? text : (config.defaultColumn || 'all'))
    const r = await getColumn(col, false, 12)
    const lines = []
    for (const card of r.cards) {
      if (!card.items.length) continue
      lines.push(`【${sourceLabel(card.source)}】${relativeTime(card.updated)}`)
      lines.push(formatItems(card.items, '', 3))
      if (lines.join('\n').length > 2600) break
    }
    if (!lines.length) return { text: m('暂无可用热榜数据，请检查网络或数据源设置。', 'No trending data available; check network or source settings.'), speak }
    return { text: m(`=== ${columnLabel(col)} ===\n`, `=== ${columnLabel(col)} ===\n`) + lines.join('\n\n'), speak }
  }

  throw new Error(m(`未知命令：${name}`, `Unknown command: ${name}`))
}

const rl = readline.createInterface({ input: process.stdin, terminal: false })
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (!msg || typeof msg !== 'object') return

  if (hostPending.has(msg.id) && !msg.method) {
    const p = hostPending.get(msg.id)
    hostPending.delete(msg.id)
    if (msg.error) p.reject(new Error(String(msg.error)))
    else p.resolve(msg.result)
    return
  }
  if (typeof msg.id !== 'number' || !msg.method) return

  if (msg.method === 'initialize') {
    const p = msg.params || {}
    config = p.config || {}
    LANG = p.language === 'en' ? 'en' : 'zh'
    PLUGIN_DIR = p.dir || __dirname
    DATA_DIR = resolveDataDir()
    CACHE_FILE = path.join(DATA_DIR, 'cache.json')
    PREFS_FILE = path.join(DATA_DIR, 'prefs.json')
    SETTINGS_FILE = path.join(DATA_DIR, 'settings.json')
    fs.mkdirSync(DATA_DIR, { recursive: true })
    loadSettingsState(p.config || {})
    H.setProxy(config.proxyUrl)
    parseCustomRss()
    loadState()
    log(`initialized lang=${LANG} dir=${PLUGIN_DIR} data=${DATA_DIR} apiFallback=${Boolean(apiBase())}`)
    send({ id: msg.id, result: { ok: true } })
    return
  }

  if (msg.method === 'command.invoke') {
    const p = msg.params || {}
    handleCommand(p.name, p.args).then(
      (result) => {
        // UI 桥命令统一以 JSON 字符串放进 result.text（规范 §5 command.invoke 返回格式）
        const isUiBridge = /^nn_ui_/.test(String(p.name || ''))
        send({ id: msg.id, result: isUiBridge
          ? { text: typeof result === 'string' ? result : JSON.stringify(result), speak: false }
          : result })
      },
      (err) => send({ id: msg.id, error: (err && err.message) || String(err) })
    )
    return
  }

  if (msg.method === 'event') {
    const p = msg.params || {}
    if (p.name === 'ui.language-changed') {
      LANG = (p.payload && p.payload.language) === 'en' ? 'en' : 'zh'
      log(`language changed: ${LANG}`)
    }
    send({ id: msg.id, result: { ok: true } })
    return
  }

  send({ id: msg.id, error: m(`未知方法：${msg.method}`, `Unknown method: ${msg.method}`) })
})

function shutdown() {
  saveCache()
  savePrefs()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('disconnect', shutdown)
rl.on('close', shutdown)
