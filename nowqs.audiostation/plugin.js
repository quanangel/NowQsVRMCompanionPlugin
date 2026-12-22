'use strict'
const readline = require('readline')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const http = require('http')
const https = require('https')
const { URL, URLSearchParams } = require('url')
const local = require('./local')

let hostConfig = {}
let config = {}
let settingsSource = 'host'
let LANG = 'zh'
const SETTINGS_KEYS = ['nasUrl', 'account', 'passwd', 'library', 'streamMode', 'localFolders', 'allowInsecureTls', 'panelTopmost']
const m = (zh, en) => (LANG === 'en' ? en : zh)
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')
const log = (msg) => process.stderr.write(`[audiostation] ${msg}\n`)

const ERR_TEXT = {
  100: ['NAS 返回未知错误', 'Unknown NAS error'],
  102: ['接口不存在，请确认已安装 Audio Station 套件', 'API not found; check Audio Station is installed'],
  103: ['NAS 不支持该方法', 'Method not supported by NAS'],
  104: ['NAS 不支持该 API 版本', 'API version not supported by NAS'],
  105: ['账号权限不足，请确认该账号可使用 Audio Station', 'Insufficient permission for Audio Station'],
  106: ['登录会话已超时，请重试', 'Session timeout; please retry'],
  119: ['登录会话失效，请重试', 'Invalid session; please retry'],
  120: ['请求参数缺失或无效', 'Missing or invalid parameter'],
  150: ['来源 IP 与登录 IP 不一致，请检查网络或代理', 'Source IP differs from login IP'],
  402: ['Audio Station 未启用或未安装', 'Audio Station is not enabled or installed']
}

class PluginError extends Error {
  constructor(zh, en, code) {
    super(LANG === 'en' ? en : zh)
    this.zh = zh
    this.en = en
    this.code = code || 0
  }
  text() {
    return LANG === 'en' ? this.en : this.zh
  }
}

let apiMap = null
let session = null
let loginPromise = null

function normBaseUrl(raw) {
  if (!raw || typeof raw !== 'string') return ''
  let s = raw.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  let u
  try {
    u = new URL(s)
  } catch {
    throw new PluginError('NAS 地址格式不正确，例如 http://192.168.1.10:5000', 'Invalid NAS URL, e.g. http://192.168.1.10:5000')
  }
  if (!u.hostname) throw new PluginError('NAS 地址缺少主机名', 'NAS URL is missing a hostname')
  return `${u.protocol}//${u.host}`
}

function isConfigured() {
  return Boolean(config && normSafe(config.nasUrl) && config.account && config.passwd)
}
function hasAnySource() {
  return isConfigured() || local.folderRoots.length > 0
}
const LOCAL_ERR = {
  'Playlist name is required': ['请输入歌单名称', 'Playlist name is required'],
  'Playlist already exists': ['已存在同名自建歌单', 'A custom playlist with this name already exists'],
  'Playlist not found': ['自建歌单不存在', 'Custom playlist not found'],
  'Song is required': ['缺少歌曲信息', 'Song is required'],
  'Local song not found': ['本地歌曲已不存在，请重扫本地曲库', 'Local song not found; rescan local folders']
}
function localError(e) {
  if (e instanceof PluginError) return e
  const msg = String(e && e.message ? e.message : e)
  const pair = LOCAL_ERR[msg] || [msg, msg]
  return new PluginError(pair[0], pair[1])
}
function localCall(fn) {
  try { return fn() } catch (e) { throw localError(e) }
}
function normSafe(raw) {
  try {
    return normBaseUrl(raw)
  } catch {
    return ''
  }
}

// 面板内设置持久化（与宿主 config 合并，面板设置优先）
function settingsPaths() {
  const dir = local.dataDir
  return { file: path.join(dir, 'settings.json'), key: path.join(dir, '.settings.key') }
}

function secretKey() {
  const p = settingsPaths().key
  try { return fs.readFileSync(p) } catch {}
  const key = crypto.randomBytes(32)
  try { fs.writeFileSync(p, key, { mode: 0o600 }) }
  catch (err) { log(`settings key write failed: ${err.message}`) }
  return key
}

function encryptSecret(plain) {
  if (!plain) return ''
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv)
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: enc.toString('base64') })
}

function decryptSecret(blob) {
  if (!blob) return ''
  try {
    const o = JSON.parse(blob)
    if (o.v !== 1) return ''
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(o.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(o.tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(o.data, 'base64')), decipher.final()]).toString('utf8')
  } catch { return '' }
}

function loadPanelSettings() {
  let raw
  try { raw = JSON.parse(fs.readFileSync(settingsPaths().file, 'utf8')) } catch { return null }
  if (!raw || raw.v !== 1 || !raw.values || typeof raw.values !== 'object') return null
  const out = {}
  for (const k of SETTINGS_KEYS) {
    if (k === 'passwd') continue
    if (raw.values[k] !== undefined) out[k] = raw.values[k]
  }
  if (raw.values.passwd !== undefined) out.passwd = decryptSecret(raw.values.passwd)
  return out
}

function savePanelSettings(values) {
  const stored = {}
  for (const k of SETTINGS_KEYS) {
    if (k === 'passwd') continue
    stored[k] = values[k] === undefined || values[k] === null ? '' : values[k]
  }
  stored.passwd = values.passwd ? encryptSecret(values.passwd) : ''
  const file = settingsPaths().file
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, updatedAt: new Date().toISOString(), values: stored }, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

function clearPanelSettings() {
  try { fs.unlinkSync(settingsPaths().file) } catch {}
}

function applyConfig() {
  const panel = loadPanelSettings()
  config = Object.assign({}, hostConfig, panel || {})
  settingsSource = panel && Object.keys(panel).some((k) => k !== 'panelTopmost') ? 'panel' : 'host'
}

function settingsPayload() {
  return {
    ok: true,
    source: settingsSource,
    hostAvailable: Boolean(hostConfig.nasUrl || hostConfig.account || hostConfig.localFolders),
    nasUrl: config.nasUrl || '',
    account: config.account || '',
    hasPasswd: Boolean(config.passwd),
    library: config.library || 'all',
    streamMode: config.streamMode === 'transcode' ? 'transcode' : 'stream',
    localFolders: config.localFolders || '',
    allowInsecureTls: config.allowInsecureTls === 'true' || config.allowInsecureTls === true,
    panelTopmost: config.panelTopmost === 'true' || config.panelTopmost === true
  }
}

function savePanelPin(on) {
  const file = settingsPaths().file
  let raw = {}
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch {}
  if (!raw.values || typeof raw.values !== 'object') raw.values = {}
  raw.v = 1
  raw.values.panelTopmost = on ? 'true' : 'false'
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

function resetSources() {
  session = null
  apiMap = null
  loginPromise = null
  try {
    const r = localCall(() => local.configure(config.localFolders))
    log(`sources reset, local songs=${r.count}`)
  } catch (err) {
    log(`local init failed: ${err.text ? err.text() : err.message}`)
  }
}

function normalizeSettingsInput(a) {
  const cur = config
  const next = {}
  next.nasUrl = a.nasUrl !== undefined && a.nasUrl !== null ? String(a.nasUrl).trim() : (cur.nasUrl || '')
  next.account = a.account !== undefined && a.account !== null ? String(a.account).trim() : (cur.account || '')
  if (typeof a.passwd === 'string' && a.passwd !== '') next.passwd = a.passwd
  else if (a.clearPasswd === true) next.passwd = ''
  else next.passwd = cur.passwd || ''
  next.library = ['all', 'shared', 'personal'].includes(a.library) ? a.library : (cur.library || 'all')
  next.streamMode = a.streamMode === 'transcode' ? 'transcode' : 'stream'
  next.localFolders = a.localFolders !== undefined && a.localFolders !== null ? String(a.localFolders).trim() : (cur.localFolders || '')
  next.allowInsecureTls = a.allowInsecureTls === true || a.allowInsecureTls === 'true' ? 'true' : 'false'
  next.panelTopmost = cur.panelTopmost === 'true' || cur.panelTopmost === true ? 'true' : 'false'
  if (next.nasUrl) {
    normBaseUrl(next.nasUrl)
    if (!next.account || !next.passwd) {
      throw new PluginError('填写 NAS 地址时，账号和密码不能为空', 'NAS account and password are required when NAS URL is set')
    }
  }
  return next
}

function httpRequest(urlStr, method, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u
    try {
      u = new URL(urlStr)
    } catch {
      return reject(new PluginError('生成的请求地址无效', 'Invalid request URL'))
    }
    const mod = u.protocol === 'https:' ? https : http
    const opts = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: method || 'GET',
      timeout: timeoutMs || 12000,
      headers: { Accept: 'application/json, */*' }
    }
    if (config.allowInsecureTls === 'true' || config.allowInsecureTls === true) {
      opts.rejectUnauthorized = false
    }
    if (body !== undefined && body !== null) {
      opts.headers['Content-Type'] = 'application/x-www-form-urlencoded'
      opts.headers['Content-Length'] = Buffer.byteLength(body)
    }
    const req = mod.request(opts, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode || 0, buffer: Buffer.concat(chunks) }))
    })
    req.on('timeout', () => req.destroy(new PluginError('连接 NAS 超时，请检查地址与网络', 'NAS connection timed out')))
    req.on('error', (err) => {
      if (err instanceof PluginError) return reject(err)
      reject(new PluginError(
        `无法连接 NAS（${err.code || err.message}），请检查地址、端口与网络`,
        `Cannot reach NAS (${err.code || err.message}); check URL, port and network`
      ))
    })
    if (body !== undefined && body !== null) req.write(body)
    req.end()
  })
}

function parseJson(res, apiName) {
  let obj
  try {
    obj = JSON.parse(res.buffer.toString('utf8'))
  } catch {
    throw new PluginError(
      `NAS 返回了非 JSON 响应（HTTP ${res.status}），可能是地址或端口不对`,
      `NAS returned non-JSON response (HTTP ${res.status}); check URL and port`
    )
  }
  if (obj.success === true || obj.success === 'true') return obj.data || {}
  const code = obj.error ? Number(obj.error.code) : 0
  const pair = ERR_TEXT[code]
  if (pair) throw new PluginError(pair[0], pair[1], code)
  throw new PluginError(
    `NAS 接口 ${apiName || ''} 调用失败（错误码 ${code}）`,
    `NAS API ${apiName || ''} failed (code ${code})`,
    code
  )
}

async function queryInfo(base) {
  const q = new URLSearchParams({
    api: 'SYNO.API.Info',
    version: '1',
    method: 'query',
    query: 'all'
  })
  const res = await httpRequest(`${base}/webapi/entry.cgi?${q}`)
  const data = parseJson(res, 'SYNO.API.Info')
  apiMap = data
  log(`api info loaded: ${Object.keys(data).length} apis`)
  return data
}

async function login() {
  if (!isConfigured()) {
    throw new PluginError(
      '尚未配置 NAS 信息：请点击播放器面板右上角「设置」填写 NAS 地址、账号、密码',
      'NAS is not configured: click the Settings button in the top-right of the player panel to enter NAS URL, account and password'
    )
  }
  const base = normBaseUrl(config.nasUrl)
  session = null
  apiMap = null
  await queryInfo(base)
  const authInfo = apiMap['SYNO.API.Auth'] || { path: 'entry.cgi', maxVersion: 6 }
  const q = new URLSearchParams({
    api: 'SYNO.API.Auth',
    version: String(Math.min(Number(authInfo.maxVersion) || 6, 6)),
    method: 'login',
    account: String(config.account),
    passwd: String(config.passwd),
    session: 'AudioStation',
    format: 'sid',
    enable_syno_token: 'yes'
  })
  const res = await httpRequest(`${base}/webapi/${authInfo.path}?${q}`)
  const data = parseJson(res, 'SYNO.API.Auth')
  if (!data.sid) throw new PluginError('登录 NAS 未返回会话 ID', 'NAS login did not return a session ID')
  session = { sid: data.sid, synotoken: data.synotoken || '', base }
  log('logged in to DSM')
  return session
}

async function ensureSession() {
  if (isConfigured() && session && session.base === normBaseUrl(config.nasUrl)) return session
  if (!loginPromise) {
    loginPromise = login().finally(() => { loginPromise = null })
  }
  return loginPromise
}

async function dsmCall(apiName, methodName, params, opts) {
  const options = opts || {}
  let s = options.skipSession ? null : await ensureSession()
  if (!apiMap) await queryInfo(normBaseUrl(config.nasUrl))
  const info = apiMap[apiName]
  if (!info) {
    throw new PluginError(
      `NAS 上未找到接口 ${apiName}（可能未安装 Audio Station）`,
      `API ${apiName} not found on NAS (Audio Station may not be installed)`
    )
  }
  const base = s ? s.base : normBaseUrl(config.nasUrl)
  const q = new URLSearchParams()
  q.set('api', apiName)
  q.set('version', String(info.maxVersion))
  q.set('method', methodName)
  const isJsonFormat = info.requestFormat === 'JSON'
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue
    q.set(k, isJsonFormat ? JSON.stringify(v) : String(v))
  }
  if (s) {
    q.set('_sid', s.sid)
    if (s.synotoken) q.set('SynoToken', s.synotoken)
  }
  const url = `${base}/webapi/${info.path}?${q}`
  const res = await httpRequest(url)
  try {
    return parseJson(res, `${apiName}.${methodName}`)
  } catch (err) {
    if (!options.skipSession && (err.code === 106 || err.code === 119) && !options.retried) {
      log(`session expired (${err.code}), re-login and retry`)
      await login()
      return dsmCall(apiName, methodName, params, Object.assign({}, options, { retried: true }))
    }
    throw err
  }
}

function librariesFor(library) {
  const lib = library || config.library || 'all'
  if (lib === 'shared' || lib === 'personal') return [lib]
  return ['shared', 'personal']
}

function normalizeSong(raw, library) {
  const add = raw.additional || {}
  const audio = add.song_audio || {}
  return {
    id: String(raw.id || raw.song_id || raw.path || ''),
    title: String(raw.title || (add.song_tag && add.song_tag.title) || '未知曲目'),
    artist: String(raw.artist || (add.song_tag && add.song_tag.artist) || ''),
    album: String(raw.album || (add.song_tag && add.song_tag.album) || ''),
    duration: Number(audio.duration || 0),
    bitrate: Number(audio.bitrate || 0),
    codec: String(audio.codec || ''),
    library: library || raw.library || 'shared',
    source: 'nas'
  }
}

function localSongsFor(opts) {
  const o = opts || {}
  let songs = local.localSongs()
  if (o.album) songs = songs.filter((s) => s.album === o.album)
  if (o.artist) songs = songs.filter((s) => s.artist === o.artist)
  if (o.keyword) {
    const kw = String(o.keyword).toLowerCase()
    songs = songs.filter((s) => [s.title, s.artist, s.album].some((f) => String(f || '').toLowerCase().includes(kw)))
  }
  const total = songs.length
  const offset = Math.max(Number(o.offset) || 0, 0)
  const limit = Math.min(Number(o.limit) || 200, 500)
  return { songs: songs.slice(offset, offset + limit), total, offset }
}

async function fetchSongsByLibrary(library, opts) {
  const o = opts || {}
  const params = { library, limit: o.limit || 100, offset: o.offset || 0 }
  if (o.album) params.album = o.album
  if (o.artist) params.artist = o.artist
  if (o.container) params.container = o.container
  if (o.sort_by) params.sort_by = o.sort_by
  if (o.sort_direction) params.sort_direction = o.sort_direction
  const data = await dsmCall('SYNO.AudioStation.Song', 'list', params)
  return {
    songs: (data.songs || []).map((s) => normalizeSong(s, library)),
    total: Number(data.total || (data.songs || []).length)
  }
}

async function fetchAllSongs(library, maxItems) {
  const cap = maxItems || 600
  let offset = 0
  const all = []
  while (all.length < cap) {
    const limit = Math.min(100, cap - all.length)
    const page = await fetchSongsByLibrary(library, { limit, offset })
    all.push(...page.songs)
    offset += page.songs.length
    if (!page.songs.length || offset >= page.total || offset >= cap) break
  }
  return all
}

function dedupSongs(list) {
  const seen = new Set()
  return list.filter((s) => {
    const key = `${s.source || 'nas'}:${s.id}`
    if (!s.id || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

async function searchSongs(keyword, library, limit) {
  const kw = String(keyword || '').trim()
  const max = limit || 100
  if (!kw) return fetchSongsByLibrary(library, { limit: max })
  const libs = librariesFor(library)
  const results = []
  for (const lib of libs) {
    let got = []
    let ok = false
    for (const key of ['title', 'keyword']) {
      try {
        const params = { library: lib, limit: max }
        params[key] = kw
        const data = await dsmCall('SYNO.AudioStation.Song', 'search', params)
        got = (data.songs || []).map((s) => normalizeSong(s, lib))
        ok = true
        break
      } catch (err) {
        log(`Song.search (${key}) on ${lib} failed: ${err.message}`)
      }
    }
    if (!ok) {
      try {
        const data = await dsmCall('SYNO.AudioStation.Search', 'list', { library: lib, keyword: kw, limit: max })
        got = (data.songs || []).map((s) => normalizeSong(s, lib))
        ok = true
      } catch (err) {
        log(`Search.list on ${lib} failed: ${err.message}`)
      }
    }
    if (ok && got.length) {
      results.push(...got)
    } else {
      const all = await fetchAllSongs(lib, 600)
      const lower = kw.toLowerCase()
      results.push(...all.filter((s) =>
        [s.title, s.artist, s.album].some((f) => String(f).toLowerCase().includes(lower))
      ))
    }
  }
  return dedupSongs(results).slice(0, max)
}

async function fetchPlaylists(library) {
  const libs = librariesFor(library)
  const all = []
  for (const lib of libs) {
    try {
      const data = await dsmCall('SYNO.AudioStation.Playlist', 'list', { library: lib, limit: 200, offset: 0 })
      for (const p of data.playlists || []) {
        all.push({ id: String(p.id || ''), name: String(p.name || p.title || ''), library: lib })
      }
    } catch (err) {
      log(`Playlist.list on ${lib} failed: ${err.message}`)
    }
  }
  return all
}

async function fetchPlaylistSongs(playlistId, library) {
  const data = await dsmCall('SYNO.AudioStation.Playlist', 'getinfo', {
    id: String(playlistId),
    library: library || 'shared',
    limit: 500,
    offset: 0
  })
  let raw = data.songs || []
  if (!raw.length && Array.isArray(data.playlists) && data.playlists[0]) {
    raw = data.playlists[0].songs || []
  }
  return raw.map((s) => normalizeSong(s, library || 'shared'))
}

async function fetchAlbums(library) {
  const libs = librariesFor(library)
  const all = []
  for (const lib of libs) {
    try {
      const data = await dsmCall('SYNO.AudioStation.Album', 'list', { library: lib, limit: 300, offset: 0 })
      for (const a of data.albums || []) {
        all.push({
          name: String(a.title || a.name || a.album || ''),
          artist: String(a.display_artist || a.album_artist || a.artist || ''),
          year: Number(a.year || 0),
          library: lib
        })
      }
    } catch (err) {
      log(`Album.list on ${lib} failed: ${err.message}`)
    }
  }
  return all
}

async function buildStreamUrl(song) {
  const s = await ensureSession()
  const info = apiMap['SYNO.AudioStation.Stream'] || { path: 'AudioStation/stream.cgi', maxVersion: 2 }
  let path = info.path.replace(/^\/+/, '')
  if (/stream\.cgi$/i.test(path) && !/\.mp3$/i.test(path)) path += '/0.mp3'
  const method = config.streamMode === 'transcode' ? 'transcode' : 'stream'
  const q = new URLSearchParams({
    api: 'SYNO.AudioStation.Stream',
    version: String(info.maxVersion),
    method,
    id: String(song.id || ''),
    library: String(song.library || 'shared'),
    _sid: s.sid
  })
  if (s.synotoken) q.set('SynoToken', s.synotoken)
  return `${s.base}/webapi/${path}?${q}`
}

async function buildCoverUrl(song) {
  const s = await ensureSession()
  const info = apiMap['SYNO.AudioStation.Cover'] || { path: 'AudioStation/cover.cgi', maxVersion: 3 }
  const q = new URLSearchParams({
    api: 'SYNO.AudioStation.Cover',
    version: String(info.maxVersion),
    method: 'getsongcover',
    id: String(song.id || ''),
    library: String(song.library || 'shared'),
    _sid: s.sid
  })
  if (s.synotoken) q.set('SynoToken', s.synotoken)
  return `${s.base}/webapi/${info.path.replace(/^\/+/, '')}?${q}`
}

function statePayload() {
  return {
    ok: true,
    configured: hasAnySource(),
    nasConfigured: isConfigured(),
    nasConnected: Boolean(session),
    localEnabled: local.folderRoots.length > 0,
    localCount: local.localSongs().length,
    localFolders: local.folderRoots,
    customPlaylistCount: local.customList().length,
    connected: Boolean(session) || local.folderRoots.length > 0,
    library: config.library || 'all',
    streamMode: config.streamMode === 'transcode' ? 'transcode' : 'stream',
    panelTopmost: config.panelTopmost === 'true' || config.panelTopmost === true,
    lang: LANG
  }
}

function extractArgs(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : { text: raw }
    } catch {
      return { text: raw }
    }
  }
  if (typeof raw === 'object') {
    if (typeof raw.text === 'string') {
      try {
        const parsed = JSON.parse(raw.text)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return Object.assign({}, parsed, raw)
        }
      } catch {}
    }
    return raw
  }
  return {}
}

async function dispatchCommand(name, args) {
  const a = args || {}
  const text = typeof a.text === 'string' ? a.text : ''

  if (name === 'as_ui_state') {
    if (!isConfigured()) return statePayload()
    try {
      await ensureSession()
      return Object.assign(statePayload(), { nasConnected: true, connected: true })
    } catch (err) {
      return Object.assign(statePayload(), { nasConnected: false, connected: local.folderRoots.length > 0, error: err.text() })
    }
  }

  if (name === 'as_ui_settings_get') {
    return settingsPayload()
  }

  if (name === 'as_ui_pin_get') {
    return { on: config.panelTopmost === 'true' || config.panelTopmost === true }
  }

  if (name === 'as_ui_pin_set') {
    const on = Boolean(a.on)
    config.panelTopmost = on ? 'true' : 'false'
    savePanelPin(on)
    return { on }
  }

  if (name === 'as_ui_settings_test') {
    const next = normalizeSettingsInput(a)
    if (!next.nasUrl) throw new PluginError('请先填写 NAS 访问地址', 'Enter the NAS URL first')
    const prev = { config, session, apiMap }
    config = Object.assign({}, prev.config, next)
    session = null
    apiMap = null
    try {
      await login()
      return { ok: true, message: m(`连接成功：${normBaseUrl(config.nasUrl)}`, `Connected to ${normBaseUrl(config.nasUrl)}`) }
    } finally {
      config = prev.config
      session = prev.session
      apiMap = prev.apiMap
    }
  }

  if (name === 'as_ui_settings_save') {
    const next = normalizeSettingsInput(a)
    savePanelSettings(next)
    applyConfig()
    resetSources()
    let connectError = ''
    if (isConfigured()) {
      try { await ensureSession() } catch (err) { connectError = err.text() }
    }
    return Object.assign(statePayload(), { settings: settingsPayload(), connectError })
  }

  if (name === 'as_ui_settings_reset') {
    clearPanelSettings()
    applyConfig()
    resetSources()
    return Object.assign(statePayload(), { settings: settingsPayload() })
  }

  if (name === 'as_ui_local_rescan') {
    const r = localCall(() => local.rescan(config.localFolders))
    return Object.assign({ ok: true }, r)
  }

  if (name === 'as_ui_songs') {
    const lib = a.library || config.library || 'all'
    const limit = Math.min(Number(a.limit) || 80, 200)
    const offset = Math.max(Number(a.offset) || 0, 0)
    const filter = { album: a.album, artist: a.artist }
    if (lib === 'local') {
      return Object.assign(localSongsFor(Object.assign({ limit, offset }, filter)), { library: lib })
    }
    if (lib === 'all') {
      const tasks = isConfigured()
        ? librariesFor('all').map((l) => fetchSongsByLibrary(l, Object.assign({ limit, offset }, filter)))
        : []
      if (local.folderRoots.length) tasks.push(Promise.resolve(localSongsFor(Object.assign({ limit, offset }, filter))))
      const parts = await Promise.all(tasks)
      const songs = dedupSongs(parts.flatMap((p) => p.songs))
      return { songs, library: lib, total: parts.reduce((n, p) => n + p.total, 0), offset }
    }
    const page = await fetchSongsByLibrary(lib, Object.assign({ limit, offset }, filter))
    return { songs: page.songs, library: lib, total: page.total, offset }
  }

  if (name === 'as_ui_playlist_songs') {
    if (!a.playlistId) throw new PluginError('缺少歌单 ID', 'Playlist ID is required')
    if (a.source === 'custom' || String(a.playlistId).startsWith('pl_')) {
      const songs = localCall(() => local.customSongs(a.playlistId))
      if (!songs) throw new PluginError('自建歌单不存在', 'Custom playlist not found')
      return { songs, playlistId: a.playlistId, source: 'custom' }
    }
    const songs = await fetchPlaylistSongs(a.playlistId, a.library || 'shared')
    return { songs, playlistId: a.playlistId, library: a.library || 'shared', source: 'nas' }
  }

  if (name === 'as_ui_search') {
    const lib = a.library || config.library || 'all'
    const kw = a.keyword || text
    const max = Number(a.limit) || 100
    let songs = []
    if (isConfigured() && lib !== 'local') songs = await searchSongs(kw, lib === 'all' ? 'all' : lib, max)
    if (local.folderRoots.length && (lib === 'all' || lib === 'local')) {
      songs = songs.concat(localSongsFor({ keyword: kw, limit: max }).songs)
    }
    return { songs: dedupSongs(songs), keyword: kw, library: lib }
  }

  if (name === 'as_ui_playlists') {
    const custom = localCall(() => local.customList())
    let nas = []
    if (isConfigured()) {
      try {
        nas = (await fetchPlaylists(a.library)).map((p) => Object.assign({ source: 'nas', count: 0 }, p))
      } catch (err) {
        log(`nas playlists skipped: ${err.message}`)
      }
    }
    return { playlists: custom.concat(nas), library: a.library || config.library || 'all' }
  }

  if (name === 'as_ui_custom_create') {
    return { playlist: localCall(() => local.customCreate(a.name || a.playlistName)) }
  }
  if (name === 'as_ui_custom_rename') {
    if (!a.id) throw new PluginError('缺少歌单 ID', 'Playlist ID is required')
    return { playlist: localCall(() => local.customRename(a.id, a.name)) }
  }
  if (name === 'as_ui_custom_delete') {
    if (!a.id) throw new PluginError('缺少歌单 ID', 'Playlist ID is required')
    return localCall(() => local.customDelete(a.id))
  }
  if (name === 'as_ui_custom_add') {
    if (!a.id) throw new PluginError('缺少歌单 ID', 'Playlist ID is required')
    return localCall(() => local.customAdd(a.id, a.songs || a.song))
  }
  if (name === 'as_ui_custom_remove') {
    if (!a.id) throw new PluginError('缺少歌单 ID', 'Playlist ID is required')
    return localCall(() => local.customRemove(a.id, a.song || a.index))
  }

  if (name === 'as_ui_albums') {
    const lib = a.library || config.library || 'all'
    let nas = []
    if (isConfigured() && lib !== 'local') {
      try { nas = await fetchAlbums(lib) } catch (err) { log(`nas albums skipped: ${err.message}`) }
    }
    let localAlbums = []
    if (local.folderRoots.length && (lib === 'all' || lib === 'local')) {
      const groups = new Map()
      for (const s of local.localSongs()) {
        const key = s.album || ''
        if (!key) continue
        if (!groups.has(key)) groups.set(key, { name: key, artist: s.artist, year: 0, library: 'local', source: 'local' })
      }
      localAlbums = [...groups.values()]
    }
    return { albums: localAlbums.concat(nas), library: lib }
  }

  if (name === 'as_ui_stream') {
    if (!a.song || !a.song.id) throw new PluginError('缺少曲目 ID', 'Song ID is required')
    if (a.song.source === 'local') {
      return { url: localCall(() => local.localStreamUrl(a.song)), mode: 'local' }
    }
    return { url: await buildStreamUrl(a.song), mode: config.streamMode || 'stream' }
  }

  if (name === 'as_ui_cover') {
    if (!a.song || !a.song.id) throw new PluginError('缺少曲目 ID', 'Song ID is required')
    if (a.song.source === 'local') {
      const url = localCall(() => local.localCoverUrl(a.song))
      if (!url) throw new PluginError('该本地歌曲没有内嵌封面', 'No embedded cover for this local song')
      return { url }
    }
    return { url: await buildCoverUrl(a.song) }
  }

  if (name === 'as_status') {
    const parts = []
    if (isConfigured()) {
      await ensureSession()
      parts.push(m(`已连接 NAS ${normBaseUrl(config.nasUrl)}，默认音乐库：${config.library || 'all'}`, `Connected to ${normBaseUrl(config.nasUrl)}, default library: ${config.library || 'all'}`))
    }
    if (local.folderRoots.length) {
      parts.push(m(`本地曲库 ${local.localSongs().length} 首（${local.folderRoots.length} 个目录）`, `${local.localSongs().length} local songs in ${local.folderRoots.length} folder(s)`))
    }
    if (!parts.length) {
      return { text: m('尚未配置音源：请点击播放器面板右上角「设置」填写 NAS 地址/账号/密码，或设置本地歌曲目录。', 'No source configured: click Settings in the top-right of the player panel to set NAS URL/account/password or local music folders.'), speak: false }
    }
    parts.push(m(`自建歌单 ${local.customList().length} 个。打开播放器面板即可浏览与播放。`, `${local.customList().length} custom playlist(s). Open the player panel to browse and play.`))
    return { text: parts.join('；'), speak: false }
  }

  if (name === 'as_search' || name === 'as_play') {
    const kw = text.trim() || (a.keyword || '').trim()
    if (!kw) return { text: m('请输入搜索关键词，例如 /as_play 周杰伦', 'Please provide a keyword, e.g. /as_play Jay Chou'), speak: false }
    const songs = []
    if (isConfigured()) songs.push(...await searchSongs(kw, config.library, 8))
    if (local.folderRoots.length) songs.push(...localSongsFor({ keyword: kw, limit: 8 }).songs)
    const uniq = dedupSongs(songs)
    if (!uniq.length) return { text: m(`未找到与「${kw}」相关的歌曲。`, `No songs found for "${kw}".`), speak: false }
    const lines = uniq.slice(0, 6).map((s, i) => `${i + 1}. ${s.title} - ${s.artist || m('未知歌手', 'Unknown')} [${s.source === 'local' ? m('本地', 'Local') : s.library}]`)
    const head = name === 'as_play'
      ? m(`找到 ${uniq.length} 首匹配曲目，请在「Audio Station 播放器」面板中点播：`, `Found ${uniq.length} matches; click to play in the Audio Station Player panel:`)
      : m(`搜索「${kw}」的结果：`, `Results for "${kw}":`)
    return { text: `${head}\n${lines.join('\n')}`, speak: false }
  }

  if (name === 'as_playlist') {
    const custom = localCall(() => local.customList())
    let nas = []
    if (isConfigured()) {
      try { nas = await fetchPlaylists(config.library) } catch (err) { log(`nas playlists skipped: ${err.message}`) }
    }
    const lists = custom.map((p) => `${p.name} [${m('自建', 'Custom')}]`).concat(nas.map((p) => `${p.name} [${p.library}]`))
    if (!lists.length) return { text: m('没有找到歌单。', 'No playlists found.'), speak: false }
    return { text: m('歌单列表：', 'Playlists:') + '\n' + lists.slice(0, 20).map((p, i) => `${i + 1}. ${p}`).join('\n'), speak: false }
  }

  if (name === 'as_myplaylist') {
    const lists = localCall(() => local.customList())
    if (!lists.length) return { text: m('还没有自建歌单，可在播放器面板「歌单」页点击「新建歌单」。', 'No custom playlists yet; click "New playlist" on the Playlists tab in the player panel.'), speak: false }
    return { text: m('自建歌单：', 'Custom playlists:') + '\n' + lists.slice(0, 20).map((p, i) => `${i + 1}. ${p.name}（${p.count} 首）`).join('\n'), speak: false }
  }

  if (name === 'as_local') {
    if (!local.folderRoots.length) return { text: m('未设置本地歌曲目录，请在插件设置中填写「本地歌曲目录」。', 'No local music folder configured; set "Local music folders" in plugin settings.'), speak: false }
    const songs = local.localSongs().slice(0, 12)
    if (!songs.length) return { text: m('本地目录中没有找到音频文件，可在面板中点击「重扫本地曲库」。', 'No audio files found in local folders; click "Rescan local" in the panel.'), speak: false }
    return { text: m(`本地曲库共 ${local.localSongs().length} 首：`, `${local.localSongs().length} local songs:`) + '\n' + songs.map((s, i) => `${i + 1}. ${s.title} - ${s.artist || m('未知歌手', 'Unknown')}`).join('\n'), speak: false }
  }

  throw new PluginError(m(`未知命令：${name}`, `Unknown command: ${name}`))
}

// 面板桥只透传 result.text（字符串），内部 UI 命令统一序列化为 JSON 字符串
async function handleCommand(name, args) {
  const result = await dispatchCommand(name, args)
  if (String(name || '').startsWith('as_ui_')) {
    return { text: JSON.stringify(result), speak: false }
  }
  return result
}

const rl = readline.createInterface({ input: process.stdin, terminal: false })
rl.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (!msg || typeof msg.id !== 'number') return

  Promise.resolve().then(async () => {
    if (msg.method === 'initialize') {
      hostConfig = (msg.params && msg.params.config) || {}
      LANG = (msg.params && msg.params.language) === 'en' ? 'en' : 'zh'
      applyConfig()
      resetSources()
      log(`initialized (${settingsSource}), nas=${config.nasUrl || '(unset)'}, library=${config.library || 'all'}, localFolders=${config.localFolders || '(unset)'}, lang=${LANG}`)
      if (isConfigured()) {
        login().catch((err) => log(`pre-login skipped: ${err.text()}`))
      }
      return { ok: true }
    }
    if (msg.method === 'command.invoke') {
      const name = msg.params && msg.params.name
      return handleCommand(name, extractArgs(msg.params && msg.params.args))
    }
    if (msg.method === 'event') {
      const en = msg.params && msg.params.name
      const payload = (msg.params && msg.params.payload) || {}
      if (en === 'ui.language-changed') {
        LANG = payload.language === 'en' ? 'en' : 'zh'
        log(`language changed: ${LANG}`)
      }
      return { ok: true }
    }
    throw new PluginError(m(`未知方法：${msg.method}`, `Unknown method: ${msg.method}`))
  }).then(
    (result) => send({ id: msg.id, result }),
    (err) => {
      const text = err && err.text ? err.text() : String(err && err.message ? err.message : err)
      log(`error on ${msg.method}: ${text}`)
      send({ id: msg.id, error: text })
    }
  )
})

function cleanup() {
  local.shutdown()
  process.exit(0)
}
rl.on('close', cleanup)
process.on('SIGTERM', cleanup)
process.on('disconnect', cleanup)
