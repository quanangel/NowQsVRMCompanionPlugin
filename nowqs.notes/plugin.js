// nowqs.notes — 便签 sidecar（NDJSON RPC，apiVersion 1）
// 数据：<用户配置目录>/NowQsVRMCompanion/plugin-data/nowqs.notes/notes.json
// 迁移：首次无 notes.json 时读取旧版合并数据 data.json 中的 notes，写入 notes.json；旧 data.json 保留不动。
// （配置目录随宿主 os.UserConfigDir()：Win %APPDATA% / mac ~/Library/Application Support / Linux XDG_CONFIG_HOME||~/.config）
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
  'NowQsVRMCompanion', 'plugin-data', 'nowqs.notes',
)
const DATA_FILE = path.join(DATA_DIR, 'notes.json')
const LEGACY_FILE = path.join(DATA_DIR, 'data.json')

// i18n（中/英）：language 由 initialize 下发，ui.language-changed 事件活刷新
let LANG = 'zh'
const m = (zh, en) => (LANG === 'en' ? en : zh)
let state = { seq: 1, notes: [], prefs: { panelTopmost: false, opacity: {}, size: {} } }
let outSeq = 1

const rl = readline.createInterface({ input: process.stdin, terminal: false })

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }
function log(msg) { process.stderr.write(`[nowqs.notes] ${msg}\n`) }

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
  const notes = Array.isArray(s.notes) ? s.notes : []
  const ids = new Set(notes.map((n) => n.id))
  let maxN = 0
  for (const id of ids) {
    const mm = /^n(\d+)$/.exec(String(id || ''))
    if (mm) maxN = Math.max(maxN, Number(mm[1]))
  }
  const seq = Math.max(Number(s.seq) || 1, maxN + 1)
  return {
    seq,
    notes,
    prefs: pickPrefs(s.prefs, ids),
  }
}

function load() {
  let s = readJson(DATA_FILE)
  let migrated = false
  if (!s) {
    const legacy = readJson(LEGACY_FILE)
    if (legacy) { s = legacy; migrated = true }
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
function excerpt(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

// ---------- 命令 ----------

const handlers = {
  note_add(a) {
    const body = String(a.body ?? a._raw ?? '').trim()
    if (!body) throw new Error(m('缺少正文：{"body":"Markdown 正文"}', 'Missing body: {"body":"Markdown text"}'))
    const title = String(a.title || '').trim() || excerpt(body.replace(/[#>*`-]/g, ''), 20) || m('未命名便签', 'Untitled note')
    const n = { id: nid('n'), title, body, createdAt: now(), updatedAt: now() }
    state.notes.unshift(n)
    save()
    return m(`已创建便签 ${n.id}《${title}》`, `Created note ${n.id} "${title}"`)
  },
  note_list(a) {
    const q = String(a.query || a._raw || '').trim().toLowerCase()
    const list = state.notes.filter((n) => !q || (n.title + n.body).toLowerCase().includes(q))
    if (!list.length) return q ? m(`没有匹配「${q}」的便签`, `No notes matching "${q}"`) : m('暂无便签', 'No notes yet')
    return m(`便签 ${list.length} 条：\n`, `${list.length} note(s):\n`) + list.map((n) => `${n.id} | ${n.title} | ${fmt(n.updatedAt)} | ${excerpt(n.body, 30)}`).join('\n')
  },
  note_get(a) {
    const n = find(state.notes, String(a.id || a._raw || ''))
    if (!n) throw new Error(m(`便签不存在：${a.id || a._raw}`, `Note not found: ${a.id || a._raw}`))
    return `# ${n.title}\n\n${n.body}`
  },
  note_update(a) {
    const n = find(state.notes, String(a.id || ''))
    if (!n) throw new Error(m(`便签不存在：${a.id}`, `Note not found: ${a.id}`))
    if (a.title !== undefined) n.title = String(a.title).trim() || n.title
    if (a.body !== undefined) n.body = String(a.body)
    n.updatedAt = now()
    save()
    return m(`已更新便签 ${n.id}《${n.title}》`, `Updated note ${n.id} "${n.title}"`)
  },
  note_delete(a) {
    const id = String(a.id || a._raw || '')
    const i = state.notes.findIndex((x) => x.id === id)
    if (i < 0) throw new Error(m(`便签不存在：${id}`, `Note not found: ${id}`))
    const [n] = state.notes.splice(i, 1)
    if (state.prefs.opacity) delete state.prefs.opacity[n.id]
    if (state.prefs.size) delete state.prefs.size[n.id]
    save()
    return m(`已删除便签 ${n.id}《${n.title}》`, `Deleted note ${n.id} "${n.title}"`)
  },

  // 面板偏好（置顶、便签弹窗可见度/尺寸等），面板 UI 使用；随 note_board 下发
  note_prefs_set(a) {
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

  note_board() { return JSON.stringify(state) },
}

// ---------- RPC ----------

rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (!msg || typeof msg.id !== 'number' || !msg.method) return

  if (msg.method === 'initialize') {
    LANG = msg.params && msg.params.language === 'en' ? 'en' : 'zh'
    load()
    send({ id: msg.id, result: { ok: true } })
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
    send({ id: msg.id, result: { ok: true } })
    return
  }

  send({ id: msg.id, error: m(`未知方法：${msg.method}`, `Unknown method: ${msg.method}`) })
})

process.on('SIGTERM', () => process.exit(0))
process.on('disconnect', () => process.exit(0))
