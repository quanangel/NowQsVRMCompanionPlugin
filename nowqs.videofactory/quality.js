'use strict'
const { spawn } = require('child_process')
const engine = require('./engine')
const local = require('./local')

const TARGET_SSIM = 0.98
const TARGET_PSNR = 42

function verify(src, target, ffmpeg, timeoutMs = 600000) {
  return new Promise((resolve) => {
    const args = [
      '-hide_banner', '-nostdin', '-loglevel', 'info',
      '-i', src, '-i', target,
      '-filter_complex', '[0:v]split[a][b];[1:v]split[c][d];[a][c]ssim[s];[b][d]psnr[p]',
      '-map', '[s]', '-map', '[p]', '-f', 'null', '-'
    ]
    let proc
    try {
      proc = spawn(ffmpeg, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (e) { return resolve({ ok: false, error: e.message }) }
    let stderr = ''
    const timer = setTimeout(() => { engine.killTree(proc); resolve({ ok: false, error: 'timeout' }) }, timeoutMs)
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (c) => { stderr = (stderr + c).slice(-12000) })
    proc.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }) })
    proc.on('close', (code) => {
      clearTimeout(timer)
      const sm = stderr.match(/SSIM\s+[^:]*:\s*[\d.]+.*?All:([\d.]+)/i) || stderr.match(/All:([\d.]+)/i)
      const pm = stderr.match(/PSNR\s+y:[\d.]+.*?average:([\d.]+)/i) || stderr.match(/average:([\d.]+)/i)
      const ssim = sm ? Number(sm[1]) : null
      const psnr = pm ? Number(pm[1]) : null
      if (code !== 0 || ssim === null) {
        return resolve({ ok: false, error: local.isEn() ? 'Quality check could not complete' : '质量校验未能完成', stderr: stderr.slice(-1200) })
      }
      const passSsim = ssim >= TARGET_SSIM
      const passPsnr = psnr === null || psnr >= TARGET_PSNR
      resolve({
        ok: true,
        ssim,
        psnr,
        passed: passSsim && passPsnr,
        targetSsim: TARGET_SSIM,
        targetPsnr: TARGET_PSNR,
        fallbackCrf: passSsim && passPsnr ? null : 14,
        text: local.isEn()
          ? `SSIM ${ssim.toFixed(4)} (target >= ${TARGET_SSIM}), PSNR ${psnr === null ? 'n/a' : psnr.toFixed(1) + ' dB'} (target >= ${TARGET_PSNR} dB)`
          : `SSIM ${ssim.toFixed(4)}（目标 ≥ ${TARGET_SSIM}），PSNR ${psnr === null ? '不可用' : psnr.toFixed(1) + ' dB'}（目标 ≥ ${TARGET_PSNR} dB）`
      })
    })
  })
}

module.exports = { verify, TARGET_SSIM, TARGET_PSNR }
