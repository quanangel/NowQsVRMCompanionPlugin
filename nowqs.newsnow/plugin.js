'use strict'
// NowQsVRMCompanion sidecar: NDJSON JSON-RPC over stdin/stdout.
// Source definitions & fetchers adapted from newsnext/newsnow (MIT, © ourongxing).
const readline = require('readline')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const catalog = require('./sources/catalog.json')
const H = require('./sources/http')
const { FETCHERS, hasFetcher } = require('./sources/fetchers')

const PLUGIN_ID = 'nowqs.newsnow'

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
  autoRefreshMinutes: '0',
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
let dragProc = null
const REBUILT_AT = new Map()
// v1.0.19 起的弹窗窗口 kind：旧 kind=news 的宿主窗口实例不再复用（避免带标题栏旧实例残留）
const SOURCE_KIND = 'news2'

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
    } else if (k === 'autoRefreshMinutes') {
      out[k] = String(numVal(v, 0, 0, 1440))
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
  if (!apiBase()) {
    throw new Error(m('该数据源没有直连抓取，请在设置中填写「NewsNow API 兜底地址」', 'No direct fetcher for this source; set a NewsNow API fallback URL in Settings'))
  }
  return (await fetchViaApi(id)).items
}

// opts.refreshStale：弹窗轮询专用。缓存超过该源自适应间隔（intervalFor）就视为过期并真正抓取，
// 让 autoRefreshMinutes=0 时弹窗也能按各源 2/5/10/30/60 分钟的节奏刷新；
// 面板/命令行不带该参数，仍只按 cacheMinutes TTL 判断。
async function fetchOne(id, force = false, timeoutMs = 14000, opts = null) {
  const realId = resolveId(id)
  if (!realId) throw new Error(m(`未知数据源：${id}`, `Unknown source: ${id}`))
  const info = sourceInfo(realId)
  if (!info || !info.enabled) throw new Error(m(`数据源未启用：${realId}`, `Source disabled: ${realId}`))
  const now = Date.now()
  const cached = CACHE[realId]
  const stale = Boolean(opts && opts.refreshStale)

  if (!force && cached && Array.isArray(cached.items) && cached.items.length) {
    const age = now - (cached.updated || 0)
    if (age >= 0 && age < intervalFor(realId)) {
      return { id: realId, status: 'success', updated: cached.updated, updatedTime: now, items: cached.items }
    }
    if (!stale && age >= 0 && age < ttlMs()) {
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
      // 有 apiBaseUrl 时给直连抓取更短预算，尽快切到兜底；无兜底则把大部分时间留给本地抓取器
      const fetchBudget = apiBase()
        ? Math.max(2000, Math.min(6000, timeoutMs - 6000))
        : Math.max(3000, timeoutMs - 2000)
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
    if (col === 'all') return true
    if (col === 'focus') return PREFS.focus.includes(id)
    if (col === 'hottest') return s.type === 'hottest'
    if (col === 'realtime') return s.type === 'realtime'
    return s.column === col
  }
  // 有本地抓取器或自定义 RSS 的源优先排前面：首屏 18 个源尽可能全部可实时刷新
  return Object.keys(list).filter((k) => !list[k].redirect && usable(k)).sort((a, b) => {
    const pa = (hasFetcher(a) || (sourceInfo(a) && sourceInfo(a).customUrl)) ? 0 : 1
    const pb = (hasFetcher(b) || (sourceInfo(b) && sourceInfo(b).customUrl)) ? 0 : 1
    return pa - pb
  })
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

async function getColumn(column, force = false, maxSources = 18) {
  const col = column || config.defaultColumn || 'all'
  const ids = idsForColumn(col).slice(0, maxSources)
  // 总预算 15s，确保 8 并发多批抓取仍在宿主 command.invoke 30s 超时内返回
  const deadline = Date.now() + 15000
  const results = await mapLimit(ids, 8, async (id) => {
    const budget = Math.max(1500, Math.min(15000, deadline - Date.now()))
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
      } else {
        cards.push({ source: info, status: 'error', updated: 0, items: [], error: r.error })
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
  if (!args || typeof args !== 'object') return {}
  // 宿主 PluginService.InvokeCommand 把面板桥的 JSON 字符串包成 { text, raw } 下发，
  // 这里解出原始参数对象，否则 a.sourceId / a.url / a.settings 等字段会全部丢失。
  const maybeJson = typeof args.raw === 'string' ? args.raw
    : (typeof args.text === 'string' && args.text.trim().charAt(0) === '{' ? args.text : '')
  if (maybeJson) {
    try {
      const parsed = JSON.parse(maybeJson)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return Object.assign({ text: String(args.text || '') }, parsed)
      }
    } catch { /* 纯文本参数，保持原样 */ }
  }
  return args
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
  send({ id: outSeq++, method: 'notify', params: { text, speak: false, chat } })
}

// 通过系统默认浏览器打开原文链接
function openUrl(url) {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32'
    const isMac = process.platform === 'darwin'
    // Windows 用 ShellExecute 语义（rundll32 url.dll,FileProtocolHandler）打开 URL：
    // explorer.exe 对带 ? / & 查询参数的链接会误判为本地路径，弹出文件管理器而不是浏览器。
    // 不设 windowsHide，避免吞掉浏览器窗口。
    const cmd = isWin ? 'rundll32.exe' : isMac ? 'open' : 'xdg-open'
    const args = isWin ? ['url.dll,FileProtocolHandler', url] : [url]
    const opts = { detached: true, stdio: 'ignore' }
    if (!isWin && !isMac) opts.env = Object.assign({}, process.env)
    let child
    try {
      child = spawn(cmd, args, opts)
    } catch (e) {
      return reject(e)
    }
    child.once('error', reject)
    child.once('spawn', () => {
      try { child.unref() } catch { /* 忽略 unref 失败 */ }
      resolve(true)
    })
  })
}

function hostCall(method, params, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const id = outSeq++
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

// 无标题栏（chrome:false）子窗口拖动：非 Windows 由 UI 发宿主桥消息 {type:'drag'}，宿主调用
// Wails 原生拖动（Linux GTK / macOS）；Windows 下由 sidecar 维持一个常驻隐藏的
// PowerShell/user32 辅助进程（弹窗打开时预热，Add-Type 只编译一次）；
// 拖动时只写命令文件，避免每次按下都重新启动 PowerShell 编译导致 1s+ 延迟、松手还没开始动。
const DRAG_PS = `$stateFile = '__STATE__'
$cmdFile = '__CMD__'
$shapeState = '__SHAPE_STATE__'
$shapeCmd = '__SHAPE_CMD__'
$parentPid = __PID__
$tick = 0
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NNRawDrag {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int max);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateRoundRectRgn(int l, int t, int r, int b, int w, int h);
  // PowerShell 默认 DPI 不感知：在 150% 缩放下 GetWindowRect / SetWindowPos / 光标坐标都会被系统
  // 按 1/1.5 虚拟化，导致 SetWindowRgn 只按 520x640 裁切 780x960 的弹窗（窗口只显示左上 2/3）。
  // 线程切到 per-monitor-v2 后所有坐标与窗口真实物理像素一致。
  public static int EnablePerMonitorDpi() {
    int[] ctxs = new int[] { -4, -3, -2 };
    foreach (int c in ctxs) {
      try { if (SetThreadDpiAwarenessContext(new IntPtr(c)) != IntPtr.Zero) return c; } catch {}
    }
    return 0;
  }
  public static int DpiOf(IntPtr h) {
    try { int d = (int)GetDpiForWindow(h); return d > 0 ? d : 96; } catch { return 96; }
  }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  public static IntPtr FindByTitle(string title, string shortName) {
    IntPtr exact = IntPtr.Zero, prefix = IntPtr.Zero, partial = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      var sb = new System.Text.StringBuilder(256);
      GetWindowText(h, sb, 256);
      var t = sb.ToString();
      if (t == title) { if (exact == IntPtr.Zero) exact = h; }
      else if (shortName.Length > 0 && t.StartsWith(shortName)) { if (prefix == IntPtr.Zero) prefix = h; }
      else if (shortName.Length > 0 && t.Contains(shortName)) { if (partial == IntPtr.Zero) partial = h; }
      return true;
    }, IntPtr.Zero);
    if (exact != IntPtr.Zero) return exact;
    if (prefix != IntPtr.Zero) return prefix;
    return partial;
  }
  public static bool LeftButtonDown() { return (GetAsyncKeyState(0x01) & 0x8000) != 0; }
  // CreateRoundRectRgn 的 w/h 是圆角椭圆的直径，而 CSS border-radius 是半径：
  // 直接传半径会把窗口裁得比卡片圆角更“方”，卡片圆角外侧就露出一圈页面底色（浅色主题下是白角）
  public static bool RoundWindow(IntPtr h, int w, int height, int radius) {
    int d = Math.Max(2, radius * 2);
    IntPtr rgn = CreateRoundRectRgn(0, 0, w + 1, height + 1, d, d);
    if (rgn == IntPtr.Zero) return false;
    return SetWindowRgn(h, rgn, true) != 0;
  }
  // 弹窗固定 520x640（CSS 像素），按窗口 DPI 换算后判断“前台窗口是不是我们的弹窗”
  public static bool IsPopupSized(IntPtr h) {
    RECT r;
    if (!GetWindowRect(h, out r)) return false;
    double s = DpiOf(h) / 96.0;
    int ew = (int)Math.Round(520 * s), eh = (int)Math.Round(640 * s);
    return Math.Abs((r.Right - r.Left) - ew) <= 4 && Math.Abs((r.Bottom - r.Top) - eh) <= 4;
  }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
'@
[void][NNRawDrag]::EnablePerMonitorDpi()
$shapeWatch = New-Object System.Collections.ArrayList
# 最近一次被裁剪圆角的弹窗窗口：标题被宿主改写时用它兜底定位
$lastShaped = [IntPtr]::Zero
function Test-ShapedWnd($h) {
  if ($h -eq [IntPtr]::Zero) { return $false }
  if (-not [NNRawDrag]::IsWindow($h)) { return $false }
  if (-not [NNRawDrag]::IsWindowVisible($h)) { return $false }
  return -not [NNRawDrag]::IsIconic($h)
}
function Find-Target([string]$expect) {
  $h = [NNRawDrag]::GetForegroundWindow()
  $r = New-Object NNRawDrag+RECT
  [void][NNRawDrag]::GetWindowRect($h, [ref]$r)
  if ($expect) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][NNRawDrag]::GetWindowText($h, $sb, 256)
    $t = $sb.ToString()
    $short = $expect.Split([char]0x00B7)[0].Trim()
    if ($t -ne $expect -and -not $t.Contains($short)) {
      $found = [NNRawDrag]::FindByTitle($expect, $short)
      if ($found -ne [IntPtr]::Zero) {
        $h = $found
        [void][NNRawDrag]::GetWindowRect($h, [ref]$r)
      } elseif ([NNRawDrag]::IsPopupSized($h)) {
        # 前台窗口就是本次按下所在的弹窗（宿主 init 会把子窗口标题重设为插件面板标题，
        # 标题对不上时按 520x640 的弹窗尺寸认定，避免“未找到对应弹窗”把拖动挡掉）
      } elseif (Test-ShapedWnd $script:lastShaped) {
        # 再回落到最近一次裁剪过圆角的弹窗
        $h = $script:lastShaped
        [void][NNRawDrag]::GetWindowRect($h, [ref]$r)
      } else {
        return $null
      }
    }
  }
  return @{ h = $h; r = $r }
}
function Write-State([string]$file, [string]$text) {
  try { [System.IO.File]::WriteAllText($file, $text, [System.Text.Encoding]::ASCII) } catch {}
}
# 取走一条命令（读到即删除）；空串表示当前没有新命令
function Take-Cmd([string]$file) {
  if (-not (Test-Path -LiteralPath $file)) { return '' }
  $raw = ''
  try { $raw = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8) } catch { return '' }
  try { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue } catch {}
  return $raw
}
Write-State $stateFile 'READY'
while ($true) {
  # 圆角裁剪与拖动分别使用独立的命令/状态文件：按下未聚焦弹窗时聚焦会同时触发裁剪、
  # 拖动指令紧随其后，共用单个文件会互相覆盖，拖动指令丢失就表现为“拖不动窗口”。
  $raw = Take-Cmd $shapeCmd
  if ($raw) {
    $parts = $raw.Split([char]10)
    $expect = if ($parts.Length -gt 1) { $parts[1].Trim() } else { '' }
    # 半径按 CSS 像素传入，物理像素 = 圆角 * 窗口 DPI / 96（150% 缩放下为 1.5 倍）
    $radius = 16
    if ($parts.Length -gt 2) { try { $radius = [int]$parts[2].Trim() } catch {} }
    $tgt = Find-Target $expect
    if ($null -eq $tgt) {
      Write-State $shapeState 'MISMATCH'
    } else {
      $w = [int]($tgt.r.Right - $tgt.r.Left)
      $hh = [int]($tgt.r.Bottom - $tgt.r.Top)
      $dpi = [NNRawDrag]::DpiOf($tgt.h)
      $rpx = [int][Math]::Round($radius * $dpi / 96.0)
      if ($w -gt 0 -and $hh -gt 0 -and [NNRawDrag]::RoundWindow($tgt.h, $w, $hh, $rpx)) {
        $lastShaped = $tgt.h
        # 记住该窗口，之后尺寸/DPI 变化时自动按新尺寸重新裁剪（圆角区域自适应窗口）
        $found = $false
        for ($i = 0; $i -lt $shapeWatch.Count; $i++) {
          if ($shapeWatch[$i].h -eq $tgt.h) {
            $shapeWatch[$i].radius = $radius
            $shapeWatch[$i].w = $w
            $shapeWatch[$i].hgt = $hh
            $shapeWatch[$i].dpi = $dpi
            $found = $true
            break
          }
        }
        if (-not $found) {
          [void]$shapeWatch.Add(@{ h = $tgt.h; radius = $radius; w = $w; hgt = $hh; dpi = $dpi })
        }
        Write-State $shapeState 'SHAPED'
      } else {
        Write-State $shapeState 'SHAPEFAIL'
      }
    }
  }
  $raw = Take-Cmd $cmdFile
  if ($raw) {
    $parts = $raw.Split([char]10)
    $op = $parts[0].Trim()
    $expect = if ($parts.Length -gt 1) { $parts[1].Trim() } else { '' }
    if ($op -eq 'START') {
      $tgt = Find-Target $expect
      if ($null -eq $tgt) {
        Write-State $stateFile 'MISMATCH'
      } else {
        $h = $tgt.h
        $r0 = $tgt.r
        $p0 = New-Object NNRawDrag+POINT
        [void][NNRawDrag]::GetCursorPos([ref]$p0)
        Write-State $stateFile 'OK'
        $lastX = $p0.X; $lastY = $p0.Y
        $upTicks = 0
        while ($true) {
          [System.Threading.Thread]::Sleep(12)
          if (Test-Path -LiteralPath $cmdFile) {
            $c = ''
            try { $c = [System.IO.File]::ReadAllText($cmdFile, [System.Text.Encoding]::UTF8).Trim() } catch {}
            if ($c -ne '') {
              try { Remove-Item -LiteralPath $cmdFile -Force -ErrorAction SilentlyContinue } catch {}
              if ($c -eq 'STOP') { break }
            }
          }
          if ([NNRawDrag]::LeftButtonDown()) { $upTicks = 0 } else { $upTicks++ }
          if ($upTicks -ge 3) { break }
          $p = New-Object NNRawDrag+POINT
          [void][NNRawDrag]::GetCursorPos([ref]$p)
          if ($p.X -ne $lastX -or $p.Y -ne $lastY) {
            $x = $r0.Left + $p.X - $p0.X
            $y = $r0.Top + $p.Y - $p0.Y
            [void][NNRawDrag]::SetWindowPos([IntPtr]$h, [IntPtr]::Zero, [int]$x, [int]$y, 0, 0, [uint32]0x4015)
            $lastX = $p.X; $lastY = $p.Y
          }
        }
        Write-State $stateFile 'IDLE'
      }
    }
  }
  # 圆角区域自适应：约每 100ms 复查已裁剪窗口，尺寸或 DPI 变化就按新尺寸重新 SetWindowRgn
  if ((($tick % 12) -eq 0) -and ($shapeWatch.Count -gt 0)) {
    for ($i = $shapeWatch.Count - 1; $i -ge 0; $i--) {
      $e = $shapeWatch[$i]
      if (-not [NNRawDrag]::IsWindow($e.h)) { $shapeWatch.RemoveAt($i); continue }
      if (-not [NNRawDrag]::IsWindowVisible($e.h) -or [NNRawDrag]::IsIconic($e.h)) { continue }
      $wr = New-Object NNRawDrag+RECT
      [void][NNRawDrag]::GetWindowRect($e.h, [ref]$wr)
      $nw = [int]($wr.Right - $wr.Left)
      $nh = [int]($wr.Bottom - $wr.Top)
      $nd = [NNRawDrag]::DpiOf($e.h)
      if ($nw -gt 0 -and $nh -gt 0 -and ($nw -ne $e.w -or $nh -ne $e.hgt -or $nd -ne $e.dpi)) {
        $nr = [int][Math]::Round($e.radius * $nd / 96.0)
        if ([NNRawDrag]::RoundWindow($e.h, $nw, $nh, $nr)) {
          $e.w = $nw; $e.hgt = $nh; $e.dpi = $nd
        }
      }
    }
  }
  [System.Threading.Thread]::Sleep(8)
  $tick++
  if (($tick % 100) -eq 0) {
    try {
      $pr = [System.Diagnostics.Process]::GetProcessById($parentPid)
      if ($pr.HasExited) { break }
    } catch { break }
  }
}
`

let dragReady = null

function dragPaths() {
  const dir = DATA_DIR || os.tmpdir()
  return {
    dir,
    script: path.join(dir, 'drag-helper.ps1'),
    state: path.join(dir, 'drag-helper.state'),
    cmd: path.join(dir, 'drag-helper.cmd'),
    tmp: path.join(dir, 'drag-helper.cmd.tmp'),
    shapeState: path.join(dir, 'drag-helper.shape.state'),
    shapeCmd: path.join(dir, 'drag-helper.shape.cmd'),
    shapeTmp: path.join(dir, 'drag-helper.shape.cmd.tmp'),
  }
}

function stopDragHelper() {
  dragReady = null
  const p = dragProc
  dragProc = null
  if (!p) return
  try { p.kill() } catch {}
}

// 常驻辅助进程：首次调用时启动并等待 READY（Add-Type 编译仅一次），之后复用
function ensureDragHelper() {
  if (dragProc && dragProc.exitCode === null && !dragProc.killed) {
    return dragReady || Promise.resolve(true)
  }
  const files = dragPaths()
  try {
    for (const f of [files.state, files.cmd, files.shapeState, files.shapeCmd]) fs.rmSync(f, { force: true })
    const q = (s) => s.replace(/'/g, "''")
    const script = DRAG_PS
      .replace('__STATE__', q(files.state)).replace('__CMD__', q(files.cmd))
      .replace('__SHAPE_STATE__', q(files.shapeState)).replace('__SHAPE_CMD__', q(files.shapeCmd))
      .replace('__PID__', String(process.pid))
    // UTF-8 BOM 保证 Windows PowerShell 5.1 正确解析脚本
    fs.writeFileSync(files.script, '\ufeff' + script, 'utf8')
  } catch (e) {
    log(`drag helper write failed: ${e.message}`)
    return Promise.resolve(false)
  }
  let p
  try {
    p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', files.script], {
      stdio: 'ignore', windowsHide: true,
    })
  } catch (e) {
    log(`drag helper spawn failed: ${e.message}`)
    return Promise.resolve(false)
  }
  dragProc = p
  p.on('exit', () => { if (dragProc === p) { dragProc = null; dragReady = null } })
  dragReady = new Promise((resolve) => {
    let tries = 0
    const timer = setInterval(() => {
      if (dragProc !== p) { clearInterval(timer); resolve(false); return }
      let st = ''
      try { st = fs.readFileSync(files.state, 'utf8').trim() } catch {}
      if (st === 'READY') { clearInterval(timer); resolve(true); return }
      if (++tries > 160) { clearInterval(timer); log('drag helper warmup timeout'); resolve(false) }
    }, 50)
  })
  return dragReady
}

function warmDragHelper() {
  if (process.platform !== 'win32') return
  ensureDragHelper().catch(() => {})
}

// 原子写命令文件（先写 tmp 再 rename），避免辅助进程读到半截内容
function writeCmdFile(file, tmp, text) {
  try {
    fs.writeFileSync(tmp, text, 'utf8')
    let ok = false
    for (let i = 0; i < 6; i++) {
      try { fs.renameSync(tmp, file); ok = true; break }
      catch { try { fs.rmSync(file, { force: true }) } catch {} }
    }
    return ok
  } catch (e) {
    log(`drag cmd write failed: ${e.message}`)
    return false
  }
}

function readState(file) {
  try { return fs.readFileSync(file, 'utf8').trim() } catch { return '' }
}

async function dragBegin(a) {
  // 非 Windows：UI 在 pointerdown 时已发桥消息 {type:'drag'}，由宿主调用 Wails 原生拖动
  // （Linux GTK gtk_window_begin_move_drag / macOS performWindowDragWithEvent），sidecar 无需参与。
  if (process.platform !== 'win32') return { ok: true, host: true }
  const files = dragPaths()
  const warm = await ensureDragHelper()
  if (!warm) return { ok: false, message: m('拖动辅助进程启动失败', 'Drag helper failed to start') }
  const title = String((a && a.title) || '')
  try { fs.writeFileSync(files.state, 'PENDING', 'ascii') } catch {}
  if (!writeCmdFile(files.cmd, files.tmp, 'START\n' + title)) return { ok: false, message: m('拖动指令写入失败', 'Drag command write failed') }
  const deadline = Date.now() + 2500
  while (Date.now() < deadline) {
    const st = readState(files.state)
    if (st === 'OK') return { ok: true }
    if (st === 'MISMATCH') {
      log('drag helper refused: pop-out window not found')
      return { ok: false, message: m('未找到对应弹窗，无法拖动', 'Pop-out window not found for drag') }
    }
    await new Promise((r) => setTimeout(r, 12))
  }
  // 超时不再杀掉常驻辅助进程：重编译约 1s，会让下一次拖动继续失败（用户感知为“完全拖不动”）
  log('drag begin timeout')
  return { ok: false, message: m('拖动启动超时，请重试', 'Drag start timed out') }
}

function dragMove() {
  return { ok: true }
}

function dragEnd() {
  if (process.platform === 'win32' && dragProc) writeCmdFile(dragPaths().cmd, dragPaths().tmp, 'STOP\n')
  return { ok: true }
}

// 把弹窗窗口外轮廓裁成圆角矩形（Win32 SetWindowRgn），让卡片外不再露出矩形窗框；
// 仅在 Windows 生效，其它平台由 CSS 圆角兜底。与拖动分开用独立命令/状态文件，互不覆盖。
async function shapeWindow(a) {
  if (process.platform !== 'win32') return { ok: false }
  const files = dragPaths()
  const warm = await ensureDragHelper()
  if (!warm) return { ok: false }
  const title = String((a && a.title) || '')
  const radius = Math.max(0, Math.min(96, Math.round(Number(a && a.radius) || 16)))
  try { fs.writeFileSync(files.shapeState, 'PENDING', 'ascii') } catch {}
  if (!writeCmdFile(files.shapeCmd, files.shapeTmp, `SHAPE\n${title}\n${radius}`)) return { ok: false }
  const deadline = Date.now() + 1500
  while (Date.now() < deadline) {
    const st = readState(files.shapeState)
    if (st === 'SHAPED') return { ok: true }
    if (st === 'MISMATCH' || st === 'SHAPEFAIL') return { ok: false }
    await new Promise((r) => setTimeout(r, 12))
  }
  return { ok: false }
}

async function handleCommand(name, args) {
  const speak = config.autoSpeak === 'true' || config.autoSpeak === true
  const a = safeArgs(args)
  const text = String(a.text || '').trim()

  if (name === 'nn_ui_state') {
    return { ok: true, language: LANG, platform: process.platform, column: PREFS.column || config.defaultColumn || 'all', cacheMinutes: numConfig('cacheMinutes', 30, 1, 1440), minIntervalMinutes: numConfig('minIntervalMinutes', 2, 1, 240), autoRefreshMinutes: numConfig('autoRefreshMinutes', 0, 0, 1440), apiFallback: Boolean(apiBase()), localFetchers: Object.keys(FETCHERS).filter((k) => !catalog.sources[k] || !catalog.sources[k].redirect).length, focus: PREFS.focus }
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

  if (name === 'nn_ui_drag_begin') return dragBegin(a)
  if (name === 'nn_ui_drag_move') return dragMove()
  if (name === 'nn_ui_drag_end') return dragEnd()
  if (name === 'nn_ui_shape_window') return shapeWindow(a)

  if (name === 'nn_ui_open_source') {
    const sid = resolveId(a.sourceId || text)
    const info = sourceInfo(sid)
    if (!info) return { ok: false, message: m(`未知数据源：${a.sourceId || text}`, `Unknown source: ${a.sourceId || text}`) }
    const title = sourceLabel(info)
    // 面板 UI 已本地直发 type:'open'；此处同 key 再发一次 sidecar open 作双保险，宿主按 key 复用同一窗口
    const open = { page: 'source', kind: SOURCE_KIND, id: sid, title, width: 520, height: 640, chrome: false }
    send({ id: outSeq++, method: 'open', params: open })
    warmDragHelper()
    log(`pop-out window requested: ${sid}`)
    return { ok: true, sourceId: sid, title, open }
  }

  if (name === 'nn_ui_rebuild_source') {
    const sid = resolveId(a.sourceId || text)
    const info = sourceInfo(sid)
    if (!info) return { ok: false, message: m('未知数据源', 'Unknown source') }
    const now = Date.now()
    const last = REBUILT_AT.get(sid) || 0
    if (now - last < 15000) return { ok: false, message: 'rebuild throttled' }
    REBUILT_AT.set(sid, now)
    const open = { page: 'source', kind: SOURCE_KIND, id: sid, title: sourceLabel(info), width: 520, height: 640, chrome: false }
    // UI 收到回包后会发 type:'close' 销毁旧窗口（宿主 ClosePluginPage）；
    // 新窗口用新 key（news2），绝不复用旧实例，延时只为等旧窗口完成销毁。
    setTimeout(() => { send({ id: outSeq++, method: 'open', params: open }); log(`pop-out rebuilt: ${sid}`) }, 300)
    warmDragHelper()
    return { ok: true, sourceId: sid, title: open.title, open }
  }

  if (name === 'nn_ui_source_items') {
    const sid = resolveId(a.sourceId || text)
    if (!sid) return { ok: false, message: m('缺少数据源 ID', 'Missing sourceId') }
    warmDragHelper()
    try {
      const r = await fetchOne(sid, Boolean(a.force), 14000, { refreshStale: true })
      return { ok: true, source: sourceInfo(sid), status: r.status, updated: r.updated, items: r.items, message: '', autoRefreshMinutes: numConfig('autoRefreshMinutes', 0, 0, 1440) }
    } catch (e) {
      const cached = CACHE[sid]
      return { ok: false, source: sourceInfo(sid), status: 'cache', updated: cached ? cached.updated : 0, items: cached && cached.items ? cached.items : [], message: e.message, autoRefreshMinutes: numConfig('autoRefreshMinutes', 0, 0, 1440) }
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
    let opened = false
    try {
      await withTimeout(openUrl(url), 4000, 'default browser')
      opened = true
    } catch (e) {
      log(`openUrl failed: ${e.message}`)
      notify(`${title}\n${url}`, true)
    }
    return { ok: true, url, title, opened }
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
    // 预热无边框拖动辅助进程：Add-Type 编译需要 1~3 秒，提前启动好让首次拖动也即时响应
    warmDragHelper()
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
  stopDragHelper()
  saveCache()
  savePrefs()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('disconnect', shutdown)
rl.on('close', shutdown)
