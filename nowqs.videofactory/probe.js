'use strict'
const fs = require('fs')
const { spawn } = require('child_process')
const engine = require('./engine')
const local = require('./local')

const LOW_COMPRESSION = new Set([
  'prores', 'prores_ks', 'prores_aw', 'dnxhd', 'dnxhr', 'dvvideo', 'rawvideo',
  'ffv1', 'utvideo', 'mjpeg', 'mpeg2video', 'wmv3', 'bmp', 'tiff'
])
const HIGH_COMPRESSION = new Set(['h264', 'hevc', 'vp9', 'av1', 'h263', 'mpeg4'])

function runCapture(bin, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let proc
    try {
      proc = spawn(bin, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) { return resolve({ ok: false, out: '', err: e.message }) }
    const timer = setTimeout(() => { engine.killTree(proc); resolve({ ok: false, out, err: 'timeout' }) }, timeoutMs)
    proc.stdout.setEncoding('utf8')
    proc.stderr.setEncoding('utf8')
    proc.stdout.on('data', (c) => { out += c })
    proc.stderr.on('data', (c) => { err = (err + c).slice(-8000) })
    proc.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, out: '', err: e.message }) })
    proc.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out, err }) })
  })
}

function assess(info, size) {
  const codec = String(info.codec || '').toLowerCase()
  const bitrate = Number(info.bitrate) || 0
  const metaPct = Math.min(15, Math.max(0.1,
    (Object.keys(info.tags || {}).length * 0.12) + Math.max(0, (info.streamCount || 1) - 2) * 1.4 + 0.2))
  const low = LOW_COMPRESSION.has(codec) || (codec === 'mjpeg' && bitrate > 80000000)
  const high = HIGH_COMPRESSION.has(codec)
  let recommendation = 'visual'
  let est = 30
  let avoidLosslessTranscode = false
  if (low && (bitrate > 20000000 || ['rawvideo', 'prores', 'prores_ks', 'dnxhd', 'dnxhr', 'dvvideo', 'ffv1', 'utvideo'].includes(codec))) {
    recommendation = 'crf0'
    est = Math.min(88, Math.max(45, 100 - (bitrate / 1000000) * 0.5))
  } else if (high && (metaPct >= 2.2 || bitrate < 2500000)) {
    recommendation = 'remux'
    est = Math.min(12, Math.round(metaPct) + 1)
  } else if (high) {
    recommendation = 'visual'
    est = codec === 'hevc' ? 15 : codec === 'av1' ? 8 : 32
    avoidLosslessTranscode = true
  } else {
    recommendation = 'visual'
    est = 22
    avoidLosslessTranscode = true
  }
  return {
    codec: info.codec || '-',
    codecName: info.codecName || info.codec || '-',
    bitrate: bitrate ? (bitrate / 1000000).toFixed(1) + ' Mbps' : '-',
    bitrateBps: bitrate,
    duration: Number(info.duration) || 0,
    durationText: formatDuration(info.duration),
    width: info.width || 0,
    height: info.height || 0,
    resolution: info.width && info.height ? `${info.width}×${info.height}` : '-',
    metaRatio: metaPct.toFixed(1) + '%',
    streamCount: info.streamCount || 0,
    size: size || 0,
    sizeText: local.formatBytes(size || 0),
    recommendation,
    estReduction: `约 ${Math.round(est)}%`,
    avoidLosslessTranscode
  }
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`
}

async function probeFile(file, engineInfo) {
  let st
  try { st = fs.statSync(file) } catch {
    return { error: local.isEn() ? 'Source file not found' : '源文件不存在', file }
  }
  let info = { codec: '', codecName: '', bitrate: 0, duration: 0, width: 0, height: 0, tags: {}, streamCount: 0 }
  if (engineInfo && engineInfo.hasProbe) {
    const r = await runCapture(engineInfo.ffprobe, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', file])
    if (r.ok) {
      try {
        const j = JSON.parse(r.out)
        const v = (j.streams || []).find((s) => s.codec_type === 'video') || {}
        info = {
          codec: v.codec_name || '',
          codecName: v.codec_long_name || v.codec_name || '',
          bitrate: Number((j.format && j.format.bit_rate) || v.bit_rate) || 0,
          duration: Number((j.format && j.format.duration) || v.duration) || 0,
          width: v.width || 0,
          height: v.height || 0,
          tags: (j.format && j.format.tags) || {},
          streamCount: (j.streams || []).length
        }
      } catch {}
    }
  } else if (engineInfo && engineInfo.ffmpeg) {
    // ffprobe 缺失时降级解析 ffmpeg -i stderr
    const r = await runCapture(engineInfo.ffmpeg, ['-hide_banner', '-i', file])
    const text = r.err || ''
    const vm = text.match(/Stream #\d+:\d+.*?Video:\s*([a-zA-Z0-9_]+)/)
    const dm = text.match(/Duration:\s*(\d+):(\d+):(\d+\.?\d*)/)
    const bm = text.match(/bitrate:\s*(\d+)\s*kb\/s/)
    const sm = text.match(/,\s*(\d+)x(\d+)/)
    info = {
      codec: vm ? vm[1] : '',
      codecName: vm ? vm[1] : '',
      bitrate: bm ? Number(bm[1]) * 1000 : 0,
      duration: dm ? Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]) : 0,
      width: sm ? Number(sm[1]) : 0,
      height: sm ? Number(sm[2]) : 0,
      tags: {},
      streamCount: (text.match(/Stream #/g) || []).length
    }
  }
  const result = assess(info, st.size)
  result.file = file
  result.name = require('path').basename(file)
  return result
}

module.exports = { probeFile, assess, formatDuration }
