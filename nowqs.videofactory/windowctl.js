'use strict'
// 面板窗口控制：宿主顶栏没有最小化/置顶按钮，插件侧通过系统窗口 API 补齐。
const { spawn } = require('child_process')

function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let proc
    try {
      proc = spawn(cmd, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      return resolve({ ok: false, out: '', err: e.message })
    }
    const timer = setTimeout(() => {
      try { proc.kill() } catch {}
      resolve({ ok: false, out, err: 'timeout' })
    }, timeoutMs)
    proc.stdout.setEncoding('utf8')
    proc.stderr.setEncoding('utf8')
    proc.stdout.on('data', (c) => { out += c })
    proc.stderr.on('data', (c) => { err = (err + c).slice(-2000) })
    proc.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, out: '', err: e.message }) })
    proc.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out, err }) })
  })
}

function psEncoded(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

// 枚举顶层窗口，按标题精确匹配宿主面板窗口并最小化（SW_MINIMIZE=6）。
// 仅匹配可见且未最小化的窗口，标题由 manifest 的面板标题（视频工厂 / Video Factory）决定。
function winScript(titles) {
  const list = titles.map((t) => `'${String(t).replace(/'/g, "''")}'`).join(',')
  return `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class VFWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int cmd);
}
"@
$titles = @(${list})
$found = [IntPtr]::Zero
$cb = [VFWin+EnumProc]{
  param($h, $l)
  if ([VFWin]::IsWindowVisible($h) -and -not [VFWin]::IsIconic($h)) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][VFWin]::GetWindowText($h, $sb, 256)
    if ($titles -contains $sb.ToString()) { $script:found = $h; return $false }
  }
  return $true
}
[void][VFWin]::EnumWindows($cb, [IntPtr]::Zero)
if ($found -ne [IntPtr]::Zero) {
  $r = [VFWin]::ShowWindowAsync($found, 6)
  [Console]::Out.Write('{"ok":true,"minimized":' + $(if ($r) { 'true' } else { 'false' }) + '}')
} else {
  [Console]::Out.Write('{"ok":false,"error":"panel window not found"}')
}
`
}

async function minimizeWindows(titles) {
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', psEncoded(winScript(titles))], 8000)
  if (/"ok":true/.test(r.out)) return { ok: true }
  const m = r.out.match(/"error":"([^"]*)"/)
  return { ok: false, error: m ? m[1] : (r.err || 'minimize failed').trim().slice(0, 200) }
}

async function minimizeDarwin(titles) {
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  for (const t of titles) {
    const script = `tell application "System Events" to set miniaturized of (first window of (first process whose name contains "NowQsVRMCompanion") whose name is "${esc(t)}") to true`
    const r = await run('osascript', ['-e', script], 6000)
    if (r.ok) return { ok: true }
  }
  return { ok: false, error: 'osascript failed' }
}

async function minimizeLinux(titles) {
  for (const t of titles) {
    const r = await run('xdotool', ['search', '--name', `^${t}$`, 'windowminimize'], 6000)
    if (r.ok) return { ok: true }
    const w = await run('wmctrl', ['-r', t, '-b', 'add,hidden'], 6000)
    if (w.ok) return { ok: true }
  }
  return { ok: false, error: 'xdotool/wmctrl unavailable' }
}

async function minimizePanel(titles) {
  if (process.platform === 'win32') return minimizeWindows(titles)
  if (process.platform === 'darwin') return minimizeDarwin(titles)
  return minimizeLinux(titles)
}

module.exports = { minimizePanel, winScript }
