'use strict'
const fs = require('fs')
const readline = require('readline')
const path = require('path')
const local = require('./local')
const engine = require('./engine')
const probe = require('./probe')
const picker = require('./picker')
const jobs = require('./jobs')
const windowctl = require('./windowctl')

let LANG = 'zh'
const m = (zh, en) => (LANG === 'en' ? en : zh)
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')
const log = (msg) => process.stderr.write(`[videofactory] ${msg}\n`)

class PluginError extends Error {
  constructor(zh, en) {
    super(LANG === 'en' ? en : zh)
    this.zh = zh
    this.en = en
  }
  text() { return LANG === 'en' ? this.en : this.zh }
}

function extractArgs(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw)
      return p && typeof p === 'object' ? p : { text: raw }
    } catch { return { text: raw } }
  }
  if (typeof raw === 'object') {
    if (typeof raw.text === 'string') {
      try {
        const p = JSON.parse(raw.text)
        if (p && typeof p === 'object' && !Array.isArray(p)) return Object.assign({}, p, raw)
      } catch {}
    }
    return raw
  }
  return {}
}

async function engineStatus() {
  const settings = local.getSettings()
  const info = await engine.checkEngine(settings)
  let hw = { enabled: Boolean(settings.hwAccel), available: [] }
  if (hw.enabled && info.ok) hw = await engine.hwStatus(info.ffmpeg, true)
  return Object.assign({}, info, {
    installCommand: engine.specHint(local.platformKey()),
    platform: local.platformKey(),
    ready: info.ok,
    hw
  })
}

function toArray(v) {
  if (Array.isArray(v)) return v
  if (typeof v === 'string' && v.trim()) return [v.trim()]
  return []
}

// 宿主对单条命令有 30 秒硬超时且串行等待响应，因此原生文件选择、
// 首次下载引擎等长耗时操作必须立即返回，改为后台执行 + 轮询取结果。
let curAsync = null
let asyncSeq = 0
function asyncFile() { return path.join(local.ensureDataDir(), 'async.json') }
function writeAsync(obj) {
  const file = asyncFile()
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8')
  fs.renameSync(tmp, file)
}
function readAsync() {
  try { return JSON.parse(fs.readFileSync(asyncFile(), 'utf8')) } catch { return null }
}
function clearAsync() {
  try { fs.unlinkSync(asyncFile()) } catch {}
}
function startAsync(kind, worker) {
  if (curAsync) {
    return { ok: true, started: true, running: true, token: curAsync.token, kind: curAsync.kind }
  }
  clearAsync()
  const token = `${Date.now()}-${++asyncSeq}`
  curAsync = { token, kind }
  writeAsync({ token, kind, status: 'running', startedAt: Date.now() })
  Promise.resolve().then(worker).then(
    (result) => writeAsync({ token, kind, status: 'done', result, doneAt: Date.now() }),
    (err) => writeAsync({ token, kind, status: 'error', error: String(err && err.message ? err.message : err), doneAt: Date.now() })
  ).then(() => {
    if (curAsync && curAsync.token === token) curAsync = null
  })
  return { ok: true, started: true, token, kind }
}

async function dispatch(name, a) {
  const settings = local.getSettings()
  if (name === 'vc_ui_state') {
    return { ok: true, lang: LANG, engine: await engineStatus(), settings, jobs: jobs.list(), summary: jobs.summary(), async: readAsync() }
  }
  if (name === 'vc_ui_pick_files') {
    return startAsync('pick_files', () => picker.pickFiles().then((files) => ({ files })))
  }
  if (name === 'vc_ui_pick_folder') {
    const kind = a.kind === 'browse_out' ? 'browse_out' : 'pick_folder'
    return startAsync(kind, () => picker.pickFolder().then((folder) => ({ folder })))
  }
  if (name === 'vc_ui_async_ack') {
    const st = readAsync()
    if (st && st.token === a.token && st.status !== 'running') clearAsync()
    return { ok: true }
  }
  if (name === 'vc_ui_probe') {
    const paths = toArray(a.paths || a.path || a.files)
    const info = engine.resolveEngine(settings)
    const out = []
    for (const p of paths.slice(0, 100)) out.push(await probe.probeFile(p, info))
    return { ok: true, probes: out }
  }
  if (name === 'vc_ui_minimize') {
    const r = await windowctl.minimizePanel(['视频工厂', 'Video Factory'])
    return Object.assign({ ok: r.ok }, r)
  }
  if (name === 'vc_ui_engine_check') {
    return { ok: true, engine: await engineStatus() }
  }
  if (name === 'vc_ui_engine_install') {
    return startAsync('engine_install', async () => {
      const installed = await engine.installEngine(settings)
      let hw = { enabled: Boolean(settings.hwAccel), available: [] }
      if (hw.enabled && installed.ok) hw = await engine.hwStatus(installed.ffmpeg, true)
      return { engine: Object.assign({}, installed, { ready: installed.ok, installCommand: engine.specHint(local.platformKey()), hw }) }
    })
  }
  if (name === 'vc_ui_queue_add') {
    const paths = toArray(a.paths || a.path || a.files)
    const folder = a.folder || a.dir
    if (folder) return Object.assign({ ok: true }, await jobs.addFolder(folder, { plan: a.plan || 'auto', options: a.options, verifyQuality: a.verifyQuality }))
    if (!paths.length) throw new PluginError('请先选择文件或文件夹', 'Select files or a folder first')
    return Object.assign({ ok: true }, await jobs.addSources(paths, { plan: a.plan || 'auto', options: a.options, verifyQuality: a.verifyQuality }))
  }
  if (name === 'vc_ui_queue_remove') return Object.assign({ ok: true }, jobs.remove(a.id))
  if (name === 'vc_ui_queue_clear') return Object.assign({ ok: true }, jobs.clearDone(Boolean(a.all)))
  if (name === 'vc_ui_start') {
    if (settings.outputMode === 'custom' && !settings.outputDir) {
      throw new PluginError('请在设置中指定输出目录，或切换为「来源文件目录」', 'Set a custom output folder in Settings, or switch to "Source folder"')
    }
    const st = engine.resolveEngine(settings)
    if (!st.ok) throw new PluginError('FFmpeg 引擎未就绪，请先在设置中检测或下载引擎', 'FFmpeg is not ready; check or install the engine in Settings')
    if (settings.hwAccel) await engine.hwStatus(st.ffmpeg, true)
    return Object.assign({ ok: true, engine: st }, jobs.start())
  }
  if (name === 'vc_ui_cancel') {
    if (a.id) return jobs.cancelOne(a.id)
    return Object.assign({ ok: true }, jobs.cancelAll())
  }
  if (name === 'vc_ui_pause') {
    if (a.id) return jobs.pauseOne(a.id)
    let n = 0
    for (const j of jobs.list()) if (j.status === 'wait' || j.status === 'run') { await jobs.pauseOne(j.id); n++ }
    return { ok: true, paused: n }
  }
  if (name === 'vc_ui_resume') {
    if (a.id) return jobs.resumeOne(a.id)
    let n = 0
    for (const j of jobs.list()) if (j.status === 'pause') { jobs.resumeOne(j.id); n++ }
    return { ok: true, resumed: n }
  }
  if (name === 'vc_ui_queue_apply') {
    const payload = { plan: a.plan || 'auto', options: a.options, verifyQuality: a.verifyQuality }
    if (a.id) return jobs.applyPlan(a.id, payload)
    const out = []
    for (const j of jobs.list()) {
      if (j.status === 'wait' || j.status === 'pause' || j.status === 'cancel') out.push(jobs.applyPlan(j.id, payload))
    }
    return { ok: true, updated: out.filter((x) => x.ok).length }
  }
  if (name === 'vc_ui_retry') return jobs.retry(a.id, { lowerCrf: Boolean(a.lowerCrf) })
  if (name === 'vc_ui_progress') return { ok: true, jobs: jobs.list(), summary: jobs.summary(), async: readAsync() }
  if (name === 'vc_ui_settings_get') return { ok: true, settings }
  if (name === 'vc_ui_settings_save') return { ok: true, settings: local.saveSettings(a) }
  if (name === 'vc_ui_open_folder') {
    let dir = a.dir || (settings.outputMode === 'custom' ? settings.outputDir : '')
    if (!dir) {
      const last = jobs.list().slice(-1)[0]
      if (last && last.target) dir = path.dirname(last.target)
    }
    if (!dir) throw new PluginError('请先设置输出目录或添加任务', 'Set an output folder or add a job first')
    const ok = engine.openFolder(dir)
    return { ok, dir }
  }
  if (name === 'vc_status') {
    const e = await engineStatus()
    const s = jobs.summary()
    const hw = e.hw || { enabled: false, available: [] }
    const hwNames = (hw.available || []).map((f) => f.label).join(LANG === 'en' ? ', ' : '、')
    const hwLine = !hw.enabled
      ? m('硬件加速：关闭（纯 CPU 软件编码）', 'Hardware acceleration: off (CPU software encoding)')
      : (hwNames
        ? m(`硬件加速：开启（${hwNames}，编码失败自动回退软件编码）`, `Hardware acceleration: on (${hwNames}; falls back to software on failure)`)
        : m('硬件加速：已开启，但未检测到可用的硬件编码器（将回退软件编码）', 'Hardware acceleration: on, but no usable hardware encoder detected (software fallback)'))
    const lines = [
      m(`引擎：${e.ok ? '已就绪 ' + (e.version || '') : '未就绪'}（${e.source}，${e.platform}）`, `Engine: ${e.ok ? 'ready ' + (e.version || '') : 'not ready'} (${e.source}, ${e.platform})`),
      m(`队列：共 ${s.total} 项，等待 ${s.counts.wait || 0} / 运行 ${s.counts.run || 0} / 完成 ${s.counts.done || 0} / 失败 ${s.counts.fail || 0}`, `Queue: ${s.total} total, ${s.counts.wait || 0} queued / ${s.counts.run || 0} running / ${s.counts.done || 0} done / ${s.counts.fail || 0} failed`),
      m(`并发：${s.capacity.mode === 'auto' ? '自动（建议 ' + s.capacity.recommended + ' / 最高 ' + s.capacity.deviceMax + '）' : '手动 ' + s.capacity.recommended + ' / 最高 ' + s.capacity.deviceMax}（本机 ${s.capacity.cores} 线程）`, `Concurrency: ${s.capacity.mode === 'auto' ? 'auto (suggested ' + s.capacity.recommended + ' / max ' + s.capacity.deviceMax + ')' : 'manual ' + s.capacity.recommended + ' / max ' + s.capacity.deviceMax} (${s.capacity.cores} threads)`),
      hwLine,
    ]
    if (!e.ok) lines.push(m(`离线安装命令：${e.installCommand}`, `Offline install: ${e.installCommand}`))
    return { text: lines.join('\n'), speak: false }
  }
  if (name === 'vc_queue') {
    const list = jobs.list()
    if (!list.length) return { text: m('队列为空，点击面板「添加文件」或「添加文件夹」开始。', 'Queue is empty; click "Add files" or "Add folder" in the panel.'), speak: false }
    const lines = list.slice(0, 15).map((j, i) => `${i + 1}. ${j.name} [${j.status} ${Math.round(j.progress)}%] -> ${j.target}`)
    return { text: lines.join('\n'), speak: false }
  }
  if (name === 'vc_start') {
    const st = engine.resolveEngine(settings)
    if (!st.ok) return { text: m('FFmpeg 未就绪，请先在设置中检测或下载引擎。', 'FFmpeg is not ready; check or install it in Settings.'), speak: false }
    if (settings.hwAccel) await engine.hwStatus(st.ffmpeg, true)
    const r = jobs.start()
    return { text: m(`已启动调度，当前运行 ${r.running} 项。`, `Scheduler started, ${r.running} running.`), speak: false }
  }
  if (name === 'vc_cancel') {
    const r = jobs.cancelAll()
    return { text: m(`已取消 ${r.cancelled} 项任务。`, `Cancelled ${r.cancelled} job(s).`), speak: false }
  }
  if (name === 'vc_compress') {
    const dir = (a.text || a.dir || a.folder || '').trim()
    if (!dir) return { text: m('用法：/vc_compress <目录>', 'Usage: /vc_compress <folder>'), speak: false }
    const r = await jobs.addFolder(dir, { plan: 'auto' })
    const eng = engine.resolveEngine(settings)
    if (eng.ok && settings.hwAccel) await engine.hwStatus(eng.ffmpeg, true)
    const s = jobs.start()
    return {
      text: m(`扫描到 ${r.scanned} 个视频，已按推荐档位加入 ${r.added.length} 项并开始转换（运行中 ${s.running}）。`,
        `Scanned ${r.scanned} videos, queued ${r.added.length} with recommended presets and started (${s.running} running).`),
      speak: false
    }
  }
  throw new PluginError(m(`未知命令：${name}`, `Unknown command: ${name}`))
}

async function handleCommand(name, args) {
  const result = await dispatch(name, args)
  if (String(name || '').startsWith('vc_ui_')) return { text: JSON.stringify(result), speak: false }
  return result
}

const rl = readline.createInterface({ input: process.stdin, terminal: false })
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (!msg || typeof msg.id !== 'number') return
  Promise.resolve().then(async () => {
    if (msg.method === 'initialize') {
      const p = msg.params || {}
      LANG = p.language === 'en' ? 'en' : 'zh'
      local.setLang(LANG)
      local.initConfig(p.config || {})
      jobs.init()
      clearAsync()
      log(`initialized, lang=${LANG}, platform=${local.platformKey()}, ffmpeg=${engine.resolveEngine().source}`)
      return { ok: true }
    }
    if (msg.method === 'command.invoke') {
      const p = msg.params || {}
      return handleCommand(p.name, extractArgs(p.args))
    }
    if (msg.method === 'event') {
      const p = msg.params || {}
      if (p.name === 'ui.language-changed') {
        LANG = (p.payload && p.payload.language) === 'en' ? 'en' : 'zh'
        local.setLang(LANG)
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
  jobs.shutdown()
  process.exit(0)
}
rl.on('close', cleanup)
process.on('SIGTERM', cleanup)
process.on('disconnect', cleanup)
