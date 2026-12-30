'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')

const SETTINGS_KEYS = ['ffmpegPath', 'outputMode', 'outputDir', 'concurrency', 'outputSuffix', 'verifyQuality', 'alwaysOnTop', 'hwAccel']
const BOOL_KEYS = ['verifyQuality', 'alwaysOnTop', 'hwAccel']
const DEFAULTS = {
  ffmpegPath: '',
  outputMode: 'source',
  outputDir: '',
  concurrency: 'auto',
  outputSuffix: '_1',
  verifyQuality: false,
  alwaysOnTop: false,
  hwAccel: true
}

let dataDir = null
let settingsPath = null
let jobsPath = null
let hostConfig = {}
let panelSettings = {}
let LANG = 'zh'

function setLang(v) { LANG = v === 'en' ? 'en' : 'zh' }
function isEn() { return LANG === 'en' }

function log(msg) {
  process.stderr.write(`[videofactory] ${msg}\n`)
}

function ensureDataDir() {
  if (dataDir) return dataDir
  const bases = [
    process.platform === 'win32' && process.env.APPDATA && path.join(process.env.APPDATA, 'NowQsVRMCompanion', 'plugin-data'),
    process.platform === 'darwin' && path.join(os.homedir(), 'Library', 'Application Support', 'NowQsVRMCompanion', 'plugin-data'),
    process.env.XDG_CONFIG_HOME && path.join(process.env.XDG_CONFIG_HOME, 'NowQsVRMCompanion', 'plugin-data'),
    path.join(os.homedir(), '.config', 'NowQsVRMCompanion', 'plugin-data')
  ].filter(Boolean)
  for (const b of bases) {
    try {
      fs.mkdirSync(b, { recursive: true })
      const d = path.join(b, 'nowqs.videofactory')
      fs.mkdirSync(d, { recursive: true })
      dataDir = d
      settingsPath = path.join(d, 'settings.json')
      jobsPath = path.join(d, 'jobs.json')
      return dataDir
    } catch (e) {
      log(`data dir ${b} unavailable: ${e.message}`)
    }
  }
  throw new Error('Cannot create plugin data directory')
}

function toBool(v) {
  if (typeof v === 'boolean') return v
  return String(v || '').toLowerCase() === 'true'
}

function normalizeSettings(raw) {
  const o = Object.assign({}, DEFAULTS)
  if (!raw || typeof raw !== 'object') return o
  for (const k of SETTINGS_KEYS) {
    if (raw[k] === undefined || raw[k] === null) continue
    if (BOOL_KEYS.includes(k)) o[k] = toBool(raw[k])
    else o[k] = String(raw[k]).trim()
  }
  if (!['source', 'custom'].includes(o.outputMode)) o.outputMode = 'source'
  if (o.concurrency !== 'auto') {
    const n = /^\d+$/.test(o.concurrency) ? parseInt(o.concurrency, 10) : NaN
    o.concurrency = (Number.isFinite(n) && n >= 1 && n <= deviceMax()) ? String(n) : 'auto'
  }
  if (!['_1', '_compressed', '_converted'].includes(o.outputSuffix)) o.outputSuffix = '_1'
  return o
}

// 当前设备可用的最大并发：逻辑核心数，同时按内存给每个并发任务预留 1.5GB
function deviceMax() {
  let cores = 1
  try {
    cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus().length || 1)
  } catch {}
  cores = Math.max(1, Number(cores) || 1)
  const memGB = os.totalmem() / (1024 * 1024 * 1024)
  const memCap = Math.max(1, Math.floor(memGB / 1.5))
  return Math.max(1, Math.min(cores, memCap, 64))
}

function initConfig(cfg) {
  hostConfig = normalizeSettings(cfg || {})
  loadPanelSettings()
}

function loadPanelSettings() {
  ensureDataDir()
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    panelSettings = normalizeSettings(raw && raw.values)
  } catch {
    panelSettings = {}
  }
}

function getSettings() {
  // 宿主配置作为基线，面板保存项优先
  const merged = Object.assign({}, hostConfig, panelSettings)
  return normalizeSettings(merged)
}

function saveSettings(values) {
  ensureDataDir()
  const next = getSettings()
  for (const k of SETTINGS_KEYS) {
    if (values && values[k] !== undefined && values[k] !== null) {
      next[k] = BOOL_KEYS.includes(k) ? toBool(values[k]) : String(values[k]).trim()
    }
  }
  const normalized = normalizeSettings(next)
  // 仅持久化与宿主基线不同或宿主未设置的项
  const patch = {}
  for (const k of SETTINGS_KEYS) {
    if (normalized[k] !== hostConfig[k]) patch[k] = normalized[k]
  }
  panelSettings = normalizeSettings(patch)
  const tmp = settingsPath + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, values: panelSettings }, null, 2), 'utf8')
  fs.renameSync(tmp, settingsPath)
  return getSettings()
}

function loadJobs() {
  ensureDataDir()
  try {
    const raw = JSON.parse(fs.readFileSync(jobsPath, 'utf8'))
    return Array.isArray(raw && raw.jobs) ? raw.jobs : []
  } catch {
    return []
  }
}

function saveJobs(jobs) {
  ensureDataDir()
  const tmp = jobsPath + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, jobs }, null, 2), 'utf8')
  fs.renameSync(tmp, jobsPath)
}

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(6).toString('hex')
}

function formatBytes(n) {
  const v = Number(n) || 0
  if (v < 1024) return `${v} B`
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`
  if (v < 1073741824) return `${(v / 1048576).toFixed(1)} MB`
  return `${(v / 1073741824).toFixed(2)} GB`
}

function cleanFileName(name) {
  return String(name || '')
    .replace(/[<>:"\\|?*\x00-\x1f]/g, '_')
    .replace(/^\.+/, '_')
    .replace(/\.+$/, '_')
    .slice(0, 180) || 'output'
}

function platformKey() {
  const p = process.platform
  const a = process.arch
  if (p === 'win32' && a === 'x64') return 'windows-x64'
  if (p === 'darwin' && (a === 'arm64' || a === 'x64')) return `darwin-${a}`
  if (p === 'linux' && (a === 'x64' || a === 'arm64')) return `linux-${a}`
  return `${p}-${a}`
}

module.exports = {
  SETTINGS_KEYS, DEFAULTS, setLang, isEn,
  ensureDataDir, initConfig, getSettings, saveSettings, loadJobs, saveJobs,
  log, uid, formatBytes, cleanFileName, platformKey, toBool, deviceMax
}
