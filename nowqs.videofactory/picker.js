'use strict'
const path = require('path')
const { spawn } = require('child_process')
const local = require('./local')

const FILTER = 'Video files|*.mp4;*.mkv;*.mov;*.avi;*.webm;*.flv;*.ts;*.m4v;*.wmv;*.mpg;*.mpeg;*.3gp;*.mts;*.m2ts;*.vob;*.ogv;*.asf;*.rmvb|All files|*.*'

function run(cmd, args, timeoutMs = 300000) {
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
      resolve({ ok: false, out: '', err: 'timeout' })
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

function psFocusAndForm() {
  return `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class VFWin32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
$fg = [VFWin32]::GetForegroundWindow()
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
$owner.ShowInTaskbar = $false
$owner.Text = "Video Factory Picker"
$owner.Show()
`
}

async function winPick(mode) {
  const dialog = mode === 'files'
    ? `
$d = New-Object System.Windows.Forms.OpenFileDialog
$d.Multiselect = $true
$d.Filter = ${JSON.stringify(FILTER)}
$d.Title = "Select video files"
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write(($d.FileNames | ConvertTo-Json -Compress))
}
`
    : `
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = "Select folder"
$d.ShowNewFolderButton = $true
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write(($d.SelectedPath | ConvertTo-Json -Compress))
}
`
  const script = psFocusAndForm() + dialog + '\n[VFWin32]::SetForegroundWindow($fg) | Out-Null\n$owner.Dispose()\n'
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', psEncoded(script)])
  if (!r.out.trim()) return mode === 'files' ? [] : ''
  try {
    const v = JSON.parse(r.out.trim())
    return mode === 'files' ? (Array.isArray(v) ? v : [v]) : String(v || '')
  } catch { return mode === 'files' ? [] : '' }
}

async function macPick(mode) {
  const script = mode === 'files'
    ? `set fs to choose file with multiple selections allowed
set outList to {}
repeat with f in fs
  set end of outList to POSIX path of f
end repeat
set AppleScript's text item delimiters to linefeed
outList as text`
    : `set f to choose folder
POSIX path of f`
  const r = await run('osascript', ['-e', script])
  if (!r.ok || !r.out.trim()) return mode === 'files' ? [] : ''
  return mode === 'files' ? r.out.trim().split(/\r?\n/).filter(Boolean) : r.out.trim()
}

async function linuxPick(mode) {
  const base = mode === 'files'
    ? ['--file-selection', '--multiple', '--separator=\n', '--file-filter=Videos | *.mp4 *.mkv *.mov *.avi *.webm *.flv *.ts *.m4v *.wmv', '--file-filter=All | *']
    : ['--file-selection', '--directory']
  let r = await run('zenity', base)
  if (!r.ok && r.err.includes('timeout')) throw r.err
  if (r.err.includes('not found') || r.err.includes('ENOENT')) {
    r = await run('kdialog', mode === 'files' ? ['--getopenfilename', '.', 'Videos (*.mp4 *.mkv *.mov *.avi *.webm)'] : ['--getexistingdirectory', '.'])
    if (r.err.includes('not found') || r.err.includes('ENOENT')) {
      r = await run('yad', base)
    }
  }
  if (!r.ok || !r.out.trim()) return mode === 'files' ? [] : ''
  return mode === 'files' ? r.out.trim().split(/\r?\n/).filter(Boolean) : r.out.trim()
}

async function pickFiles() {
  let list = []
  if (process.platform === 'win32') list = await winPick('files')
  else if (process.platform === 'darwin') list = await macPick('files')
  else list = await linuxPick('files')
  const seen = new Set()
  return list.map((p) => path.resolve(String(p))).filter((p) => {
    if (seen.has(p)) return false
    seen.add(p)
    return true
  })
}

async function pickFolder() {
  let dir = ''
  if (process.platform === 'win32') dir = await winPick('folder')
  else if (process.platform === 'darwin') dir = await macPick('folder')
  else dir = await linuxPick('folder')
  return dir ? path.resolve(String(dir)) : ''
}

module.exports = { pickFiles, pickFolder }
