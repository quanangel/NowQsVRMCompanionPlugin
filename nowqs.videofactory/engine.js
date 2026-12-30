'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const https = require('https')
const local = require('./local')

const SOURCES_PATH = path.join(__dirname, 'bin', 'sources.json')
const SOURCES = JSON.parse(fs.readFileSync(SOURCES_PATH, 'utf8'))

const CONTAINERS = {
  mp4: { ext: 'mp4', codecs: ['libx264', 'libx265'], faststart: true, tagHevc: true },
  mkv: { ext: 'mkv', codecs: ['libx264', 'libx265', 'libvpx-vp9'], faststart: false, tagHevc: false },
  webm: { ext: 'webm', codecs: ['libvpx-vp9'], faststart: false, tagHevc: false },
  mov: { ext: 'mov', codecs: ['libx264', 'libx265'], faststart: true, tagHevc: true }
}
const AUDIO_CODECS = {
  copy: { codec: 'copy', ext: '' },
  aac: { codec: 'aac', b: '192k', ext: 'm4a' },
  mp3: { codec: 'libmp3lame', b: '192k', ext: 'mp3' },
  opus: { codec: 'libopus', b: '128k', ext: 'opus' },
  flac: { codec: 'flac', ext: 'flac' }
}
const RESOLUTIONS = { '1080p': 'scale=-2:1080', '720p': 'scale=-2:720', '480p': 'scale=-2:480' }
const CRFS = { '18': '18', '23': '23', '28': '28' }
const VISUAL_CRFS = { '14': '14', '16': '16', '18': '18' }

// 硬件编码器族（按优先级探测；Linux 暂不做 VAAPI 滤镜链，只做 NVENC/QSV/AMF）
const HW_FAMILIES = [
  { family: 'nvenc', label: 'NVIDIA NVENC', h264: 'h264_nvenc', hevc: 'hevc_nvenc', platforms: ['win32', 'linux'] },
  { family: 'qsv', label: 'Intel Quick Sync', h264: 'h264_qsv', hevc: 'hevc_qsv', platforms: ['win32', 'linux'] },
  { family: 'amf', label: 'AMD AMF', h264: 'h264_amf', hevc: 'hevc_amf', platforms: ['win32', 'linux'] },
  { family: 'videotoolbox', label: 'VideoToolbox', h264: 'h264_videotoolbox', hevc: 'hevc_videotoolbox', platforms: ['darwin'] }
]
const HW_TTL = 10 * 60 * 1000
let hwCache = { key: '', at: 0, value: null, inflight: null }

function runCheck(ffmpeg, args, timeoutMs) {
  return new Promise((resolve) => {
    let proc
    try {
      proc = spawn(ffmpeg, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch { return resolve({ ok: false, out: '' }) }
    let out = ''
    let done = false
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v) }
    const timer = setTimeout(() => { try { killTree(proc) } catch {} finish({ ok: false, out }) }, timeoutMs || 6000)
    proc.stdout.on('data', (c) => { if (out.length < 8192) out += c.toString('utf8') })
    proc.stderr.on('data', (c) => { if (out.length < 8192) out += c.toString('utf8') })
    proc.on('error', () => finish({ ok: false, out }))
    proc.on('close', (code) => finish({ ok: code === 0, out }))
  })
}

function hwCacheValid(ffmpeg) {
  return Boolean(ffmpeg) && hwCache.key === ffmpeg && hwCache.value && (Date.now() - hwCache.at) < HW_TTL
}

// 探测当前机器真实可用的硬件编码器：先看 -encoders 列表，再各跑一个 0.2s 空编码验证驱动/硬件可用
async function detectHw(ffmpeg) {
  if (!ffmpeg) return { available: [] }
  if (hwCacheValid(ffmpeg)) return hwCache.value
  if (hwCache.inflight && hwCache.inflight.key === ffmpeg) return hwCache.inflight.promise
  const promise = (async () => {
    const listing = await runCheck(ffmpeg, ['-hide_banner', '-encoders'], 5000)
    const names = new Set()
    for (const line of listing.out.split(/\r?\n/)) {
      const hit = line.match(/^\s*V\S*\s+(\S+)/)
      if (hit) names.add(hit[1])
    }
    const supported = HW_FAMILIES.filter((f) => f.platforms.includes(process.platform) &&
      (names.has(f.h264) || names.has(f.hevc)))
    const tasks = []
    for (const fam of supported) {
      for (const kind of ['h264', 'hevc']) {
        const enc = fam[kind]
        if (!enc || !names.has(enc)) continue
        tasks.push({ fam, kind, enc })
      }
    }
    const found = {}
    let cursor = 0
    const worker = async () => {
      for (;;) {
        const i = cursor++
        if (i >= tasks.length) return
        const t = tasks[i]
        const r = await runCheck(ffmpeg, [
          '-hide_banner', '-v', 'error', '-nostdin',
          '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=25:d=0.2',
          '-pix_fmt', 'yuv420p', '-c:v', t.enc, '-f', 'null', '-'
        ], 6000)
        if (r.ok) {
          if (!found[t.fam.family]) found[t.fam.family] = { family: t.fam.family, label: t.fam.label, h264: '', hevc: '' }
          found[t.fam.family][t.kind] = t.enc
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, tasks.length) }, () => worker()))
    const available = supported.map((f) => found[f.family]).filter(Boolean)
    const value = { available }
    hwCache = { key: ffmpeg, at: Date.now(), value, inflight: null }
    return value
  })()
  hwCache.inflight = { key: ffmpeg, promise }
  try { return await promise } finally { if (hwCache.inflight && hwCache.inflight.promise === promise) hwCache.inflight = null }
}

async function hwStatus(ffmpeg, enabled) {
  if (!enabled) return { enabled: false, available: [] }
  if (!ffmpeg) return { enabled: true, available: [] }
  const r = await detectHw(ffmpeg)
  return { enabled: true, available: r.available || [] }
}

// 同步读缓存（调度时用；未探测过则先按软件编码走，等面板打开时的探测回填）
function hwInfoSync(ffmpeg, enabled) {
  if (!enabled) return { enabled: false, available: [] }
  return { enabled: true, available: hwCacheValid(ffmpeg) ? (hwCache.value.available || []) : [] }
}

// 给一个任务挑硬件编码器：视觉无损/HEVC 类用 hevc_*，H.264 转码用 h264_*，VP9 与 CRF0 不支持
function pickHw(job, hw) {
  if (!job || !hw || !hw.enabled || !hw.available || !hw.available.length) return null
  let kind = ''
  if (job.plan === 'visual') kind = 'hevc'
  else if (job.plan === 'convert') {
    const codec = job.options && job.options.codec
    if (codec === 'libx264') kind = 'h264'
    else if (codec === 'libx265') kind = 'hevc'
  }
  if (!kind) return null
  for (const f of hw.available) {
    if (f[kind]) return { family: f.family, label: f.label, encoder: f[kind] }
  }
  return null
}

// 硬件编码参数：把 CRF 语义映射到各家（cq / global_quality / cqp / q）
function hwVideoArgs(hw, crf) {
  const c = Math.max(1, Math.min(51, Math.round(Number(crf) || 18)))
  if (hw.family === 'nvenc') {
    return ['-c:v', hw.encoder, '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-b:v', '0', '-cq', String(c)]
  }
  if (hw.family === 'qsv') {
    return ['-c:v', hw.encoder, '-preset', 'medium', '-global_quality', String(c)]
  }
  if (hw.family === 'amf') {
    return ['-c:v', hw.encoder, '-quality', 'quality', '-rc', 'cqp', '-qp_i', String(c), '-qp_p', String(c), '-qp_b', String(c)]
  }
  if (hw.family === 'videotoolbox') {
    const q = Math.max(1, Math.min(100, 100 - c * 2))
    return ['-c:v', hw.encoder, '-q:v', String(q)]
  }
  return null
}

function binName(name) { return process.platform === 'win32' ? name + '.exe' : name }

function which(cmd) {
  const exts = process.platform === 'win32'
    ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : ['']
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  for (const raw of dirs) {
    const d = raw.replace(/^["']|["']$/g, '')
    for (const e of exts) {
      const p = path.join(d, cmd + e)
      try { if (fs.statSync(p).isFile()) return p } catch {}
    }
  }
  return ''
}

function versionOf(bin) {
  return new Promise((resolve) => {
    if (!bin) return resolve('')
    let out = ''
    const p = spawn(bin, ['-version'], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => { killTree(p); resolve('') }, 6000)
    p.stdout.on('data', (c) => { out += c.toString('utf8'); if (out.length > 400) p.kill() })
    p.on('error', () => { clearTimeout(timer); resolve('') })
    p.on('close', () => {
      clearTimeout(timer)
      const first = out.split(/\r?\n/)[0] || ''
      resolve(first.replace(/^ffmpeg version\s+/i, '').trim())
    })
  })
}

function resolveEngine(settings) {
  const cfg = settings || local.getSettings()
  const custom = cfg.ffmpegPath ? (path.isAbsolute(cfg.ffmpegPath) ? cfg.ffmpegPath : which(cfg.ffmpegPath) || cfg.ffmpegPath) : ''
  const installed = path.join(local.ensureDataDir(), 'bin', local.platformKey())
  const candidates = []
  if (custom) candidates.push({ dir: path.dirname(custom), ffmpeg: custom, source: 'custom' })
  candidates.push({ dir: installed, ffmpeg: path.join(installed, binName('ffmpeg')), source: 'downloaded' })
  const sys = which('ffmpeg')
  if (sys) candidates.push({ dir: path.dirname(sys), ffmpeg: sys, source: 'path' })

  for (const c of candidates) {
    let ok = false
    try { ok = fs.statSync(c.ffmpeg).isFile() } catch {}
    if (!ok) continue
    const probe = path.join(c.dir, binName('ffprobe'))
    let hasProbe = false
    try { hasProbe = fs.statSync(probe).isFile() } catch {}
    return { ok: true, ffmpeg: c.ffmpeg, ffprobe: hasProbe ? probe : '', hasProbe, source: c.source, version: '' }
  }
  return { ok: false, ffmpeg: '', ffprobe: '', hasProbe: false, source: 'none', version: '' }
}

async function checkEngine(settings) {
  const info = resolveEngine(settings)
  if (!info.ok) return info
  info.version = await versionOf(info.ffmpeg)
  if (!info.version) info.ok = false
  return info
}

function httpGet(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    if (redirects < 0) return reject(new Error('Too many redirects'))
    const req = https.get(url, { timeout: 120000, headers: { 'User-Agent': 'NowQs-VideoFactory/1.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume()
        const next = new URL(res.headers.location, url).toString()
        if (!/^https:/i.test(next)) return reject(new Error('Insecure redirect blocked'))
        return httpGet(next, dest, redirects - 1).then(resolve, reject)
      }
      if (res.statusCode !== 200) {
        res.resume()
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`))
      }
      const out = dest ? fs.createWriteStream(dest) : null
      let text = ''
      res.on('data', (c) => { if (out) out.write(c); else text += c.toString('utf8') })
      res.on('error', (e) => { if (out) out.destroy(); reject(e) })
      res.on('end', () => {
        if (!out) return resolve(text)
        out.end(() => resolve(dest))
      })
    })
    req.on('timeout', () => { req.destroy(new Error('Download timed out')) })
    req.on('error', reject)
  })
}

async function expectedSha256(entry) {
  if (entry && /^[a-f0-9]{64}$/i.test(entry.sha256 || '')) return String(entry.sha256).toLowerCase()
  if (entry && entry.sha256Url) {
    const text = await httpGet(entry.sha256Url, null)
    const hit = String(text).match(/\b[a-f0-9]{64}\b/i)
    if (hit) return hit[0].toLowerCase()
  }
  return ''
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(file)
    s.on('data', (c) => h.update(c))
    s.on('error', reject)
    s.on('end', () => resolve(h.digest('hex')))
  })
}

function runTool(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    p.stderr.on('data', (c) => { err += c.toString('utf8') })
    p.on('error', reject)
    p.on('close', (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} exited ${code}: ${err.slice(-400)}`)))
  })
}

async function extractArchive(archive, dir, kind) {
  await fs.promises.mkdir(dir, { recursive: true })
  if (kind === 'tar.xz') {
    await runTool('tar', ['-xJf', archive, '-C', dir])
    return
  }
  if (kind === 'zip') {
    if (process.platform === 'win32') {
      const ps = 'powershell.exe'
      await runTool(ps, ['-NoProfile', '-NonInteractive', '-Command',
        'Expand-Archive -LiteralPath $args[0] -DestinationPath $args[1] -Force', archive, dir])
      return
    }
    try { await runTool('unzip', ['-oq', archive, '-d', dir]); return } catch {}
    for (const py of ['python3', 'python']) {
      try { await runTool(py, ['-m', 'zipfile', '-e', archive, dir]); return } catch {}
    }
    throw new Error('Cannot extract zip: unzip or python is required')
  }
  throw new Error('Unsupported archive kind: ' + kind)
}

function findBinary(dir, name) {
  const target = binName(name)
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let entries
    try { entries = fs.readdirSync(cur, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      const p = path.join(cur, e.name)
      if (e.isDirectory()) stack.push(p)
      else if (e.name.toLowerCase() === target.toLowerCase()) return p
    }
  }
  return ''
}

async function clearQuarantine(file) {
  if (process.platform !== 'darwin') return
  try { await runTool('xattr', ['-d', 'com.apple.quarantine', file]) } catch {}
}

async function installEngine(settings, onProgress) {
  const key = local.platformKey()
  const spec = SOURCES.targets[key]
  const progress = typeof onProgress === 'function' ? onProgress : () => {}
  if (!spec) {
    throw new Error(local.isEn()
      ? `No automatic build for ${key}; install FFmpeg manually (${specHint(key)}) and set ffmpegPath.`
      : `暂无 ${key} 的自动下载源，请手动安装 FFmpeg（${specHint(key)}）并在设置中填写路径。`)
  }
  const destDir = path.join(local.ensureDataDir(), 'bin', key)
  const tmpDir = path.join(local.ensureDataDir(), 'bin', '.tmp-' + local.uid())
  await fs.promises.mkdir(tmpDir, { recursive: true })
  try {
    const parts = spec.kind === 'split' ? ['ffmpeg', 'ffprobe'] : ['combined']
    const collected = {}
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const entry = spec.kind === 'split' ? spec[part] : spec
      progress({ stage: 'sha', part, index: i + 1, total: parts.length })
      const want = await expectedSha256(entry)
      if (!want) {
        throw new Error(local.isEn()
          ? `No verified SHA256 for ${key}; install manually: ${spec.installCommand || ''}`
          : `${key} 缺少可信 SHA256 校验值，已拒绝下载；请手动安装：${spec.installCommand || ''}`)
      }
      progress({ stage: 'download', part, index: i + 1, total: parts.length })
      const archive = path.join(tmpDir, `${part}.${spec.archive === 'tar.xz' ? 'tar.xz' : 'zip'}`)
      await httpGet(entry.url, archive)
      progress({ stage: 'verify', part, index: i + 1, total: parts.length })
      const got = await sha256File(archive)
      if (got !== want) {
        await fs.promises.rm(archive, { force: true })
        throw new Error(local.isEn()
          ? `SHA256 mismatch for ${part}; download aborted.`
          : `${part} 的 SHA256 校验不通过，已删除下载文件并终止安装。`)
      }
      const exDir = path.join(tmpDir, 'x-' + part)
      await extractArchive(archive, exDir, spec.archive)
      if (spec.kind === 'combined') {
        collected.ffmpeg = findBinary(exDir, 'ffmpeg')
        collected.ffprobe = findBinary(exDir, 'ffprobe')
      } else {
        collected[part] = findBinary(exDir, part)
      }
    }
    await fs.promises.mkdir(destDir, { recursive: true })
    for (const name of ['ffmpeg', 'ffprobe']) {
      const src = collected[name]
      if (!src) continue
      const dst = path.join(destDir, binName(name))
      await fs.promises.copyFile(src, dst)
      if (process.platform !== 'win32') await fs.promises.chmod(dst, 0o755)
      await clearQuarantine(dst)
    }
    if (!collected.ffmpeg) throw new Error(local.isEn() ? 'ffmpeg binary not found in archive' : '压缩包中未找到 ffmpeg 可执行文件')
    return checkEngine({ ...settings, ffmpegPath: path.join(destDir, binName('ffmpeg')) })
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

function specHint(key) {
  const s = SOURCES.targets[key]
  return (s && s.installCommand) ? s.installCommand : (process.platform === 'win32' ? 'winget install Gyan.FFmpeg' : process.platform === 'darwin' ? 'brew install ffmpeg' : 'sudo apt install ffmpeg')
}

function isSafeKey(map, key) { return Object.prototype.hasOwnProperty.call(map, key) }

function buildArgs(job, hw) {
  const o = job.options || {}
  const targetExt = path.extname(job.target).slice(1).toLowerCase()
  const args = []
  const addFaststart = (container) => isSafeKey(CONTAINERS, container) && CONTAINERS[container].faststart
  const hwHevc = Boolean(hw && String(hw.encoder || '').indexOf('hevc_') === 0)
  const addHevcTag = (container, isHevc) => {
    if (isHevc && isSafeKey(CONTAINERS, container) && CONTAINERS[container].tagHevc) args.push('-tag:v', 'hvc1')
  }
  if (job.plan === 'remux') {
    args.push('-map', '0', '-c', 'copy', '-map_metadata', '-1')
    if (addFaststart(targetExt)) args.push('-movflags', '+faststart')
  } else if (job.plan === 'crf0') {
    args.push('-map', '0:v:0', '-map', '0:a?', '-map', '0:s?',
      '-c:v', 'libx264', '-crf', '0', '-preset', 'fast', '-c:a', 'copy')
    if (addFaststart(targetExt)) args.push('-movflags', '+faststart')
  } else if (job.plan === 'visual') {
    const crf = isSafeKey(VISUAL_CRFS, String(o.visualCrf)) ? VISUAL_CRFS[String(o.visualCrf)] : '18'
    const hwArgs = hw ? hwVideoArgs(hw, crf) : null
    args.push('-map', '0:v:0', '-map', '0:a?')
    if (hwArgs) args.push(...hwArgs)
    else args.push('-c:v', 'libx265', '-crf', crf, '-preset', 'medium')
    args.push('-c:a', 'copy')
    addHevcTag(targetExt, hwArgs ? hwHevc : true)
    if (addFaststart(targetExt)) args.push('-movflags', '+faststart')
  } else if (job.plan === 'audio') {
    const k = isSafeKey(AUDIO_CODECS, o.audioCodec) ? o.audioCodec : 'mp3'
    const ac = AUDIO_CODECS[k]
    args.push('-vn', '-map', '0:a:0', '-c:a', ac.codec)
    if (ac.b) args.push('-b:a', ac.b)
  } else {
    const container = isSafeKey(CONTAINERS, o.container) ? o.container : 'mp4'
    const codec = CONTAINERS[container].codecs.includes(o.codec) ? o.codec : 'libx264'
    const crf = isSafeKey(CRFS, String(o.crf)) ? CRFS[String(o.crf)] : '23'
    const hwArgs = hw ? hwVideoArgs(hw, crf) : null
    args.push('-map', '0:v:0', '-map', '0:a?')
    if (hwArgs) args.push(...hwArgs)
    else args.push('-c:v', codec, '-crf', crf,
      '-preset', codec === 'libvpx-vp9' ? 'medium' : 'medium')
    if (codec === 'libvpx-vp9' && !hwArgs) args.push('-b:v', '0')
    if (isSafeKey(RESOLUTIONS, o.resolution)) args.push('-vf', RESOLUTIONS[o.resolution])
    const ak = isSafeKey(AUDIO_CODECS, o.audio) ? o.audio : 'copy'
    const ac = AUDIO_CODECS[ak]
    args.push('-c:a', ac.codec)
    if (ac.b) args.push('-b:a', ac.b)
    addHevcTag(targetExt, (codec === 'libx265' && !hwArgs) || hwHevc)
    if (addFaststart(targetExt)) args.push('-movflags', '+faststart')
  }
  return args
}

function parseProgressLine(line, stats) {
  const i = line.indexOf('=')
  if (i < 1) return
  const k = line.slice(0, i).trim()
  const v = line.slice(i + 1).trim()
  if (k === 'out_time_us' || k === 'out_time_ms') {
    const us = Number(v)
    if (Number.isFinite(us) && us >= 0) stats.outTimeSec = us / 1e6
  } else if (k === 'speed') {
    const sp = parseFloat(v)
    if (Number.isFinite(sp)) stats.speed = sp
  } else if (k === 'frame') {
    const f = parseInt(v, 10)
    if (Number.isFinite(f)) stats.frame = f
  }
}

function removePartAsync(part, tries = 20) {
  if (!part) return Promise.resolve()
  return new Promise((resolve) => {
    const attempt = (n) => {
      fs.promises.unlink(part).then(resolve, () => {
        if (n > 0) setTimeout(() => attempt(n - 1), 200)
        else resolve()
      })
    }
    attempt(tries)
  })
}

function partPath(target, tag) {
  const ext = path.extname(target)
  const safeTag = tag ? '-' + String(tag).replace(/[^a-zA-Z0-9_-]/g, '') : ''
  return target.slice(0, target.length - ext.length) + '.part' + safeTag + ext
}

function killTree(procOrPid) {
  const pid = typeof procOrPid === 'number' ? procOrPid : (procOrPid && procOrPid.pid)
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      const p = spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { shell: false, windowsHide: true, stdio: 'ignore' })
      p.on('error', () => {})
    } catch {}
  } else {
    try { process.kill(-pid, 'SIGTERM') } catch {
      try { process.kill(pid, 'SIGTERM') } catch {}
    }
    const t = setTimeout(() => {
      try { process.kill(-pid, 'SIGKILL') } catch {
        try { process.kill(pid, 'SIGKILL') } catch {}
      }
    }, 3000)
    if (t.unref) t.unref()
  }
}

async function runTranscode(job, opts) {
  const part = job.part || partPath(job.target, job.id)
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-n', '-i', job.src]
    .concat(buildArgs(job, opts.hw || null))
    .concat(['-progress', 'pipe:1', '-nostats', part])
  const stats = { outTimeSec: 0, speed: 0, frame: 0 }
  return new Promise((resolve) => {
    let proc
    try {
      proc = spawn(opts.ffmpeg, args, {
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (e) {
      return resolve({ ok: false, error: e.message, stderr: '', stats })
    }
    if (opts.onPid) opts.onPid(proc.pid)
    let stderr = ''
    let buf = ''
    proc.stdout.on('data', (c) => {
      buf += c.toString('utf8')
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() || ''
      for (const line of lines) {
        parseProgressLine(line, stats)
        if (opts.onProgress) {
          const dur = Number(job.probe && job.probe.duration) || 0
          const pct = dur > 0 ? Math.min(99, Math.max(0, (stats.outTimeSec / dur) * 100)) : 0
          const speed = Number(stats.speed) || 0
          const etaSec = dur > 0 && speed > 0 ? Math.max(0, Math.round((dur - stats.outTimeSec) / speed)) : 0
          opts.onProgress({ pct, speed, frame: stats.frame, etaSec })
        }
      }
    })
    proc.stderr.on('data', (c) => { stderr = (stderr + c.toString('utf8')).slice(-6000) })
    proc.on('error', (e) => {
      removePartAsync(part)
      resolve({ ok: false, error: e.message, stderr, stats })
    })
    proc.on('close', (code, signal) => {
      if (code === 0) {
        try {
          const st = fs.statSync(part)
          fs.renameSync(part, job.target)
          return resolve({ ok: true, outputSize: st.size, stderr, stats })
        } catch (e) {
          removePartAsync(part)
          return resolve({ ok: false, error: e.message, stderr, stats })
        }
      }
      removePartAsync(part)
      resolve({ ok: false, code, signal, error: stderr.split(/\r?\n/).filter(Boolean).slice(-2).join(' ') || `ffmpeg exited ${code}`, stderr, stats })
    })
  })
}

function openFolder(dir) {
  const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  try {
    const p = spawn(cmd, [dir], { shell: false, windowsHide: true, stdio: 'ignore', detached: true })
    p.on('error', () => {})
    if (p.unref) p.unref()
    return true
  } catch { return false }
}

module.exports = {
  CONTAINERS, AUDIO_CODECS, SOURCES, HW_FAMILIES,
  resolveEngine, checkEngine, installEngine, specHint,
  buildArgs, partPath, runTranscode, killTree, openFolder, which,
  detectHw, hwStatus, hwInfoSync, pickHw, hwVideoArgs
}
