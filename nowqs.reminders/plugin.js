// nowqs.reminders — 提醒 sidecar（NDJSON RPC，apiVersion 1）
// 数据：<用户配置目录>/NowQsVRMCompanion/plugin-data/nowqs.reminders/reminders.json
// 迁移：首次无 reminders.json 时读取旧版合并数据 plugin-data/nowqs.notes/data.json 中的 reminders，写入 reminders.json；旧 data.json 保留不动。
// （配置目录随宿主 os.UserConfigDir()：Win %APPDATA% / mac ~/Library/Application Support / Linux XDG_CONFIG_HOME||~/.config）
// 提醒到点经宿主 notify 推送（toast + 对话 + 可选朗读）；keepAlive 保证进程不被空闲回收。
const readline = require('readline')
const fs = require('fs')
const path = require('path')
const os = require('os')

const CONFIG_BASE = process.env.APPDATA ||
  (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'))
const DATA_DIR = path.join(
  CONFIG_BASE,
  'NowQsVRMCompanion', 'plugin-data', 'nowqs.reminders',
)
const DATA_FILE = path.join(DATA_DIR, 'reminders.json')
const LEGACY_FILE = path.join(
  CONFIG_BASE,
  'NowQsVRMCompanion', 'plugin-data', 'nowqs.notes', 'data.json',
)

let config = {}
// i18n（中/英）：language 由 initialize 下发，ui.language-changed 事件活刷新
let LANG = 'zh'
const m = (zh, en) => (LANG === 'en' ? en : zh)
let state = { seq: 1, reminders: [], prefs: { panelTopmost: false, opacity: {}, size: {} } }
let outSeq = 1
let timer = null

const rl = readline.createInterface({ input: process.stdin, terminal: false })

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }
function log(msg) { process.stderr.write(`[nowqs.reminders] ${msg}\n`) }

function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))
    return v && typeof v === 'object' ? v : null
  } catch { return null }
}

function pickPrefs(raw, ids) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const out = { panelTopmost: !!src.panelTopmost, opacity: {}, size: {} }
  if (src.opacity && typeof src.opacity === 'object') {
    for (const [id, v] of Object.entries(src.opacity)) {
      const n = Math.round(Number(v))
      if (ids.has(id) && Number.isFinite(n)) out.opacity[id] = Math.min(100, Math.max(20, n))
    }
  }
  if (src.size && typeof src.size === 'object') {
    for (const [id, wh] of Object.entries(src.size)) {
      if (!ids.has(id) || !Array.isArray(wh) || wh.length !== 2) continue
      const w = Math.round(Number(wh[0]))
      const h = Math.round(Number(wh[1]))
      if (Number.isFinite(w) && Number.isFinite(h)) out.size[id] = [Math.min(1600, Math.max(260, w)), Math.min(1200, Math.max(260, h))]
    }
  }
  return out
}

function normalize(s) {
  const reminders = Array.isArray(s.reminders) ? s.reminders : []
  const ids = new Set(reminders.map((r) => r.id))
  let maxN = 0
  for (const id of ids) {
    const mm = /^r(\d+)$/.exec(String(id || ''))
    if (mm) maxN = Math.max(maxN, Number(mm[1]))
  }
  const seq = Math.max(Number(s.seq) || 1, maxN + 1)
  return {
    seq,
    reminders,
    prefs: pickPrefs(s.prefs, ids),
  }
}

function load() {
  let s = readJson(DATA_FILE)
  let migrated = false
  if (!s) {
    const legacy = readJson(LEGACY_FILE)
    if (legacy) {
      s = { seq: legacy.seq, reminders: legacy.reminders, prefs: legacy.prefs }
      migrated = true
    }
  }
  if (!s) return
  state = normalize(s)
  if (migrated) save()
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const tmp = DATA_FILE + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, DATA_FILE)
}

function nid(prefix) { return prefix + state.seq++ }
function now() { return Date.now() }
function pad(n) { return String(n).padStart(2, '0') }
function fmt(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// at 支持：+Ns/+Nm/+Nh、HH:mm（今天，已过则明天）、YYYY-MM-DD[ T]HH:mm、YYYY-MM-DD（默认 09:00）
function parseAt(s) {
  if (typeof s !== 'string' || !s.trim()) return null
  const t = s.trim()
  let m = t.match(/^\+(\d+)([smh])$/i)
  if (m) {
    const mult = { s: 1000, m: 60000, h: 3600000 }[m[2].toLowerCase()]
    return now() + Number(m[1]) * mult
  }
  m = t.match(/^(\d{1,2}):(\d{2})$/)
  if (m) {
    const d = new Date()
    d.setHours(Number(m[1]), Number(m[2]), 0, 0)
    if (d.getTime() <= now()) d.setDate(d.getDate() + 1)
    return d.getTime()
  }
  m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] ? Number(m[4]) : 9, m[5] ? Number(m[5]) : 0, 0, 0)
    return d.getTime()
  }
  return null
}

function parseArgs(text) {
  const t = String(text || '').trim()
  if (!t) return {}
  try {
    const v = JSON.parse(t)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch { /* 纯文本回退 */ }
  return { _raw: t }
}

function find(list, id) { return list.find((x) => x.id === id) }

// ---------- 命令 ----------

const handlers = {
  remind_add(a) {
    const text = String(a.text ?? a._raw ?? '').trim()
    if (!text) throw new Error(m('缺少内容：{"text":"提醒内容","at":"时间"}', 'Missing content: {"text":"reminder text","at":"time"}'))
    const at = parseAt(a.at)
    if (at == null) throw new Error(m('时间无效：支持 YYYY-MM-DD HH:mm / HH:mm / +10m / +2h', 'Invalid time: use YYYY-MM-DD HH:mm / HH:mm / +10m / +2h'))
    if (at <= now()) throw new Error(m('时间已过，请设置未来时间', 'Time is in the past; pick a future time'))
    const r = { id: nid('r'), text, at, firedAt: null, createdAt: now() }
    state.reminders.unshift(r)
    save()
    return m(`已创建提醒 ${r.id}：${fmt(at)} ${text}`, `Created reminder ${r.id}: ${fmt(at)} ${text}`)
  },
  remind_list() {
    if (!state.reminders.length) return m('暂无提醒', 'No reminders yet')
    const list = [...state.reminders].sort((x, y) => x.at - y.at)
    return m(`提醒 ${list.length} 条：\n`, `${list.length} reminder(s):\n`) + list.map((r) => `${r.id} | ${fmt(r.at)} | ${r.text} | ${r.firedAt ? m('已提醒', 'fired') : m('待触发', 'pending')}`).join('\n')
  },
  remind_update(a) {
    const r = find(state.reminders, String(a.id || ''))
    if (!r) throw new Error(m(`提醒不存在：${a.id}`, `Reminder not found: ${a.id}`))
    if (a.text !== undefined) r.text = String(a.text).trim() || r.text
    if (a.at !== undefined) {
      const at = parseAt(a.at)
      if (at == null) throw new Error(m('时间无效：支持 YYYY-MM-DD HH:mm / HH:mm / +10m / +2h', 'Invalid time: use YYYY-MM-DD HH:mm / HH:mm / +10m / +2h'))
      if (at <= now()) throw new Error(m('时间已过，请设置未来时间', 'Time is in the past; pick a future time'))
      r.at = at
      r.firedAt = null // 改时间后重新待触发
    }
    save()
    return m(`已更新提醒 ${r.id}：${fmt(r.at)} ${r.text}`, `Updated reminder ${r.id}: ${fmt(r.at)} ${r.text}`)
  },
  remind_delete(a) {
    const id = String(a.id || a._raw || '')
    const i = state.reminders.findIndex((x) => x.id === id)
    if (i < 0) throw new Error(m(`提醒不存在：${id}`, `Reminder not found: ${id}`))
    const [r] = state.reminders.splice(i, 1)
    if (state.prefs.opacity) delete state.prefs.opacity[r.id]
    if (state.prefs.size) delete state.prefs.size[r.id]
    save()
    return m(`已删除提醒 ${r.id}：${r.text}`, `Deleted reminder ${r.id}: ${r.text}`)
  },

  // 面板偏好（置顶、提醒弹窗可见度/尺寸等），面板 UI 使用；随 remind_board 下发
  remind_prefs_set(a) {
    if (a.panelTopmost !== undefined) state.prefs.panelTopmost = !!a.panelTopmost
    if (a.opacity && typeof a.opacity === 'object') {
      if (!state.prefs.opacity) state.prefs.opacity = {}
      for (const [id, v] of Object.entries(a.opacity)) {
        const n = Math.round(Number(v))
        if (!id || !Number.isFinite(n)) continue
        state.prefs.opacity[id] = Math.min(100, Math.max(20, n))
      }
    }
    if (a.size && typeof a.size === 'object') {
      if (!state.prefs.size) state.prefs.size = {}
      for (const [id, wh] of Object.entries(a.size)) {
        if (!id || !Array.isArray(wh) || wh.length !== 2) continue
        const w = Math.round(Number(wh[0]))
        const h = Math.round(Number(wh[1]))
        if (!Number.isFinite(w) || !Number.isFinite(h)) continue
        state.prefs.size[id] = [Math.min(1600, Math.max(260, w)), Math.min(1200, Math.max(260, h))]
      }
    }
    save()
    return m(`已保存面板偏好：置顶 ${state.prefs.panelTopmost ? '开' : '关'}`, `Panel preferences saved: topmost ${state.prefs.panelTopmost ? 'on' : 'off'}`)
  },

  remind_board() { return JSON.stringify(state) },
}

// ---------- 提醒触发 ----------

function tick() {
  const due = state.reminders.filter((r) => !r.firedAt && r.at <= now())
  if (!due.length) return
  for (const r of due) {
    r.firedAt = now()
    send({
      id: outSeq++,
      method: 'notify',
      params: { text: m(`⏰ 提醒：${r.text}`, `⏰ Reminder: ${r.text}`), speak: config.speakReminders !== 'false', chat: true },
    })
  }
  save()
}

// ---------- RPC ----------

rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (!msg || typeof msg.id !== 'number' || !msg.method) return

  if (msg.method === 'initialize') {
    config = (msg.params && msg.params.config) || {}
    LANG = msg.params && msg.params.language === 'en' ? 'en' : 'zh'
    load()
    if (!timer) timer = setInterval(tick, 10000)
    send({ id: msg.id, result: { ok: true } })
    tick()
    return
  }

  if (msg.method === 'command.invoke') {
    const name = msg.params && msg.params.name
    const text = (msg.params && msg.params.args && msg.params.args.text) || ''
    const fn = handlers[name]
    if (!fn) { send({ id: msg.id, error: m(`未知命令：${name}`, `Unknown command: ${name}`) }); return }
    try {
      send({ id: msg.id, result: { text: String(fn(parseArgs(text))), speak: false } })
    } catch (e) {
      send({ id: msg.id, error: String(e && e.message ? e.message : e) })
    }
    return
  }

  if (msg.method === 'event') {
    const eventName = msg.params && msg.params.name
    const payload = (msg.params && msg.params.payload) || {}
    if (eventName === 'ui.language-changed') LANG = payload.language === 'en' ? 'en' : 'zh'
    if (eventName === 'app.startup') { load(); tick() }
    send({ id: msg.id, result: { ok: true } })
    return
  }

  send({ id: msg.id, error: m(`未知方法：${msg.method}`, `Unknown method: ${msg.method}`) })
})

process.on('SIGTERM', () => process.exit(0))
process.on('disconnect', () => process.exit(0))
