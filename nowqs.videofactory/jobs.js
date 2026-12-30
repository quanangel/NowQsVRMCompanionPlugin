'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const local = require('./local')
const engine = require('./engine')
const probe = require('./probe')
const quality = require('./quality')
const scanner = require('./scanner')

let jobs = []
let procs = new Map()      // jobId -> child process
let scheduling = false
let started = false

function m(zh, en) { return local.isEn() ? en : zh }

function safeRemovePart(file) {
  if (!file) return
  const attempt = (n) => {
    try { fs.unlinkSync(file); return } catch {}
    if (n > 0) setTimeout(() => attempt(n - 1), 200)
  }
  attempt(15)
}

function init() {
  if (started) return
  started = true
  jobs = local.loadJobs().map((j) => {
    if (j.status === 'run') {
      j.status = 'wait'
      j.progress = 0
    }
    return j
  })
  // 清理上次异常退出留下的临时输出
  for (const j of jobs) {
    if (j.target) safeRemovePart(j.part || engine.partPath(j.target, j.id))
  }
  persist()
}

function persist() {
  try {
    local.saveJobs(jobs.map((j) => {
      const { pid, ...rest } = j
      return rest
    }))
  } catch (e) { local.log(`save jobs failed: ${e.message}`) }
}

function existsCaseInsensitive(p) {
  try { fs.accessSync(p, fs.constants.F_OK); return true } catch { return false }
}

function sourceKey(src, plan, options) {
  return path.resolve(src).toLowerCase() + '|' + plan + '|' + targetExt(plan, options)
}

function targetExt(plan, options) {
  const o = options || {}
  if (plan === 'audio') {
    const k = engine.AUDIO_CODECS[o.audioCodec] ? o.audioCodec : 'mp3'
    return '.' + (engine.AUDIO_CODECS[k].ext || 'mp3')
  }
  if (plan === 'remux' || plan === 'crf0' || plan === 'visual') return '.mp4'
  const c = engine.CONTAINERS[o.container] ? o.container : 'mp4'
  return '.' + engine.CONTAINERS[c].ext
}

function allocateTarget(src, plan, options, settings, excludeId) {
  const cfg = settings || local.getSettings()
  const ext = targetExt(plan, options)
  const base = local.cleanFileName(path.basename(src, path.extname(src)))
  const outDir = cfg.outputMode === 'custom' && cfg.outputDir
    ? path.resolve(cfg.outputDir)
    : path.dirname(path.resolve(src))
  try { fs.mkdirSync(outDir, { recursive: true }) } catch (e) {
    throw new Error(m(`无法创建输出目录：${outDir}（${e.message}）`, `Cannot create output folder: ${outDir} (${e.message})`))
  }
  const used = new Set(jobs.filter((j) => j.id !== excludeId && j.target)
    .map((j) => path.resolve(j.target).toLowerCase()))
  const suffix = ['_1', '_compressed', '_converted'].includes(cfg.outputSuffix) ? cfg.outputSuffix : '_1'
  const candidates = []
  candidates.push(path.join(outDir, base + ext))
  const stem = suffix === '_1' ? base : base + suffix
  candidates.push(path.join(outDir, suffix === '_1' ? `${base}_1${ext}` : `${stem}${ext}`))
  for (let i = 2; i <= 999; i++) candidates.push(path.join(outDir, `${stem}_${i}${ext}`))
  for (const c of candidates) {
    const abs = path.resolve(c)
    if (path.dirname(abs).toLowerCase() !== outDir.toLowerCase()) continue
    if (used.has(abs.toLowerCase())) continue
    if (existsCaseInsensitive(abs)) continue
    if (abs.toLowerCase() === path.resolve(src).toLowerCase()) continue
    return abs
  }
  throw new Error(m('找不到可用的不冲突输出文件名', 'No non-conflicting output name available'))
}

function pickPlan(info, requestedPlan) {
  if (requestedPlan && requestedPlan !== 'auto') return requestedPlan
  return (info && info.recommendation) || 'visual'
}

function defaultOptions(plan) {
  if (plan === 'remux' || plan === 'crf0' || plan === 'visual') return { visualCrf: '18', verifyQuality: false }
  if (plan === 'audio') return { audioCodec: 'mp3' }
  return { container: 'mp4', codec: 'libx264', resolution: '', crf: '23', audio: 'copy' }
}

async function addSources(paths, opts = {}) {
  init()
  const cfg = local.getSettings()
  const engineInfo = engine.resolveEngine(cfg)
  const list = Array.isArray(paths) ? paths : []
  const existing = new Set(jobs.map((j) => sourceKey(j.src, j.plan, j.options)))
  const seen = new Set()
  const added = []
  const skipped = []
  const unique = []
  for (const raw of list) {
    const src = path.resolve(String(raw || ''))
    if (seen.has(src.toLowerCase())) { skipped.push(path.basename(src)); continue }
    seen.add(src.toLowerCase())
    if (!scanner.isVideo(src)) { skipped.push(path.basename(src)); continue }
    unique.push(src)
  }
  // 并发探测元数据，避免批量添加/大文件夹时串行调用 ffprobe 过慢甚至触发宿主 30 秒超时
  const infos = new Map()
  let cursor = 0
  const worker = async () => {
    for (;;) {
      const i = cursor++
      if (i >= unique.length) return
      const src = unique[i]
      let info
      try { info = await probe.probeFile(src, engineInfo) } catch { info = { recommendation: 'visual' } }
      infos.set(src, info)
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, unique.length) }, () => worker()))
  for (const src of unique) {
    const info = infos.get(src) || { recommendation: 'visual' }
    const plan = pickPlan(info, opts.plan)
    const options = Object.assign(defaultOptions(plan), { verifyQuality: Boolean(cfg.verifyQuality) }, opts.options || {})
    if (opts.verifyQuality !== undefined) options.verifyQuality = Boolean(opts.verifyQuality)
    const key = sourceKey(src, plan, options)
    if (existing.has(key)) { skipped.push(path.basename(src)); continue }
    let target
    try { target = allocateTarget(src, plan, options, cfg) } catch (e) {
      skipped.push(`${path.basename(src)}: ${e.message}`)
      continue
    }
    const id = local.uid('job')
    const job = {
      id,
      part: engine.partPath(target, id),
      src,
      name: path.basename(src),
      size: info.size || 0,
      plan,
      options,
      outputMode: cfg.outputMode,
      outputDir: cfg.outputDir,
      target,
      probe: info,
      status: 'wait',
      progress: 0,
      speed: 0,
      eta: 0,
      savedPct: null,
      ssim: null,
      psnr: null,
      qualityText: '',
      qualityFallback: false,
      hw: '',
      hwFallback: false,
      error: '',
      createdAt: Date.now()
    }
    jobs.push(job)
    existing.add(key)
    added.push(job)
  }
  persist()
  return { added: added.map(publicJob), skipped }
}

async function addFolder(dir, opts = {}) {
  const res = scanner.scanDir(dir, { maxDepth: opts.maxDepth || scanner.MAX_DEPTH })
  const out = await addSources(res.files.map((f) => f.path), opts)
  out.root = res.root
  out.scanned = res.files.length
  out.truncated = res.truncated
  return out
}

function publicJob(j) {
  return {
    id: j.id, name: j.name, src: j.src, target: j.target, size: j.size,
    plan: j.plan, options: j.options, probe: j.probe,
    status: j.status, progress: j.progress, speed: j.speed, eta: j.eta || 0,
    savedPct: j.savedPct, ssim: j.ssim, psnr: j.psnr,
    qualityText: j.qualityText || '', qualityFallback: Boolean(j.qualityFallback),
    hw: j.hw || '', hwFallback: Boolean(j.hwFallback),
    error: j.error || '', createdAt: j.createdAt
  }
}

function list() { init(); return jobs.map(publicJob) }

function costOf(j) {
  if (j.plan === 'remux') return 0.25
  if (j.plan === 'audio') return 0.5
  if (j.plan === 'crf0') return 1.5
  if (j.plan === 'visual') return 2.0
  const codec = j.options && j.options.codec
  if (codec === 'libx265') return 2.0
  if (codec === 'libvpx-vp9') return 2.5
  return 1.0
}

function capacity(settings) {
  const cfg = settings || local.getSettings()
  const deviceMax = local.deviceMax()
  const cores = Math.max(1, (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length) || 1)
  if (cfg.concurrency !== 'auto') {
    const n = Math.min(deviceMax, Math.max(1, parseInt(cfg.concurrency, 10) || 1))
    return { maxCount: n, costBudget: Infinity, mode: 'manual', recommended: n, deviceMax, cores }
  }
  // 自动：预算按本机逻辑核心数计，重型编码（视觉无损/CRF0）各占约 2 份，轻任务（重封装/提取音频）占得少可更多并行
  return {
    maxCount: deviceMax,
    costBudget: Math.max(1, cores),
    mode: 'auto',
    recommended: Math.max(1, Math.min(deviceMax, Math.round(cores / 2))),
    deviceMax,
    cores
  }
}

function start() {
  init()
  schedule()
  return { started: true, running: procs.size, capacity: capacity() }
}

function schedule() {
  if (scheduling) return
  scheduling = true
  try {
    const cfg = local.getSettings()
    const engineInfo = engine.resolveEngine(cfg)
    if (!engineInfo.ok) return
    const cap = capacity(cfg)
    const hwInfo = engine.hwInfoSync(engineInfo.ffmpeg, cfg.hwAccel)
    const HW_ACTIVE_MAX = 4 // 同时运行的硬件编码任务上限，避免显卡编码会话数超限或 GPU 过载
    const pick = () => {
      const active = jobs.filter((j) => j.status === 'run')
      const activeCost = active.reduce((s, j) => s + costOf(j), 0)
      if (active.length >= cap.maxCount) return null
      const activeHw = active.filter((j) => j.hw).length
      return jobs.find((j) => {
        if (j.status !== 'wait') return false
        if (activeCost + costOf(j) > cap.costBudget) return false
        if (activeHw >= HW_ACTIVE_MAX && engine.pickHw(j, hwInfo)) return false
        return true
      })
    }
    let next
    while ((next = pick())) launch(next, engineInfo, cfg)
  } finally {
    scheduling = false
  }
}

function launch(job, engineInfo, cfg) {
  if (!job.part) job.part = engine.partPath(job.target, job.id)
  job.status = 'run'
  job.progress = 0
  job.speed = 0
  job.eta = 0
  job.error = ''
  job.hwFallback = false
  const useHw = engine.pickHw(job, engine.hwInfoSync(engineInfo.ffmpeg, cfg && cfg.hwAccel))
  job.hw = useHw ? useHw.encoder : ''
  job.startedAt = Date.now()
  persist()
  const startOnce = (hw) => engine.runTranscode(job, {
    ffmpeg: engineInfo.ffmpeg,
    hw: hw || null,
    onPid: (pid) => { job.pid = pid; procs.set(job.id, pid) },
    onProgress: (p) => {
      if (job.status !== 'run') return
      job.progress = p.pct
      job.speed = p.speed
      job.eta = p.etaSec || 0
    }
  })
  startOnce(useHw).then(async (result) => {
    let res = result
    // 硬件编码失败（驱动、显存占用、会话数超限等）时自动回退软件编码重试一次
    if (!res.ok && useHw && job.status === 'run') {
      local.log(`hw encode failed (${useHw.encoder}), retry with software: ${String(res.error || '').slice(0, 300)}`)
      job.hw = ''
      job.hwFallback = true
      job.progress = 0
      job.speed = 0
      job.eta = 0
      persist()
      res = await startOnce(null)
    }
    procs.delete(job.id)
    delete job.pid
    if (job.status === 'cancel' || job.status === 'pause' || job.status === 'wait') {
      if (job.status !== 'pause') job.progress = 0
      persist()
      schedule()
      return
    }
    if (!res.ok) {
      job.status = 'fail'
      job.error = res.error || m('转换失败', 'Conversion failed')
      job.progress = 0
      persist()
      schedule()
      return
    }
    job.status = 'done'
    job.progress = 100
    job.speed = 0
    job.eta = 0
    if (job.size > 0 && res.outputSize !== undefined) {
      job.savedPct = Math.round(((job.size - res.outputSize) / job.size) * 1000) / 10
    }
    if (job.plan === 'visual' && (cfg.verifyQuality || (job.options && job.options.verifyQuality))) {
      try {
        const q = await quality.verify(job.src, job.target, engineInfo.ffmpeg)
        if (q.ok) {
          job.ssim = q.ssim
          job.psnr = q.psnr
          job.qualityText = q.text
          job.qualityFallback = !q.passed
        } else {
          job.qualityText = q.error
        }
      } catch (e) { job.qualityText = e.message }
    }
    persist()
    schedule()
  })
}

function cancelAll() {
  init()
  let count = 0
  for (const j of jobs) {
    if (j.status === 'run' || j.status === 'wait') {
      if (j.status === 'run' && j.pid) engine.killTree(j.pid)
      procs.delete(j.id)
      delete j.pid
      j.status = 'cancel'
      j.progress = 0
      safeRemovePart(j.part || engine.partPath(j.target, j.id))
      count++
    }
  }
  persist()
  return { cancelled: count }
}

function stopOne(j, nextStatus) {
  if (j.status === 'run' && j.pid) engine.killTree(j.pid)
  procs.delete(j.id)
  delete j.pid
  j.status = nextStatus
  j.progress = 0
  j.speed = 0
  j.eta = 0
  safeRemovePart(j.part || engine.partPath(j.target, j.id))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function cancelOne(id) {
  init()
  const j = jobs.find((x) => x.id === id)
  if (!j) return { ok: false }
  if (j.status === 'run' || j.status === 'wait' || j.status === 'pause') stopOne(j, 'cancel')
  if (j.status === 'cancel') { await sleep(350); safeRemovePart(j.part || engine.partPath(j.target, j.id)) }
  persist()
  schedule()
  return { ok: true, job: publicJob(j) }
}

async function pauseOne(id) {
  init()
  const j = jobs.find((x) => x.id === id)
  if (!j) return { ok: false }
  const wasRunning = j.status === 'run'
  if (wasRunning) stopOne(j, 'pause')
  else if (j.status === 'wait') { j.status = 'pause'; j.progress = 0; j.speed = 0; j.eta = 0; safeRemovePart(j.part || engine.partPath(j.target, j.id)) }
  if (wasRunning) { await sleep(350); safeRemovePart(j.part || engine.partPath(j.target, j.id)) }
  persist()
  schedule()
  return { ok: true, job: publicJob(j) }
}

function resumeOne(id) {
  init()
  const j = jobs.find((x) => x.id === id)
  if (!j || j.status !== 'pause') return { ok: false }
  j.status = 'wait'
  j.progress = 0
  j.error = ''
  persist()
  schedule()
  return { ok: true, job: publicJob(j) }
}

function applyPlan(id, opts = {}) {
  init()
  const j = jobs.find((x) => x.id === id)
  if (!j || j.status === 'run') return { ok: false, error: m('运行中的任务不能修改方案', 'Cannot change plan while running') }
  const cfg = local.getSettings()
  const plan = pickPlan(j.probe, opts.plan || 'auto')
  const options = Object.assign(defaultOptions(plan), { verifyQuality: Boolean(cfg.verifyQuality) }, opts.options || {})
  if (opts.verifyQuality !== undefined) options.verifyQuality = Boolean(opts.verifyQuality)
  let target
  try { target = allocateTarget(j.src, plan, options, cfg, j.id) } catch (e) { return { ok: false, error: e.message } }
  j.plan = plan
  j.options = options
  j.target = target
  j.part = engine.partPath(target, j.id)
  j.status = 'wait'
  j.progress = 0
  j.speed = 0
  j.eta = 0
  j.error = ''
  j.savedPct = null
  j.ssim = null
  j.psnr = null
  j.qualityText = ''
  j.qualityFallback = false
  j.hw = ''
  j.hwFallback = false
  persist()
  return { ok: true, job: publicJob(j) }
}

function remove(id) {
  init()
  const j = jobs.find((x) => x.id === id)
  if (!j) return { ok: false }
  stopOne(j, 'cancel')
  jobs = jobs.filter((x) => x.id !== id)
  persist()
  schedule()
  return { ok: true }
}

function clearDone(all) {
  init()
  const before = jobs.length
  jobs = all ? [] : jobs.filter((j) => j.status !== 'done' && j.status !== 'cancel')
  persist()
  return { removed: before - jobs.length }
}

function retry(id, opts = {}) {
  init()
  const j = jobs.find((x) => x.id === id)
  if (!j || j.status === 'run') return { ok: false }
  if (opts.lowerCrf) {
    j.plan = 'visual'
    j.options = Object.assign({}, j.options, { visualCrf: '14' })
  }
  try {
    j.target = allocateTarget(j.src, j.plan, j.options, local.getSettings(), j.id)
    j.part = engine.partPath(j.target, j.id)
  } catch (e) { return { ok: false, error: e.message } }
  j.status = 'wait'
  j.progress = 0
  j.error = ''
  j.savedPct = null
  j.ssim = null
  j.psnr = null
  j.qualityText = ''
  j.qualityFallback = false
  j.hw = ''
  j.hwFallback = false
  persist()
  schedule()
  return { ok: true, job: publicJob(j) }
}

function shutdown() {
  for (const [id, pid] of procs.entries()) {
    engine.killTree(pid)
    const j = jobs.find((x) => x.id === id)
    if (j && j.target) safeRemovePart(j.part || engine.partPath(j.target, j.id))
  }
  procs.clear()
  persist()
}

function summary() {
  init()
  const counts = { wait: 0, run: 0, pause: 0, done: 0, fail: 0, cancel: 0 }
  for (const j of jobs) counts[j.status] = (counts[j.status] || 0) + 1
  return { total: jobs.length, counts, running: procs.size, capacity: capacity() }
}

module.exports = {
  init, list, publicJob, summary, addSources, addFolder,
  allocateTarget, start, cancelAll, cancelOne, pauseOne, resumeOne, applyPlan, remove, clearDone, retry, shutdown
}
