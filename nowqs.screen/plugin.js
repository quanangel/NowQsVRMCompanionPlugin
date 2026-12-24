// nowqs.screen — 截屏 / 屏幕贴图 / 识字 / 屏幕翻译 / 录屏 / 以图搜图 sidecar（NDJSON RPC，apiVersion 1）
// 数据：<用户配置目录>/NowQsVRMCompanion/plugin-data/nowqs.screen/{data.json, shots/, recordings/, bin/}
// （配置目录随宿主 os.UserConfigDir()：Win %APPDATA% / mac ~/Library/Application Support / Linux XDG_CONFIG_HOME||~/.config；Windows 全功能，记录 127 起 Linux 核心链，记录 218 起 macOS 截屏核心链）
// 截屏组件：cs\ScreenCap.cs 首次使用时经系统自带 csc.exe 编译为 bin\screencap.exe
// （WinForms 选区覆盖层 + GDI+ 捕获 + Windows 离线 OCR；物理像素坐标，DPI 感知；大图自动转 JPEG）。
// 截屏确认完成默认自动复制到剪贴板（autoCopy），并经宿主 open 主动贴窗口（autoPin），notify 仅气泡不进对话。
// 识字：OCR 结果存 shot.ocr 并开识字子页；屏幕翻译：OCR 后经宿主 translate 送入现有翻译链。
// 录屏：ffmpeg gdigrab 画面 + 声音来源（system=WASAPI loopback 混流 / mic=dshow / none），stdin 发 q 优雅停止。
// 以图搜图：百度 graph 直传；失败兜底复制图片到剪贴板并打开引擎页手动上传。
const readline = require('readline')
const fs = require('fs')
const path = require('path')
const os = require('os')
const http = require('http')
const { spawn, spawnSync } = require('child_process')

const CONFIG_BASE = process.env.APPDATA ||
  (process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'))
const DATA_DIR = path.join(
  CONFIG_BASE,
  'NowQsVRMCompanion', 'plugin-data', 'nowqs.screen',
)
const SHOTS_DIR = path.join(DATA_DIR, 'shots')
const REC_DIR = path.join(DATA_DIR, 'recordings')
const BIN_DIR = path.join(DATA_DIR, 'bin')
const EXE = path.join(BIN_DIR, 'screencap.exe')
const CS_SRC = path.join(__dirname, 'cs', 'ScreenCap.cs')
// 记录 127：Linux 移植——原生 C# 组件仅 Windows；Linux X11 走 ffmpeg/x11grab，
// Wayland 走 xdg-desktop-portal Screenshot（记录 133：GNOME 41+ 旧 dbus AccessDenied），
// GNOME dbus/grim 兜底，tesseract、xclip/wl-copy、xdg-open，选区覆盖层走宿主全屏子页。
// 记录 218：macOS 移植——screencapture + osascript（NSScreen/NSEvent 显示器与光标、
// 剪贴板 PNG、另存对话框）+ JXA Vision OCR + pbcopy + open，选区覆盖层复用宿主全屏子页。
const IS_WIN = process.platform === 'win32'
const IS_LINUX = process.platform === 'linux'
const IS_MAC = process.platform === 'darwin'
const IS_WAYLAND = IS_LINUX && !!(process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland')
const DATA_FILE = path.join(DATA_DIR, 'data.json')

// 贴图窗口边框/标题栏/工具条/内边距的估算高度宽度（与 ui/index.html 保持一致）
const CHROME_W = 48
const CHROME_H = 132
const MAX_SHOTS = 100
const MAX_RECORDINGS = 20
const MAX_REC_MS = 10 * 60 * 1000 // 单次录屏上限 10 分钟，防失控大文件

let config = {}
let state = { seq: 1, vseq: 1, shots: [], recordings: [], prefs: { panelTopmost: false, autoPin: true, autoCopy: true, recSource: 'system', autoAction: 'none', camDevice: '', vbOn: false, vbKey: '#00FF00', vbTol: 0.3, vbBg: '#20243c', cursorHint: false, keyHint: false, opacity: {}, size: {}, zoom: {} } }
let outSeq = 1
let busy = false
const activeChildren = new Set() // 并发 runExe 子进程集合：退出只删自身，shutdown 全杀，免单槽互覆漏杀孤儿
let rec = null // 进行中的录屏 {child,audioChild,id,file,w,h,mode,source,startedAt,timer,stopping,err,...}

const rl = readline.createInterface({ input: process.stdin, terminal: false })

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }
function log(m) { process.stderr.write(`[nowqs.screen] ${m}\n`) }

function load() {
  try {
    const s = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
    const prefs = { panelTopmost: false, autoPin: true, autoCopy: true, recSource: 'system', autoAction: 'none', opacity: {}, size: {}, zoom: {}, ...(s.prefs && typeof s.prefs === 'object' ? s.prefs : {}) }
    // 旧版「框选后 → 自动复制」并入独立的 autoCopy（默认开启），迁移旧数据免重复复制。
    if (prefs.autoAction === 'copy') prefs.autoAction = 'none'
    state = {
      seq: Number(s.seq) || 1,
      vseq: Number(s.vseq) || 1,
      shots: Array.isArray(s.shots) ? s.shots : [],
      recordings: Array.isArray(s.recordings) ? s.recordings : [],
      prefs,
    }
  } catch { /* 首次运行 */ }
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const tmp = DATA_FILE + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, DATA_FILE)
}

function now() { return Date.now() }
function pad(n) { return String(n).padStart(2, '0') }
function fmt(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)) }

function parseArgs(text) {
  const t = String(text || '').trim()
  if (!t) return {}
  try {
    const v = JSON.parse(t)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v
  } catch { /* 纯文本回退 */ }
  return { _raw: t }
}

function findShot(id) { return state.shots.find((x) => x.id === id) }
function shotPath(s) { return path.join(SHOTS_DIR, s.file) }
function findRec(id) { return state.recordings.find((x) => x.id === id) }
function recPath(r) { return path.join(REC_DIR, r.file) }
function cleanPrefs(id) {
  if (state.prefs.opacity) delete state.prefs.opacity[id]
  if (state.prefs.size) delete state.prefs.size[id]
  if (state.prefs.zoom) delete state.prefs.zoom[id]
}

// ---------- 截屏组件（C# → csc.exe 编译缓存） ----------

function ensureExe() {
  const srcMtime = fs.statSync(CS_SRC).mtimeMs
  try {
    if (fs.statSync(EXE).mtimeMs >= srcMtime) return EXE
  } catch { /* 未编译 */ }
  fs.mkdirSync(BIN_DIR, { recursive: true })
  const windir = process.env.WINDIR || 'C:\\Windows'
  const cscCandidates = [
    path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ]
  const csc = cscCandidates.find((p) => fs.existsSync(p))
  if (!csc) throw new Error(tr('未找到 .NET Framework csc.exe，无法编译截屏组件', '.NET Framework csc.exe not found; cannot compile the screen-capture component'))
  // WinRT 引用：OCR 用 Completed 回调等待异步，无需 System.Runtime.WindowsRuntime；
  // 部分机器只有拆分 winmd（无统一 Windows.winmd），两种布局都兼容。
  const wm = path.join(windir, 'System32', 'WinMetadata')
  const refs = ['/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Runtime.dll']
  const split = ['Foundation', 'Storage', 'Graphics', 'Media', 'Globalization']
    .map((n) => path.join(wm, 'Windows.' + n + '.winmd'))
  if (split.every((p) => fs.existsSync(p))) {
    for (const p of split) refs.push('/r:' + p)
  } else {
    const unified = path.join(wm, 'Windows.winmd')
    if (!fs.existsSync(unified)) throw new Error(tr('未找到 WinMetadata（Windows OCR 组件缺失）', 'WinMetadata not found (Windows OCR components missing)'))
    refs.push('/r:' + unified)
  }
  const tmpExe = EXE + '.' + process.pid + '.tmp'
  const r = spawnSync(csc, [
    '/nologo', '/target:winexe', '/optimize+',
    '/out:' + tmpExe, ...refs, CS_SRC,
  ], { encoding: 'utf8', timeout: 60000, windowsHide: true })
  if (r.status !== 0 || !fs.existsSync(tmpExe)) {
    try { fs.unlinkSync(tmpExe) } catch { /* 无 */ }
    throw new Error(tr('编译截屏组件失败：', 'Failed to compile the screen-capture component: ') + String(r.stdout || '') + String(r.stderr || ''))
  }
  // 原子替换：编译超时被杀的半成品只落在 tmp，不污染 EXE（否则新 mtime 令损坏二进制被缓存永久复用）
  try {
    fs.renameSync(tmpExe, EXE)
  } catch (e) {
    try { fs.unlinkSync(tmpExe) } catch { /* 无 */ }
    throw new Error(tr('替换截屏组件失败（可能正在运行）：', 'Failed to replace the screen-capture component (may be running): ') + e.message)
  }
  log('screencap.exe compiled')
  return EXE
}

// 运行截屏组件，解析 stdout 最后一行 JSON。timeoutMs=0 表示不限时（选区/另存对话框）。
function runExe(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const exe = ensureExe()
    const child = spawn(exe, args, { windowsHide: true })
    activeChildren.add(child)
    let out = ''
    let err = ''
    let killed = false
    let timer = null
    if (timeoutMs > 0) {
      timer = setTimeout(() => { killed = true; try { child.kill() } catch { /* 已退出 */ } }, timeoutMs)
    }
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => {
      if (timer) clearTimeout(timer)
      activeChildren.delete(child)
      reject(new Error(tr('截屏组件启动失败：', 'Screen-capture component failed to start: ') + e.message))
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      activeChildren.delete(child)
      if (killed) { reject(new Error(tr('截屏超时', 'Screen capture timed out'))); return }
      const lines = out.split(/\r?\n/).filter((l) => l.trim())
      const last = lines[lines.length - 1] || ''
      let json = null
      try { json = JSON.parse(last) } catch { /* 非 JSON */ }
      if (!json) {
        reject(new Error(tr(`截屏组件无输出（code=${code}）${err ? '：' + err.slice(0, 200) : ''}`, `No output from screen-capture component (code=${code})${err ? ': ' + err.slice(0, 200) : ''}`)))
        return
      }
      if (json.error) { reject(new Error(json.error)); return }
      resolve(json)
    })
  })
}

function toast(text) {
  send({ id: outSeq++, method: 'notify', params: { text, speak: false, chat: false } })
}

// 宿主主动请求带响应关联（open 全屏落位矩形等）；宿主对插件请求回 {id,result/error}。
const hostPending = new Map()
function hostCall(method, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = outSeq++
    const timer = setTimeout(() => {
      hostPending.delete(id)
      reject(new Error(tr('宿主请求超时：', 'Host request timed out: ') + method))
    }, timeoutMs || 10000)
    hostPending.set(id, { resolve, reject, timer })
    send({ id, method, params })
  })
}

function pinSize(s) {
  const saved = (state.prefs.size || {})[s.id]
  if (Array.isArray(saved) && saved.length === 2) return { width: saved[0], height: saved[1] }
  const scale = s.scale || 1
  return {
    width: clamp(Math.round(s.w / scale) + CHROME_W, 260, 1600),
    height: clamp(Math.round(s.h / scale) + CHROME_H, 260, 1200),
  }
}

function openPin(s) {
  const sz = pinSize(s)
  send({
    id: outSeq++,
    method: 'open',
    params: { page: 'pin', kind: 'shot', id: s.id, title: tr(`贴图 · ${s.id}（${s.w}×${s.h}）`, `Pin · ${s.id} (${s.w}×${s.h})`), width: sz.width, height: sz.height },
  })
}

function openOcr(s) {
  send({
    id: outSeq++,
    method: 'open',
    params: { page: 'ocr', kind: 'shot', id: s.id, title: tr(`识字 · ${s.id}`, `OCR · ${s.id}`), width: 560, height: 480 },
  })
}

function sendTranslate(text) {
  send({ id: outSeq++, method: 'translate', params: { text } })
}

// 记录 147：Linux GUI 子进程（VLC 等 Qt 播放器走 xcb/XWayland）需 XAUTHORITY，否则
// "Authorization required, but no authorization protocol specified" 建不了窗→播放器一开就关。
// SSH/systemd 拉起 app 常漏 XAUTHORITY（gnome-shell environ 无它，仅在 systemctl --user 会话环境）
// →主动发现 mutter Xwayland auth 文件补上，免依赖 app 启动环境（正常桌面/SSH 拉起都稳）。
function linuxXauthority() {
  if (process.env.XAUTHORITY) return process.env.XAUTHORITY
  try {
    const uid = typeof process.getuid === 'function' ? process.getuid() : null
    const dir = uid != null ? `/run/user/${uid}` : (process.env.XDG_RUNTIME_DIR || '')
    if (dir) {
      const f = fs.readdirSync(dir).find((n) => n.startsWith('.mutter-Xwaylandauth.'))
      if (f) return path.join(dir, f)
    }
  } catch { /* 无 Xwayland auth 目录 */ }
  return process.env.HOME ? path.join(process.env.HOME, '.Xauthority') : ''
}
function openUrl(url) {
  if (IS_MAC) {
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' })
    child.unref()
    return
  }
  if (IS_LINUX) {
    const env = Object.assign({}, process.env)
    const xa = linuxXauthority()
    if (xa) env.XAUTHORITY = xa
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore', env })
    child.unref()
    return
  }
  // explorer 开 URL/文件夹不能带 windowsHide（CREATE_NO_WINDOW 会吞掉窗口，实测打不开）
  const child = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' })
  child.unref()
}

// ---------- Linux 原生能力助手（记录 127） ----------
function shSync(cmd, args, opts) {
  return spawnSync(cmd, args, Object.assign({ encoding: 'utf8', timeout: 15000 }, opts || {}))
}

// X11 显示器列表（xrandr）；Wayland 不用（捕获走 dbus/grim 整屏）。
function linuxMonitors() {
  const r = shSync('xrandr', ['--current'])
  if (r.status !== 0) return []
  const mons = []
  for (const line of String(r.stdout || '').split('\n')) {
    const m = /^(\S+) connected (primary )?(\d+)x(\d+)\+(\d+)\+(\d+)/.exec(line)
    if (m) mons.push({ name: m[1], primary: !!m[2], w: +m[3], h: +m[4], x: +m[5], y: +m[6] })
  }
  return mons
}

function linuxCursorMonitor() {
  const mons = linuxMonitors()
  if (!mons.length) return null
  const xd = shSync('xdotool', ['getmouselocation', '--shell'], { timeout: 3000 })
  if (xd.status === 0) {
    const mx = /X=(\d+)/.exec(String(xd.stdout || ''))
    const my = /Y=(\d+)/.exec(String(xd.stdout || ''))
    if (mx && my) {
      const cx = +mx[1], cy = +my[1]
      const hit = mons.find((m) => cx >= m.x && cy >= m.y && cx < m.x + m.w && cy < m.y + m.h)
      if (hit) return hit
    }
  }
  return mons.find((m) => m.primary) || mons[0]
}

// 记录 133：xdg-desktop-portal Screenshot（非交互静默整屏）。GNOME 41+（实测 50.1）旧
// org.gnome.Shell.Screenshot 一律 AccessDenied，portal 是唯一通用路径（GNOME/KDE/wlroots）。
// Request/Response 异步信号须先订阅后调用，用 python3-gi（GNOME 桌面基础组件）一次性助手；
// portal 原图落 ~/Pictures，复制后删原件防堆积。python3/gi 缺失时回退旧 dbus/grim。
const PORTAL_SHOT_PY = `
import sys, os, shutil, urllib.parse
import gi
gi.require_version('Gio', '2.0')
gi.require_version('GLib', '2.0')
from gi.repository import Gio, GLib
out = sys.argv[1]
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()
result = {'code': -1, 'uri': ''}
def on_response(conn, sender, path, iface, signal, params, user_data):
    code, results = params.unpack()
    result['code'] = code
    result['uri'] = results.get('uri', '')
    loop.quit()
bus.signal_subscribe('org.freedesktop.portal.Desktop', 'org.freedesktop.portal.Request',
                     'Response', None, None, 0, on_response, None)
opts = {'handle_token': GLib.Variant('s', 'nqc%d' % os.getpid()),
        'interactive': GLib.Variant('b', False),
        'modal': GLib.Variant('b', False)}
bus.call_sync('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop',
              'org.freedesktop.portal.Screenshot', 'Screenshot',
              GLib.Variant('(sa{sv})', ('', opts)), None, 0, 15000, None)
def on_timeout():
    loop.quit()
    return False
GLib.timeout_add_seconds(15, on_timeout)
loop.run()
if result['code'] != 0 or not result['uri'].startswith('file://'):
    sys.stderr.write('portal failed code=%s uri=%s\\n' % (result['code'], result['uri']))
    sys.exit(1)
src = urllib.parse.unquote(result['uri'][7:])
shutil.copy(src, out)
try:
    os.unlink(src)
except OSError:
    pass
`
// 记录 144：Linux 录屏画面后端——Wayland GNOME=org.gnome.Shell.Screencast（138 取证同后端，
// 实机 GNOME 50.1 默认 pipeline 即 h264/mp4，探针实锤；自定义 pipeline 反而 AllPipelinesFailed）。
// 常驻 python 保持 D-Bus 连接（gdbus call 退出即断→shell 自动停录，138 坑）；stdin q→StopScreencast。
// 文件名 shell 自动追加 .mp4→传无扩展名基名；w=0 走整屏 Screencast。X11 走 ffmpeg x11grab（另分支）。
const REC_PY = `
import sys, os
import gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib
base, x, y, w, h = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()
opts = {'draw-cursor': GLib.Variant('b', True)}
try:
    if w > 0:
        r = bus.call_sync('org.gnome.Shell.Screencast', '/org/gnome/Shell/Screencast',
                          'org.gnome.Shell.Screencast', 'ScreencastArea',
                          GLib.Variant('(iiiisa{sv})', (x, y, w, h, base, opts)), None, 0, 10000, None)
    else:
        r = bus.call_sync('org.gnome.Shell.Screencast', '/org/gnome/Shell/Screencast',
                          'org.gnome.Shell.Screencast', 'Screencast',
                          GLib.Variant('(sa{sv})', (base, opts)), None, 0, 10000, None)
    ok, used = r.unpack()
    if not ok:
        print('{"error":"screencast refused"}', flush=True)
        sys.exit(1)
    print('{"ok":true,"used":%s}' % __import__('json').dumps(used), flush=True)
except Exception as e:
    print('{"error":%s}' % __import__('json').dumps(str(e)), flush=True)
    sys.exit(1)
def do_stop():
    try:
        bus.call_sync('org.gnome.Shell.Screencast', '/org/gnome/Shell/Screencast',
                      'org.gnome.Shell.Screencast', 'StopScreencast', None, None, 0, 8000, None)
    except Exception:
        pass
    loop.quit()
    return False
import threading
def stdin_watch():
    for line in sys.stdin:
        if line.strip() == 'q':
            GLib.idle_add(do_stop)
            return
threading.Thread(target=stdin_watch, daemon=True).start()
GLib.timeout_add_seconds(600, do_stop)  # 兜底上限（插件 10 分钟帽先触发）
loop.run()
`
// 记录 133：捕获链诊断落盘（live sidecar stderr 被宿主缓冲不入 app.log，另写文件便于 SSH 取证）
function capDbg(m) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.appendFileSync(path.join(DATA_DIR, 'capture-debug.log'), new Date().toISOString() + ' ' + m + '\n')
  } catch { /* 诊断尽力而为 */ }
}

function linuxPortalShot(outPath) {
  // 记录 149：桌面双击拉起 app 时 sidecar 子进程落 app-gnome-<id>-<pid>.scope cgroup→portal
  // 据此解析 app id 走截屏权限弹窗→gnome-shell 以「Only the focused app is allowed to show a
  // system access dialog」拒弹（WebKit 窗焦点映射不匹配）→Response code=2 全链失败（实机
  // journal 实锤；SSH 拉起无 app id 则静默成功）。systemd-run --user --scope 把 helper 放入
  // user manager scope（无 app id，等同终端/SSH 静默路径，探针实证 code=0）；--scope 继承
  // 调用者 env 并同步等待。systemd-run 缺失（非 systemd 发行版）回退直跑。
  let r = shSync('systemd-run', ['--user', '--scope', '--quiet', 'python3', '-c', PORTAL_SHOT_PY, outPath], { timeout: 25000 })
  if (r.error || r.status === 127) r = shSync('python3', ['-c', PORTAL_SHOT_PY, outPath], { timeout: 25000 })
  if (r.status !== 0 || !fs.existsSync(outPath)) {
    log('portal shot failed status=' + r.status + ' err=' + (r.error && r.error.message || '') + ' stderr=' + String(r.stderr || '').slice(-300))
    capDbg('portal failed status=' + r.status + ' err=' + (r.error && r.error.message || '') + ' stderr=' + String(r.stderr || '').slice(-400))
  } else {
    capDbg('portal ok bytes=' + (fs.existsSync(outPath) ? fs.statSync(outPath).size : 0))
  }
  return r.status === 0 && fs.existsSync(outPath)
}

// 整屏冻结帧：X11=ffmpeg x11grab 单帧；Wayland=portal 优先、旧 GNOME dbus/grim（wlroots）兜底。
function linuxGrabFull(outPath, mon) {
  if (!IS_WAYLAND) {
    if (!mon) throw new Error(tr('未检测到 X11 显示器（xrandr 失败；Wayland 会话请确认 WAYLAND_DISPLAY）', 'No X11 monitor detected (xrandr failed; on Wayland check WAYLAND_DISPLAY)'))
    const disp = process.env.DISPLAY || ':0'
    const r = shSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'x11grab', '-video_size', mon.w + 'x' + mon.h, '-framerate', '1', '-i', disp + '+' + mon.x + ',' + mon.y, '-frames:v', '1', '-y', outPath], { timeout: 20000 })
    if (r.status !== 0 || !fs.existsSync(outPath)) throw new Error(tr('截屏失败（ffmpeg x11grab，需 ffmpeg 在 PATH）：', 'Capture failed (ffmpeg x11grab; ffmpeg must be in PATH): ') + String(r.stderr || r.error || '').slice(-200))
    return { x: mon.x, y: mon.y, w: mon.w, h: mon.h, scale: 1 }
  }
  if (linuxPortalShot(outPath)) {
    const sz = probeSize(outPath) || { w: 0, h: 0 }
    return { x: 0, y: 0, w: sz.w, h: sz.h, scale: 1 }
  }
  const g = shSync('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell.Screenshot', '--object-path', '/org/gnome/Shell/Screenshot', '--method', 'org.gnome.Shell.Screenshot.Screenshot', 'false', 'false', outPath], { timeout: 20000 })
  if (g.status === 0 && fs.existsSync(outPath)) {
    const sz = probeSize(outPath) || { w: 0, h: 0 }
    return { x: 0, y: 0, w: sz.w, h: sz.h, scale: 1 }
  }
  log('legacy gnome dbus failed status=' + g.status + ' stderr=' + String(g.stderr || '').slice(-200))
  const gr = shSync('grim', [outPath], { timeout: 20000 })
  if (gr.status === 0 && fs.existsSync(outPath)) {
    const sz = probeSize(outPath) || { w: 0, h: 0 }
    return { x: 0, y: 0, w: sz.w, h: sz.h, scale: 1 }
  }
  log('grim failed status=' + gr.status + ' err=' + (gr.error && gr.error.message || ''))
  throw new Error(tr('Wayland 截屏需要 xdg-desktop-portal（python3-gi）、GNOME（gdbus）或 wlroots（grim）', 'Wayland capture requires xdg-desktop-portal (python3-gi), GNOME (gdbus) or wlroots (grim)'))
}

function linuxCopyImage(file) {
  const buf = fs.readFileSync(file)
  const xclip = ['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-i', file]]
  const wl = ['wl-copy', ['--type', 'image/png']]
  for (const [cmd, args] of (IS_WAYLAND ? [wl, xclip] : [xclip, wl])) {
    const r = spawnSync(cmd, args, { input: buf, timeout: 8000 })
    if (r.status === 0) return { ok: true }
  }
  throw new Error(tr('复制失败：需要 xclip（X11）或 wl-copy（Wayland）', 'Copy failed: needs xclip (X11) or wl-copy (Wayland)'))
}

function linuxCopyText(text) {
  const xclip = ['xclip', ['-selection', 'clipboard', '-i']]
  const wl = ['wl-copy', []]
  for (const [cmd, args] of (IS_WAYLAND ? [wl, xclip] : [xclip, wl])) {
    const r = spawnSync(cmd, args, { input: text, timeout: 8000 })
    if (r.status === 0) return { ok: true }
  }
  throw new Error(tr('复制失败：需要 xclip（X11）或 wl-copy（Wayland）', 'Copy failed: needs xclip (X11) or wl-copy (Wayland)'))
}

function linuxSaveAs(src, name) {
  const z = shSync('zenity', ['--file-save', '--filename=' + name], { timeout: 120000 })
  if (!z.error && z.status === 0 && String(z.stdout || '').trim()) {
    const dst = String(z.stdout).trim()
    fs.copyFileSync(src, dst)
    return { ok: true, path: dst }
  }
  if (!z.error && z.status !== 0) return { cancel: true } // zenity 存在但用户取消
  const pics = path.join(os.homedir(), 'Pictures')
  fs.mkdirSync(pics, { recursive: true })
  const dst = path.join(pics, name)
  fs.copyFileSync(src, dst)
  return { ok: true, path: dst, fallback: true }
}

function linuxOcr(file) {
  const list = shSync('tesseract', ['--list-langs'], { timeout: 8000 })
  if (list.error || list.status !== 0) throw new Error(tr('离线识字需要 tesseract（sudo apt install tesseract-ocr tesseract-ocr-chi-sim）', 'Offline OCR needs tesseract (sudo apt install tesseract-ocr tesseract-ocr-chi-sim)'))
  const langs = String(list.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  const lang = langs.includes('chi_sim') ? (langs.includes('eng') ? 'chi_sim+eng' : 'chi_sim') : (langs.includes('eng') ? 'eng' : (langs.filter((l) => l !== 'osd')[0] || 'eng'))
  const r = shSync('tesseract', [file, 'stdout', '-l', lang], { timeout: 25000 })
  if (r.status !== 0) throw new Error(tr('识字失败：', 'OCR failed: ') + String(r.stderr || '').slice(-200))
  return { text: String(r.stdout || '').trim(), lang }
}

// ---------- macOS 原生能力助手（记录 218） ----------
// 显示器/光标：JXA 读 NSScreen.screens / NSEvent.mouseLocation，统一转为主屏左上角原点的
// Y 向下逻辑点坐标（与 Wails / screencapture -R 一致）。screencapture 的 -R 使用逻辑点，
// Retina 输出像素为点的 scale 倍，登记 scale 供贴图窗按逻辑尺寸显示。
function macScreenInfo() {
  const js = "ObjC.import('AppKit');var a=$.NSScreen.screens;var n=Number(a.count);var s=[];var ph=0;for(var i=0;i<n;i++){var sc=a.objectAtIndex(i);var f=sc.frame;if(i===0)ph=f.size.height;s.push({i:i+1,x:f.origin.x,y:ph-(f.origin.y+f.size.height),w:f.size.width,h:f.size.height,scale:Number(sc.backingScaleFactor),primary:i===0});}var m=$.NSEvent.mouseLocation;JSON.stringify({screens:s,mouse:{x:m.x,y:ph-m.y}});"
  const r = shSync('osascript', ['-l', 'JavaScript', '-e', js], { timeout: 6000 })
  if (r.status !== 0) return null
  try {
    const j = JSON.parse(String(r.stdout || '').trim())
    if (j && Array.isArray(j.screens) && j.screens.length) return j
  } catch { /* 解析失败 */ }
  return null
}

function macCursorMonitor() {
  const info = macScreenInfo()
  if (!info) return null
  const mx = Number(info.mouse && info.mouse.x) || 0
  const my = Number(info.mouse && info.mouse.y) || 0
  const hit = info.screens.find((s) => mx >= s.x && my >= s.y && mx < s.x + s.w && my < s.y + s.h)
  return hit || info.screens.find((s) => s.primary) || info.screens[0]
}

function macPermHint() {
  return tr(
    'macOS 首次使用需授权屏幕录制：打开「系统设置 → 隐私与安全性 → 屏幕录制」，勾选 NowQsVRMCompanion 后重启应用',
    'macOS needs Screen Recording permission on first use: open System Settings → Privacy & Security → Screen Recording, enable NowQsVRMCompanion, then restart the app'
  )
}

// 记录 218 增补：屏幕录制授权预检（CGPreflightScreenCaptureAccess，不弹窗、不修改系统设置）。
// JXA 需 bindFunction 绑定 CoreGraphics C 函数；结果缓存 5s 避免面板 2s 轮询反复拉起 osascript。
// 返回 true/false；探测失败返回 null（面板此时保守显示授权提示）。
let macPermCache = { t: 0, ok: null }
function macScreenPerm(force) {
  if (!IS_MAC) return null
  const now = Date.now()
  if (!force && macPermCache.ok !== null && now - macPermCache.t < 5000) return macPermCache.ok
  const js = "ObjC.import('CoreGraphics');ObjC.bindFunction('CGPreflightScreenCaptureAccess',['bool',[]]);String($.CGPreflightScreenCaptureAccess())"
  const r = shSync('osascript', ['-l', 'JavaScript', '-e', js], { timeout: 6000 })
  let ok = null
  if (r.status === 0) {
    const out = String(r.stdout || '').trim().toLowerCase()
    if (out === 'true' || out === '1') ok = true
    else if (out === 'false' || out === '0') ok = false
  }
  if (ok !== macPermCache.ok) {
    const detail = String((r.stderr || '') + (r.error && r.error.message || '')).trim().replace(/\s+/g, ' ').slice(-200)
    capDbg('mac screen perm=' + String(ok) + (ok === null ? ' status=' + r.status + ' detail=' + detail : ''))
  }
  macPermCache = { t: now, ok }
  return ok
}

function macCaptureError(detail) {
  const d = detail ? String(detail).trim().replace(/\s+/g, ' ').slice(-200) : ''
  return new Error(tr('截屏失败：', 'Capture failed: ') + macPermHint() + (d ? '（' + d + '）' : ''))
}

function macGrabFull(outPath, mon) {
  const m = mon || macCursorMonitor()
  if (!m) throw new Error(tr('未检测到 macOS 显示器信息（osascript/NSScreen 查询失败）', 'Could not query macOS displays (osascript/NSScreen failed)'))
  const x = Math.round(Number(m.x) || 0)
  const y = Math.round(Number(m.y) || 0)
  const w = Math.max(1, Math.round(Number(m.w) || 0))
  const h = Math.max(1, Math.round(Number(m.h) || 0))
  const r = shSync('/usr/sbin/screencapture', ['-x', '-t', 'png', '-R', `${x},${y},${w},${h}`, outPath], { timeout: 25000 })
  let sz = null
  try { if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) sz = probeSize(outPath) } catch { sz = null }
  if (r.status !== 0 || !sz || !sz.w || !sz.h) {
    const detail = String((r.stderr || '') + (r.stdout || '')).trim() || (r.error && r.error.message) || ''
    capDbg('mac capture failed status=' + r.status + ' detail=' + detail)
    macPermCache.t = 0 // 授权状态可能变化（被撤销），下次查询强制重新预检
    try { fs.unlinkSync(outPath) } catch { /* 无 */ }
    throw macCaptureError(detail)
  }
  const scale = Math.round((sz.w / w) * 100) / 100 || 1
  capDbg(`mac capture ok mon=${x},${y},${w}x${h} px=${sz.w}x${sz.h} scale=${scale}`)
  return { x, y, w: sz.w, h: sz.h, scale }
}

function macCopyImage(file) {
  // osascript 以 argv 传路径，避免空格/引号/中文转义问题；写入 public.png 剪贴板类型。
  const r = shSync('osascript', [
    '-e', 'on run argv',
    '-e', 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)',
    '-e', 'end run', file,
  ], { timeout: 15000 })
  if (r.status === 0) return { ok: true }
  throw new Error(tr('复制失败：', 'Copy failed: ') + String(r.stderr || (r.error && r.error.message) || '').trim().slice(-200))
}

function macCopyText(text) {
  const r = spawnSync('pbcopy', [], { input: text, timeout: 8000 })
  if (r.status === 0) return { ok: true }
  throw new Error(tr('复制失败：pbcopy 不可用', 'Copy failed: pbcopy unavailable'))
}

function macSaveAs(src, name) {
  const r = shSync('osascript', [
    '-e', 'on run argv',
    '-e', 'set f to choose file name with prompt "另存截屏 / Save screenshot" default name (item 1 of argv)',
    '-e', 'return POSIX path of f',
    '-e', 'end run', name,
  ], { timeout: 0 })
  if (r.error) throw new Error(tr('另存失败：', 'Save-as failed: ') + r.error.message)
  if (r.status !== 0) {
    const err = String(r.stderr || '')
    if (/-128|User canceled|用户已取消|cancelled|canceled/i.test(err)) return { cancel: true }
    throw new Error(tr('另存失败：', 'Save-as failed: ') + err.trim().slice(-200))
  }
  const dst = String(r.stdout || '').trim()
  if (!dst) return { cancel: true }
  fs.copyFileSync(src, dst)
  return { ok: true, path: dst }
}

// 离线 OCR：系统自带 Vision（VNRecognizeTextRequest），中英混排，无需第三方依赖。
const MAC_OCR_JS = `ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('Vision');
function run(argv) {
  try {
    var url = $.NSURL.fileURLWithPath(argv[0]);
    var handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $());
    var req = $.VNRecognizeTextRequest.alloc.init;
    req.recognitionLevel = 0;
    req.usesLanguageCorrection = true;
    req.recognitionLanguages = ['zh-Hans', 'zh-Hant', 'en-US'];
    var err = Ref();
    var ok = handler.performRequestsError($.NSArray.arrayWithObject(req), err);
    if (!ok) return JSON.stringify({ error: 'Vision perform failed: ' + err[0] });
    var res = req.results;
    var n = res ? Number(res.count) : 0;
    var lines = [];
    for (var i = 0; i < n; i++) {
      var ob = res.objectAtIndex(i);
      var cands = ob.topCandidates(1);
      if (!cands || Number(cands.count) < 1) continue;
      lines.push(ObjC.unwrap(cands.objectAtIndex(0).string));
    }
    return JSON.stringify({ text: lines.join('\\n'), lang: 'zh-Hans+en-US' });
  } catch (e) {
    return JSON.stringify({ error: String(e) });
  }
}
`

function macOcr(file) {
  fs.mkdirSync(BIN_DIR, { recursive: true })
  const jsPath = path.join(BIN_DIR, 'ocr-macos.js')
  try {
    if (!fs.existsSync(jsPath) || fs.readFileSync(jsPath, 'utf8') !== MAC_OCR_JS) fs.writeFileSync(jsPath, MAC_OCR_JS)
  } catch (e) {
    throw new Error(tr('识字失败：无法写入 OCR 助手（', 'OCR failed: cannot write the OCR helper (') + e.message + ')')
  }
  const r = shSync('osascript', ['-l', 'JavaScript', jsPath, file], { timeout: 30000 })
  if (r.error) throw new Error(tr('识字失败：', 'OCR failed: ') + r.error.message)
  const out = String(r.stdout || '').trim()
  let j = null
  try { j = JSON.parse(out) } catch { /* 非 JSON */ }
  if (r.status !== 0 || !j || j.error) {
    throw new Error(tr('识字失败：', 'OCR failed: ') + String((j && j.error) || r.stderr || out || '').trim().slice(-200))
  }
  return { text: String(j.text || '').trim(), lang: j.lang || 'zh-Hans+en-US' }
}

// 统一剪贴板/另存/OCR 入口：Windows 走 C# 组件，Linux/macOS 走上述助手。
function copyImage(file) {
  if (IS_MAC) return Promise.resolve().then(() => macCopyImage(file))
  return IS_LINUX ? Promise.resolve().then(() => linuxCopyImage(file)) : runExe(['copy', file], 10000)
}
function copyTextFile(tmp) {
  if (IS_MAC) return Promise.resolve().then(() => macCopyText(fs.readFileSync(tmp, 'utf8')))
  return IS_LINUX ? Promise.resolve().then(() => linuxCopyText(fs.readFileSync(tmp, 'utf8'))) : runExe(['copytext', tmp], 10000)
}
function ocrFile(file) {
  if (IS_MAC) return Promise.resolve().then(() => macOcr(file))
  return IS_LINUX ? Promise.resolve().then(() => linuxOcr(file)) : runExe(['ocr', file], 25000)
}

// ---------- 录屏（ffmpeg gdigrab 画面 + 声音来源 system/mic/both/none；camera 模式录摄像头） ----------
// system=C# WASAPI loopback 抓系统播放声（原始 s16le PCM），停止后与画面 ffmpeg 混流 aac；
// both=系统 PCM + 麦克风 PCM 双路 amix；mic=ffmpeg dshow 单进程直录；none=仅画面。stdin 发 q 优雅停止；混流后删临时文件。
// 实测：WASAPI loopback 为端点音量后信号——系统静音时录到无声（audiostate 检测并气泡提示）。

// i18n（中/英）：language 由 initialize 下发，ui.language-changed 事件活刷新；
// VRC_LANG 随 spawn 继承给 screencap.exe（C# 覆盖层/工具栏按启动时语言取文案）
let LANG = 'zh'
const tr = (zh, en) => (LANG === 'en' ? en : zh)
function setLang(v) { LANG = v === 'en' ? 'en' : 'zh'; process.env.VRC_LANG = LANG }

const REC_SOURCES = ['system', 'mic', 'both', 'none']
function recSource() {
  const s = state.prefs.recSource
  return REC_SOURCES.indexOf(s) >= 0 ? s : 'system'
}
function sourceLabel(s) {
  return s === 'system' ? tr('系统声音', 'System audio') : s === 'mic' ? tr('麦克风', 'Microphone') : s === 'both' ? tr('系统+麦克风', 'System + mic') : tr('无声', 'No audio')
}

function stopRec() {
  if (!rec || rec.stopping) return
  rec.stopping = true
  if (rec.timer) clearTimeout(rec.timer)
  try { rec.child.stdin.write('q\n') } catch { /* 已退出 */ }
  if (rec.audioChild) { try { rec.audioChild.stdin.write('q\n') } catch { /* 已退出 */ } }
  if (rec.micChild) { try { rec.micChild.stdin.write('q\n') } catch { /* 已退出 */ } }
  stopOverlay(rec)
  stopMouse(rec)
  stopBar(rec)
}

// 录屏工具栏/选框进程：stdin q 优雅退出；500ms 推计时（id/sec/stopping）。
function stopBar(mine) {
  if (mine.barTimer) { clearInterval(mine.barTimer); mine.barTimer = null }
  if (mine.barChild) { try { mine.barChild.stdin.write('q\n') } catch { /* 已退出 */ } }
}

// 录屏覆盖层（光标高亮/击键浮显，偏好默认关）：透明穿透置顶窗，gdigrab 原样录进画面；
// 钩子只读不拦截、击键仅浮显不写盘；stdin q 优雅退出。启动失败不阻断录屏。
function startOverlay(mine) {
  if (IS_LINUX) return // 记录 144：光标/击键覆盖层为 C# 组件，Linux 待移植（偏好开关在 Linux 工具栏不显示）
  if (!state.prefs.cursorHint && !state.prefs.keyHint) return
  try {
    const exe = ensureExe()
    const c = spawn(exe, ['recoverlay', state.prefs.cursorHint ? '1' : '0', state.prefs.keyHint ? '1' : '0'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    mine.overlayChild = c
    c.on('error', (e) => { mine.overlayChild = null; log('rec overlay start failed: ' + e.message) })
    c.on('close', () => { if (mine.overlayChild === c) mine.overlayChild = null })
  } catch (e) { log('rec overlay start failed: ' + e.message) }
}
function stopOverlay(mine) {
  if (mine && mine.overlayChild) { try { mine.overlayChild.stdin.write('q\n') } catch { /* 已退出 */ } }
}

// 鼠标轨迹（导出自动缩放聚焦用）：mousetrack 轮询写 id.mouse.csv；camera 无屏幕光标不记。
// 启动失败不阻断录屏；停止全路径同 overlay。轨迹随录屏登记/删除，崩溃孤儿启动时清。
function startMouseTrack(mine, rect) {
  if (IS_LINUX) return // 记录 144：鼠标轨迹为 C# 组件，Linux 待移植（导出自动缩放不可用）
  mine.ox = rect.x
  mine.oy = rect.y
  mine.mouseFile = path.join(REC_DIR, mine.id + '.mouse.csv')
  try {
    const exe = ensureExe()
    const c = spawn(exe, ['mousetrack', mine.mouseFile], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    mine.mouseChild = c
    c.on('error', (e) => { mine.mouseChild = null; log('mouse track start failed: ' + e.message) })
    c.on('close', () => { if (mine.mouseChild === c) mine.mouseChild = null })
  } catch (e) { log('mouse track start failed: ' + e.message) }
}
function stopMouse(mine) {
  if (mine && mine.mouseChild) { try { mine.mouseChild.stdin.write('q\n') } catch { /* 已退出 */ } }
}

function registerRec(r) {
  state.recordings.unshift(r)
  while (state.recordings.length > MAX_RECORDINGS) {
    const old = state.recordings.pop()
    try { fs.unlinkSync(recPath(old)) } catch { /* 已不存在 */ }
    if (old.mouse) { try { fs.unlinkSync(path.join(REC_DIR, old.mouse)) } catch { /* 已不存在 */ } }
  }
  save()
}

// dshow 音频采集设备名（麦克风）；本机无 Stereo Mix/loopback 设备，系统声音走 C# WASAPI。
function listMicDevices() {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  const out = String(r.stderr || '') + String(r.stdout || '')
  const names = []
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/"([^"]+)"\s*\(audio\)/)
    if (m) names.push(m[1])
  }
  return names
}

// dshow 视频采集设备名（摄像头）；面板下拉与 camera 模式共用。
function listVideoDevices() {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  const out = String(r.stderr || '') + String(r.stdout || '')
  const names = []
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/"([^"]+)"\s*\(video\)/)
    if (m) names.push(m[1])
  }
  return names
}

// 摄像头实际输出尺寸（登记用）；ffprobe 缺失时回退纯 Node 解析 PNG IHDR（记录 133）。
function probeSize(file) {
  try {
    const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    const m = String(r.stdout || '').trim().match(/(\d+)[,\s]+(\d+)/)
    if (m) return { w: Number(m[1]), h: Number(m[2]) }
  } catch { /* ffprobe 不可用 */ }
  try {
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(24)
    fs.readSync(fd, buf, 0, 24, 0)
    fs.closeSync(fd)
    if (buf.readUInt32BE(0) === 0x89504e47 && buf.toString('ascii', 12, 16) === 'IHDR') {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
    }
  } catch { /* 非 PNG 或不可读 */ }
  return null
}

// 容器时长（秒，编辑器入出点/进度用）；ffprobe 缺失回退登记时长。
function probeDuration(file) {
  try {
    const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    const n = Number(String(r.stdout || '').trim())
    if (Number.isFinite(n) && n > 0) return n
  } catch { /* ffprobe 不可用 */ }
  return 0
}

// 音频轨时长（秒）：PCM 起停与画面有零点几秒差，多段 trim 出点须夹到音频时长保音画同步。
function probeAudioDur(file) {
  try {
    const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file], { encoding: 'utf8', timeout: 5000, windowsHide: true })
    const n = Number(String(r.stdout || '').trim())
    if (Number.isFinite(n) && n > 0) return n
  } catch { /* ffprobe 不可用 */ }
  return 0
}

// ---------- 编辑器媒体服务：仅 127.0.0.1 + 登记文件白名单 + Range（video _seek） ----------
const MIME = { mp4: 'video/mp4', webm: 'video/webm', gif: 'image/gif', webp: 'image/webp', apng: 'image/apng', avif: 'image/avif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' }
let mediaPort = 0
// 流式发送登记文件：读流 error 必须接住（否则未捕获 error 事件崩溃整个插件）；客户端断开即销毁读流释放 fd。
function pipeFile(file, opts, res) {
  const src = opts ? fs.createReadStream(file, opts) : fs.createReadStream(file)
  src.on('error', () => { try { res.destroy() } catch { /* 已断 */ } })
  res.on('close', () => { try { src.destroy() } catch { /* 已销毁 */ } })
  src.pipe(res)
}
function startMediaServer() {
  const srv = http.createServer((req, res) => {
    try {
      const m = /^\/media\/([vs]\d+\.[a-z0-9]+)$/.exec(String(req.url || '').split('?')[0])
      if (!m) { res.writeHead(404); res.end(); return }
      const name = m[1]
      const isRec = name[0] === 'v'
      const entry = isRec ? state.recordings.find((r) => r.file === name) : state.shots.find((s) => s.file === name)
      if (!entry) { res.writeHead(404); res.end(); return }
      const file = path.join(isRec ? REC_DIR : SHOTS_DIR, name)
      const st = fs.statSync(file)
      const type = MIME[path.extname(name).slice(1)] || 'application/octet-stream'
      const range = req.headers.range
      if (range) {
        const mm = /bytes=(\d*)-(\d*)/.exec(range)
        let s0 = mm && mm[1] ? Number(mm[1]) : 0
        let e0 = mm && mm[2] ? Number(mm[2]) : st.size - 1
        if (mm && !mm[1] && mm[2]) { s0 = Math.max(0, st.size - Number(mm[2])); e0 = st.size - 1 }
        if (s0 >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return }
        e0 = Math.min(e0, st.size - 1)
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${s0}-${e0}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': e0 - s0 + 1 })
        pipeFile(file, { start: s0, end: e0 }, res)
      } else {
        res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': st.size })
        pipeFile(file, null, res)
      }
    } catch { try { res.writeHead(500); res.end() } catch { /* 已断 */ } }
  })
  srv.on('error', () => { mediaPort = 0 })
  srv.listen(0, '127.0.0.1', () => { mediaPort = srv.address().port })
}
function mediaUrl(r) { return mediaPort ? `http://127.0.0.1:${mediaPort}/media/${r.file}` : '' }

// ---------- 录屏导出：时间裁剪+多段删除/分段变速+空间裁剪+变速（atempo 链）+鼠标缩放跟随+六格式 ----------
const EXPORT_FORMATS = ['mp4', 'webm', 'gif', 'webp', 'apng', 'avif']
let exportJob = null
// atempo 单实例 0.5-2：倍速分解为链（4=2*2、0.25=0.5*0.5、3=2*1.5）
function atempoChain(speed) {
  const f = []
  let s = speed
  while (s > 2) { f.push(2); s /= 2 }
  while (s < 0.5) { f.push(0.5); s /= 0.5 }
  if (Math.abs(s - 1) > 1e-6) f.push(Math.round(s * 10000) / 10000)
  return f
}
// 鼠标轨迹（id.mouse.csv "ms,x,y"）→ 相对画面裁剪原点坐标（夹取到画面内）。
function mousePoints(r, bx, by, bw, bh) {
  const pts = []
  try {
    for (const line of fs.readFileSync(path.join(REC_DIR, r.mouse), 'utf8').split(/\r?\n/)) {
      const m = /^(\d+),(-?\d+),(-?\d+)$/.exec(line.trim())
      if (!m) continue
      pts.push({ t: Number(m[1]) / 1000, x: clamp(Number(m[2]) - (r.ox || 0) - bx, 0, bw), y: clamp(Number(m[3]) - (r.oy || 0) - by, 0, bh) })
    }
  } catch { /* 无轨迹 */ }
  return pts
}
// 关键点分段线性插值 → ffmpeg 逐帧表达式（嵌套 if，深度=关键点数≤49）；t 早于首点取首值、晚于末点取末值。
function interpExpr(kp, T) {
  const f = (n) => String(Math.round(n * 10) / 10)
  let e = f(kp[kp.length - 1].v)
  for (let i = kp.length - 2; i >= 0; i--) {
    const dt = kp[i + 1].t - kp[i].t
    e = `if(lt(${T},${kp[i + 1].t.toFixed(3)}),${f(kp[i].v)}+(${f(kp[i + 1].v)}-${f(kp[i].v)})*(${T}-${kp[i].t.toFixed(3)})/${dt.toFixed(3)},${e})`
  }
  return `if(lt(${T},${kp[0].t.toFixed(3)}),${f(kp[0].v)},${e})`
}
// 自动缩放聚焦：轨迹按桶平均（≤48 关键点）平滑 →  zoom 窗口中心跟随光标 → crop 逐帧 x/y + scale 回原尺寸。
// 在源时间轴上先做（trim/setpts 之前），t 偏移补偿 -ss 输入_seek；x/y 取偶保色度对齐。
function zoomCropFilter(r, base, factor, tOff) {
  const pts = mousePoints(r, base.x, base.y, base.w, base.h)
  if (pts.length < 2) throw new Error(tr('鼠标轨迹过短，无法自动缩放', 'Mouse track too short for auto-zoom'))
  const w2 = Math.max(2, Math.round(base.w / factor) & ~1)
  const h2 = Math.max(2, Math.round(base.h / factor) & ~1)
  const bucket = Math.max(0.25, (pts[pts.length - 1].t - pts[0].t) / 48)
  const groups = []
  for (const p of pts) {
    const k = Math.floor(p.t / bucket)
    const g = groups[k] || (groups[k] = { n: 0, t: 0, x: 0, y: 0 })
    g.n++; g.t += p.t; g.x += p.x; g.y += p.y
  }
  const kpX = [], kpY = []
  for (const g of groups) {
    if (!g || !g.n) continue
    const t = g.t / g.n
    kpX.push({ t, v: clamp(g.x / g.n - w2 / 2, 0, base.w - w2) })
    kpY.push({ t, v: clamp(g.y / g.n - h2 / 2, 0, base.h - h2) })
  }
  const T = `(t+${tOff.toFixed(3)})`
  return `crop=${w2}:${h2}:x='floor((${interpExpr(kpX, T)})/2)*2':y='floor((${interpExpr(kpY, T)})/2)*2',scale=${base.w}:${base.h}`
}
function exportRec(r, a) {
  const format = String(a.format || 'mp4')
  if (EXPORT_FORMATS.indexOf(format) < 0) throw new Error(tr('format 仅支持 ', 'format only supports ') + EXPORT_FORMATS.join('/'))
  const dur = probeDuration(recPath(r)) || r.durationMs / 1000
  const start = clamp(Number(a.start) || 0, 0, Math.max(0, dur - 0.1))
  let end = clamp(Number(a.end) || dur, start + 0.1, dur)
  const speed = clamp(Number(a.speed) || 1, 0.25, 4)
  const anim = format !== 'mp4' && format !== 'webm'
  const hasAudio = !!r.audio && r.audio !== 'none' && !anim
  if (hasAudio) {
    const ad = probeAudioDur(recPath(r))
    if (ad > 0.1) end = Math.min(end, ad)
    if (end - start < 0.1) throw new Error(tr('音频轨过短，无可导出范围', 'Audio track too short; nothing to export'))
  }
  const fps = clamp(Math.round(Number(a.fps) || 12), 1, 30)
  let width = Math.round(Number(a.width) || 0)
  if (anim) width = width > 0 ? clamp(width, 16, 1920) : 640
  let crop = null
  if (a.crop && typeof a.crop === 'object') {
    const cx = Math.round(Number(a.crop.x) || 0), cy = Math.round(Number(a.crop.y) || 0)
    const cw = Math.round(Number(a.crop.w) || 0), ch = Math.round(Number(a.crop.h) || 0)
    if (cw >= 2 && ch >= 2) {
      const x = clamp(cx, 0, r.w - 2) & ~1, y = clamp(cy, 0, r.h - 2) & ~1
      crop = { x, y, w: Math.min(cw, r.w - x) & ~1, h: Math.min(ch, r.h - y) & ~1 }
      if (crop.w < 2 || crop.h < 2) crop = null
    }
  }
  // 多段删除：cuts 排序合并后取 [start,end] 补集为保留段；分段变速 speeds 按段中点命中（区间互不重叠）。
  let cuts = []
  if (Array.isArray(a.cuts)) {
    for (const c of a.cuts) {
      const s0 = Number(c && c.start), e0 = Number(c && c.end)
      if (!Number.isFinite(s0) || !Number.isFinite(e0)) continue
      const cs = clamp(s0, start, end), ce = clamp(e0, start, end)
      if (ce > cs) cuts.push({ start: cs, end: ce })
    }
  }
  cuts.sort((x, y) => x.start - y.start)
  const merged = []
  for (const c of cuts) {
    const last = merged[merged.length - 1]
    if (last && c.start <= last.end) last.end = Math.max(last.end, c.end)
    else merged.push({ start: c.start, end: c.end })
  }
  const kept = []
  let cur = start
  for (const c of merged) {
    if (c.start > cur + 0.02) kept.push({ start: cur, end: c.start })
    cur = Math.max(cur, c.end)
  }
  if (end > cur + 0.02) kept.push({ start: cur, end })
  if (!kept.length) throw new Error(tr('删除段覆盖全部入出范围，无可导出内容', 'Cut segments cover the whole in/out range; nothing to export'))
  const speeds = []
  if (Array.isArray(a.speeds)) {
    for (const s of a.speeds) {
      const s0 = Number(s && s.start), e0 = Number(s && s.end), sp = Number(s && s.speed)
      if (!Number.isFinite(s0) || !Number.isFinite(e0) || !Number.isFinite(sp)) continue
      const cs = clamp(s0, start, end), ce = clamp(e0, start, end)
      if (ce > cs) speeds.push({ start: cs, end: ce, speed: clamp(sp, 0.25, 4) })
    }
  }
  speeds.sort((x, y) => x.start - y.start)
  for (let i = 1; i < speeds.length; i++) if (speeds[i].start < speeds[i - 1].end) throw new Error(tr('分段变速区间重叠', 'Speed-change segments overlap'))
  // 时间轴断点=入出点+删除段边界+变速段边界 → 基本区间按覆盖取变速，再合并同速相邻段（concat 段数≤24）
  const bounds = [start, end]
  for (const c of merged) { bounds.push(c.start, c.end) }
  for (const s of speeds) { bounds.push(s.start, s.end) }
  bounds.sort((x, y) => x - y)
  const segs = []
  for (let i = 1; i < bounds.length; i++) {
    const s0 = bounds[i - 1], e0 = bounds[i]
    if (e0 - s0 < 0.02) continue
    if (merged.some((c) => c.start <= s0 + 1e-6 && c.end >= e0 - 1e-6)) continue
    const mid = (s0 + e0) / 2
    const hit = speeds.find((s) => s.start <= mid && mid < s.end)
    const sp = hit ? hit.speed : speed
    const last = segs[segs.length - 1]
    if (last && Math.abs(last.speed - sp) < 1e-6 && Math.abs(last.end - s0) < 1e-6) last.end = e0
    else segs.push({ start: s0, end: e0, speed: sp })
  }
  if (!segs.length) throw new Error(tr('删除段覆盖全部入出范围，无可导出内容', 'Cut segments cover the whole in/out range; nothing to export'))
  if (segs.length > 24) throw new Error(tr('删除/变速后段数过多（上限 24）', 'Too many segments after cut/speed changes (max 24)'))
  const outDur = segs.reduce((s, x) => s + (x.end - x.start) / x.speed, 0)
  const base = crop ? { x: crop.x, y: crop.y, w: crop.w, h: crop.h } : { x: 0, y: 0, w: r.w, h: r.h }
  const zf = clamp(Number(a.zoom) || 0, 0, 4)
  let zoomF = ''
  if (zf > 1.01) {
    if (!r.mouse) throw new Error(tr('该录屏无鼠标轨迹，无法自动缩放聚焦', 'This recording has no mouse track; cannot auto-zoom'))
    zoomF = zoomCropFilter(r, base, zf, start)
  }
  const id = 'v' + state.vseq++
  const file = id + '.' + format
  const outPath = path.join(REC_DIR, file)
  // 滤镜图：空间裁剪+缩放跟随先在源时间轴做，再逐段 trim/setpts（变速）concat；
  // 音频逐段 atrim/asetpts/atempo 链 concat——段对齐且音画同步；动图格式 fps/scale 在 concat 后。
  const vf = []
  if (crop) vf.push(`crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`)
  let filter = '[0:v]' + (vf.concat(zoomF ? [zoomF] : []).join(',') || 'null') + '[vsrc]'
  const vlabels = []
  if (segs.length > 1) filter += `;[vsrc]split=${segs.length}` + segs.map((_, i) => `[vs${i}]`).join('')
  segs.forEach((s, i) => {
    const sp = Math.abs(s.speed - 1) > 1e-6 ? `/${s.speed}` : ''
    filter += `;[${segs.length > 1 ? 'vs' + i : 'vsrc'}]trim=start=${(s.start - start).toFixed(3)}:end=${(s.end - start).toFixed(3)},setpts=(PTS-STARTPTS)${sp}[v${i}]`
    vlabels.push(`[v${i}]`)
  })
  let vcat = 'v0'
  if (segs.length > 1) { filter += ';' + vlabels.join('') + `concat=n=${segs.length}:v=1:a=0[vcat]`; vcat = 'vcat' }
  const post = anim ? [`fps=${fps}`, `scale=${width}:-2:flags=lanczos`] : ['scale=trunc(iw/2)*2:trunc(ih/2)*2']
  filter += `;[${vcat}]` + post.join(',')
  const maps = ['-map', '[vout]']
  if (format === 'gif') {
    filter += ',split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5[vout]'
  } else {
    filter += '[vout]'
  }
  const enc = {
    mp4: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
    webm: ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p'],
    gif: ['-c:v', 'gif', '-loop', '0'],
    webp: ['-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', '60', '-loop', '0'],
    apng: ['-c:v', 'apng', '-plays', '0', '-f', 'apng'],
    avif: ['-c:v', 'libaom-av1', '-crf', '30', '-cpu-used', '6', '-pix_fmt', 'yuv420p', '-f', 'avif'],
  }[format]
  const args = ['-hide_banner', '-nostats', '-progress', 'pipe:1', '-ss', start.toFixed(3), '-i', recPath(r)]
  if (hasAudio) {
    const alabels = []
    if (segs.length > 1) filter += `;[0:a]asplit=${segs.length}` + segs.map((_, i) => `[as${i}]`).join('')
    segs.forEach((s, i) => {
      const af = atempoChain(s.speed).map((v) => `atempo=${v}`)
      filter += `;[${segs.length > 1 ? 'as' + i : '0:a'}]atrim=start=${(s.start - start).toFixed(3)}:end=${(s.end - start).toFixed(3)},asetpts=PTS-STARTPTS${af.length ? ',' + af.join(',') : ''}[a${i}]`
      alabels.push(`[a${i}]`)
    })
    if (segs.length > 1) { filter += ';' + alabels.join('') + `concat=n=${segs.length}:v=0:a=1[acat]`; maps.push('-map', '[acat]') }
    else maps.push('-map', '[a0]')
    enc.push(...(format === 'webm' ? ['-c:a', 'libopus', '-b:a', '128k'] : ['-c:a', 'aac', '-b:a', '192k']))
  } else {
    args.push('-an')
  }
  args.push('-filter_complex', filter, ...maps, ...enc, '-y', outPath)
  const child = spawn('ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  exportJob = { id, srcId: r.id, format, pct: 0 }
  let err = ''
  child.stderr.on('data', (d) => { err += String(d) })
  child.stdout.on('data', (d) => {
    const s = String(d)
    const mu = /out_time_us=(\d+)/.exec(s)
    const mm = /out_time_ms=(\d+)/.exec(s)
    const us = mu ? Number(mu[1]) : (mm ? Number(mm[1]) * 1000 : 0)
    if (us && exportJob && exportJob.id === id) exportJob.pct = Math.round(clamp(us / 1e6 / outDur, 0, 1) * 100)
  })
  child.on('error', (e) => {
    exportJob = null
    log('export start failed: ' + e.message)
    toast(tr('导出失败：', 'Export failed: ') + e.message)
  })
  child.on('close', (code) => {
    if (!exportJob || exportJob.id !== id) return
    exportJob = null
    let bytes = 0
    try { bytes = fs.statSync(outPath).size } catch { /* 未生成 */ }
    if (code !== 0 || bytes <= 100) {
      try { fs.unlinkSync(outPath) } catch { /* 无 */ }
      log('export failed: ' + err.slice(-300))
      toast(tr('导出失败：', 'Export failed: ') + (err.trim().slice(-160) || 'ffmpeg code=' + code))
      return
    }
    const sz = probeSize(outPath)
    const nr = {
      id, file, w: sz ? sz.w : (crop ? crop.w : r.w), h: sz ? sz.h : (crop ? crop.h : r.h),
      mode: 'edit', audio: hasAudio ? r.audio : 'none', format,
      createdAt: now(), durationMs: Math.round(outDur * 1000), bytes,
    }
    registerRec(nr)
    toast(tr(`✂️ 导出完成 ${id}（${format}，${outDur.toFixed(1)}s，${nr.w}×${nr.h}）`, `✂️ Export done ${id} (${format}, ${outDur.toFixed(1)}s, ${nr.w}×${nr.h})`))
  })
  return { id, format, outDur }
}

// 孤儿临时文件（崩溃/强杀残留）：启动时无进行中录屏，*.video.mp4 / *.pcm 可安全清；
// *.mouse.csv 仅清未登记的（已登记录屏的轨迹是导出自动缩放的数据）。
function cleanRecTemps() {
  // 记录 144：崩溃孤儿兜底——Wayland shell 侧录屏不随 sidecar 死而停，启动时无条件 StopScreencast 一次
  if (IS_LINUX && IS_WAYLAND) {
    try { shSync('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell.Screencast', '--object-path', '/org/gnome/Shell/Screencast', '--method', 'org.gnome.Shell.Screencast.StopScreencast'], { timeout: 5000 }) } catch { /* 无录屏/非 GNOME */ }
  }
  try {
    const used = {}
    for (const r of state.recordings) if (r.mouse) used[r.mouse] = true
    for (const f of fs.readdirSync(REC_DIR)) {
      if (/\.(video\.mp4|pcm)$/.test(f)) { try { fs.unlinkSync(path.join(REC_DIR, f)) } catch { /* 占用 */ } }
      else if (/\.mouse\.csv$/.test(f) && !used[f]) { try { fs.unlinkSync(path.join(REC_DIR, f)) } catch { /* 占用 */ } }
    }
  } catch { /* 目录不存在 */ }
}

// 启动录屏：gdigrab 物理像素选区（offset 可负=副屏），libx264 ultrafast，宽高强制偶数。
// camera=dshow 摄像头（请求 1280×720，虚拟背景可选 colorkey 抠像+背景色/图）。
// system/both 画面先写临时 mp4：system 音频并行抓 PCM，both 再并行麦克风 PCM，全部结束后混流登记；mic/none 单进程直写。
function startRec(rect, mode, barChild) {
  const camera = mode === 'camera'
  const linuxFull = IS_LINUX && !camera && !rect // Wayland 整屏 Screencast 无需矩形，尺寸收尾探针补
  const w = camera ? 1280 : linuxFull ? 0 : Math.max(2, rect.w & ~1) // yuv420p 要求偶数宽高
  const h = camera ? 720 : linuxFull ? 0 : Math.max(2, rect.h & ~1)
  const id = 'v' + state.vseq++
  const file = id + '.mp4'
  fs.mkdirSync(REC_DIR, { recursive: true })
  const outPath = path.join(REC_DIR, file)
  let source = recSource()
  let micDevice = ''
  if (!IS_LINUX && (source === 'mic' || source === 'both')) {
    const devs = listMicDevices()
    if (!devs.length) {
      source = 'system'
      toast(tr('未找到麦克风采集设备，已改用系统声音', 'No microphone capture device found; using system audio instead'))
    } else micDevice = devs[0]
  }
  const needSys = source === 'system' || source === 'both'
  // 记录 144：Linux 音频走 pulse PCM（system=sink monitor / mic=default source），mic 也走混流路径
  const linuxMux = IS_LINUX && source !== 'none'
  const mine = {
    id, file, w, h, mode, source, startedAt: now(), stopping: false, err: '',
    child: null, audioChild: null, audioInfo: null, audioErr: '', audioStartedAt: 0,
    micChild: null, micErr: '', micStartedAt: 0,
    tempVideo: (needSys || linuxMux) ? path.join(REC_DIR, id + '.video.mp4') : null,
    tempPcm: needSys ? path.join(REC_DIR, id + '.pcm') : null,
    tempMicPcm: (source === 'both' || (IS_LINUX && source === 'mic')) ? path.join(REC_DIR, id + '.mic.pcm') : null,
    videoDone: false, audioDone: !needSys, micDone: source !== 'both' && !(IS_LINUX && source === 'mic'), muxing: false,
    barChild: barChild || null, barTimer: null, linuxFull,
  }
  const videoArgs = camera ? cameraVideoArgs() : (IS_LINUX && !rect) ? [] : [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'gdigrab', '-framerate', '30',
    '-offset_x', String(rect.x), '-offset_y', String(rect.y),
    '-video_size', `${w}x${h}`, '-i', 'desktop',
  ]
  const encArgs = ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
  const args = source === 'mic'
    ? videoArgs.concat(['-f', 'dshow', '-i', 'audio=' + micDevice], encArgs, ['-c:a', 'aac', '-b:a', '192k', outPath])
    : videoArgs.concat(encArgs, [mine.tempVideo || outPath])
  const child = IS_LINUX ? linuxStartVideo(mine, rect) : spawn('ffmpeg', args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
  mine.child = child
  rec = mine
  startOverlay(mine)
  if (!camera) startMouseTrack(mine, rect)
  if (mine.barChild) {
    mine.barTimer = setInterval(() => {
      if (rec !== mine || !mine.barChild) return
      try { mine.barChild.stdin.write(JSON.stringify({ id: mine.id, sec: (now() - mine.startedAt) / 1000, stopping: mine.stopping }) + '\n') } catch { /* 已退出 */ }
    }, 500)
  }
  child.stderr.on('data', (d) => { mine.err += String(d) })
  child.on('error', (e) => {
    if (rec !== mine) return
    rec = null
    stopOverlay(mine)
    stopMouse(mine)
    stopBar(mine)
    log('ffmpeg start failed: ' + e.message)
    toast(tr('录屏失败：未找到 ffmpeg，请安装并加入 PATH（', 'Recording failed: ffmpeg not found; install it and add it to PATH (') + e.message + ')')
  })
  child.on('close', () => {
    if (rec !== mine) return
    mine.videoDone = true
    finishRec(mine)
  })
  if (needSys) {
    if (IS_LINUX) startAudioCaptureLinux(mine)
    else {
      startAudioCapture(mine)
      runExe(['audiostate'], 5000).then((m) => {
        if (rec === mine && m.mute) toast(tr('系统输出当前静音，本次录屏系统声音将为无声', 'System output is muted; system audio will be silent in this recording'))
      }).catch(() => { /* 检测失败不阻断录屏 */ })
    }
  }
  if (source === 'both') { if (IS_LINUX) startMicCaptureLinux(mine); else startMicCapture(mine, micDevice) }
  else if (IS_LINUX && source === 'mic') startMicCaptureLinux(mine)
  mine.timer = setTimeout(() => {
    log('recording hit the 10-minute cap, auto-stopping')
    stopRec()
  }, MAX_REC_MS)
  return { id, source }
}

// 记录 144：Linux 画面子进程——Wayland=REC_PY 常驻 Screencast（h264/mp4 默认 pipeline）；
// X11=ffmpeg x11grab 直写（WSLg 根窗黑为已知遗留，真 X11 会话正常）。错误经 mine.err/child close 走 finishRec 降级。
function linuxStartVideo(mine, rect) {
  const target = mine.tempVideo || path.join(REC_DIR, mine.file)
  if (IS_WAYLAND) {
    const base = target.replace(/\.mp4$/, '') // shell 自动追加 .mp4（138 坑）
    const c = spawn('python3', ['-c', REC_PY, base, String(rect ? rect.x : 0), String(rect ? rect.y : 0), String(rect ? rect.w : 0), String(rect ? rect.h : 0)], { stdio: ['pipe', 'pipe', 'pipe'] })
    const rl = readline.createInterface({ input: c.stdout, terminal: false })
    rl.on('line', (line) => {
      let j = null
      try { j = JSON.parse(line) } catch { return }
      if (j && j.ok) capDbg('rec screencast ok ' + j.used)
      if (j && j.error) { mine.err += String(j.error); log('screencast failed: ' + j.error); capDbg('rec screencast fail ' + j.error) }
    })
    c.stderr.on('data', (d) => { mine.err += String(d) })
    return c
  }
  const disp = process.env.DISPLAY || ':0'
  const args = ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'x11grab', '-framerate', '30', '-video_size', `${mine.w}x${mine.h}`,
    '-i', disp + '+' + rect.x + ',' + rect.y,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', target]
  return spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] })
}

// 记录 144：Linux 系统声音=PulseAudio/PipeWire(pipewire-pulse) 默认输出监听。`default.monitor` 为内建别名，
// 免 pactl（实机 GNOME50 无 pactl/parec，ffmpeg -f pulse -i default.monitor 实测 exit=0 出真实 PCM）。
// 与 Windows WASAPI PCM 同形状（s16le 48k 立体声）→finishRec 混流零改动；无 pulse/ffmpeg 缺 pulse→PCM 空→降级仅画面。
function startAudioCaptureLinux(mine) {
  const a = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'pulse', '-i', 'default.monitor', '-f', 's16le', '-ar', '48000', '-ac', '2', mine.tempPcm], { stdio: ['pipe', 'ignore', 'pipe'] })
  mine.audioChild = a
  mine.audioInfo = { rate: 48000, channels: 2 }
  mine.audioStartedAt = now()
  a.stderr.on('data', (d) => { mine.audioErr += String(d) })
  a.on('error', (e) => {
    mine.audioErr = e.message
    mine.audioInfo = null
    mine.audioDone = true
    log('pulse system audio failed: ' + e.message)
    toast(tr('系统声音捕获不可用，仅录画面', 'System audio capture unavailable; video only'))
    finishRec(mine)
  })
  a.on('close', () => {
    mine.audioDone = true
    // ffmpeg 退出但无 PCM（无 pulse 服务/ffmpeg 缺 pulse 输入）→提示仅画面；正常停止有数据则不扰
    let n = 0; try { n = fs.statSync(mine.tempPcm).size } catch { /* 未生成 */ }
    if (n <= 0) { mine.audioInfo = null; log('pulse system audio no data: ' + mine.audioErr.trim().slice(-160)); toast(tr('系统声音捕获不可用，仅录画面', 'System audio capture unavailable; video only')) }
    finishRec(mine)
  })
}
// Linux 麦克风=pulse default source → PCM（both 的第二路 / mic 单路混流）。
function startMicCaptureLinux(mine) {
  const m = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'pulse', '-i', 'default', '-f', 's16le', '-ar', '48000', '-ac', '2', mine.tempMicPcm], { stdio: ['pipe', 'ignore', 'pipe'] })
  mine.micChild = m
  mine.micStartedAt = now()
  m.stderr.on('data', (d) => { mine.micErr += String(d) })
  m.on('error', (e) => {
    mine.micErr = e.message
    mine.micDone = true
    log('pulse mic failed: ' + e.message)
    toast(tr('麦克风捕获不可用', 'Microphone capture unavailable'))
    finishRec(mine)
  })
  m.on('close', () => { mine.micDone = true; finishRec(mine) })
}

// 摄像头视频输入：dshow 设备（偏好 camDevice 优先，否则首个）；虚拟背景=colorkey 抠像叠背景色/图。
function cameraVideoArgs() {
  const devs = listVideoDevices()
  if (!devs.length) throw new Error(tr('未找到摄像头设备（检查连接或是否被占用）', 'No camera device found (check the connection or whether it is in use)'))
  const want = String(state.prefs.camDevice || '')
  const dev = devs.indexOf(want) >= 0 ? want : devs[0]
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'dshow', '-framerate', '30', '-video_size', '1280x720', '-i', 'video=' + dev]
  const p = state.prefs
  if (p.vbOn) {
    const key = /^#[0-9a-fA-F]{6}$/.test(p.vbKey || '') ? p.vbKey.replace('#', '0x') : '0x00FF00'
    const tol = clamp(Number(p.vbTol) || 0.3, 0.05, 1)
    const bg = String(p.vbBg || '#20243c')
    if (/^#[0-9a-fA-F]{6}$/.test(bg)) {
      args.push('-f', 'lavfi', '-i', `color=c=${bg.replace('#', '0x')}:s=1920x1080:r=30`)
    } else {
      if (!fs.existsSync(bg)) throw new Error(tr('虚拟背景图片不存在：', 'Virtual background image not found: ') + bg)
      args.push('-loop', '1', '-framerate', '30', '-i', bg)
    }
    // 抠像→偶数化→背景缩放至画面尺寸→叠加（shortest 随摄像头结束）
    args.push('-filter_complex',
      `[0:v]colorkey=${key}:${tol.toFixed(2)}:0.10[ck];[ck]scale=trunc(iw/2)*2:trunc(ih/2)*2[ck2];[1:v][ck2]scale2ref[bg][ref];[bg][ref]overlay=shortest=1:format=auto,format=yuv420p[v]`,
      '-map', '[v]')
  } else {
    args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2')
  }
  return args
}

// both 的麦克风路：dshow → 原始 s16le 48k 立体声 PCM；停止后与系统 PCM amix（itsoffset 各自补偿启动延迟）。
function startMicCapture(mine, device) {
  const m = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'dshow', '-i', 'audio=' + device,
    '-f', 's16le', '-ar', '48000', '-ac', '2', mine.tempMicPcm,
  ], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
  mine.micChild = m
  mine.micStartedAt = now()
  m.stderr.on('data', (d) => { mine.micErr += String(d) })
  m.on('error', (e) => {
    mine.micErr = e.message
    mine.micDone = true
    log('mic capture failed: ' + e.message)
    toast(tr('麦克风捕获不可用，本次仅系统声音', 'Microphone capture unavailable; system audio only this time'))
    finishRec(mine)
  })
  m.on('close', () => {
    mine.micDone = true
    finishRec(mine)
  })
}

// 系统声音：screencap recaudio → 原始 s16le PCM；首行 JSON 报 rate/channels；失败降级仅画面。
function startAudioCapture(mine) {
  let exe
  try { exe = ensureExe() } catch (e) {
    mine.audioDone = true
    log('screencap compile failed, video-only: ' + e.message)
    toast(tr('系统声音捕获不可用，仅录画面（', 'System audio capture unavailable; video only (') + e.message + ')')
    return
  }
  const a = spawn(exe, ['recaudio', mine.tempPcm], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  mine.audioChild = a
  mine.audioStartedAt = now()
  const arl = readline.createInterface({ input: a.stdout, terminal: false })
  arl.on('line', (line) => {
    let j = null
    try { j = JSON.parse(line) } catch { return }
    if (j && j.ok && j.rate && !j.stopped) mine.audioInfo = { rate: Number(j.rate), channels: Number(j.channels) || 2 }
    if (j && j.error) {
      mine.audioErr = String(j.error)
      log('system audio capture failed: ' + j.error)
      toast(tr('系统声音捕获失败，仅录画面（', 'System audio capture failed; video only (') + j.error + ')')
    }
  })
  a.stderr.on('data', (d) => { mine.audioErr += String(d) })
  a.on('error', (e) => {
    mine.audioErr = e.message
    mine.audioDone = true
    log('system audio component start failed: ' + e.message)
    toast(tr('系统声音捕获不可用，仅录画面', 'System audio capture unavailable; video only'))
    finishRec(mine)
  })
  a.on('close', () => {
    mine.audioDone = true
    finishRec(mine)
  })
}

// 画面/音频全部结束后混流登记：system=视频 copy+PCM→aac；both=系统 PCM+麦克风 PCM amix（normalize=0 不衰减）；
// 单路可用降级单路，全失败降级仅画面（临时 mp4 改名）；mic/none 单进程直接登记。itsoffset 补偿各路启动延迟保音画同步。
function finishRec(mine) {
  if (rec !== mine || !mine.videoDone || !mine.audioDone || !mine.micDone || mine.muxing) return
  stopOverlay(mine)
  stopMouse(mine)
  stopBar(mine)
  const outPath = path.join(REC_DIR, mine.file)
  const videoPath = mine.tempVideo || outPath
  let bytes = 0
  try { bytes = fs.statSync(videoPath).size } catch { /* 未生成 */ }
  const dropTemps = () => {
    for (const p of [mine.tempVideo, mine.tempPcm, mine.tempMicPcm]) { if (p) { try { fs.unlinkSync(p) } catch { /* 已不存在 */ } } }
  }
  const register = (audio, size) => {
    if (mine.mode === 'camera' || mine.linuxFull) { const sz = probeSize(outPath); if (sz) { mine.w = sz.w; mine.h = sz.h } }
    let mouse = null
    if (mine.mouseFile) {
      try {
        const lines = fs.readFileSync(mine.mouseFile, 'utf8').split(/\r?\n/).filter((l) => l.trim())
        if (lines.length > 1) mouse = path.basename(mine.mouseFile)
      } catch { /* 未生成 */ }
    }
    const r = { id: mine.id, file: mine.file, w: mine.w, h: mine.h, mode: mine.mode, audio, createdAt: mine.startedAt, durationMs: now() - mine.startedAt, bytes: size, ox: mine.ox || 0, oy: mine.oy || 0, mouse }
    registerRec(r)
    toast(tr(`🎬 录屏已保存 ${mine.id}（${(r.durationMs / 1000).toFixed(1)}s，${mine.w}×${mine.h}，${sourceLabel(audio)}）`, `🎬 Recording saved ${mine.id} (${(r.durationMs / 1000).toFixed(1)}s, ${mine.w}×${mine.h}, ${sourceLabel(audio)})`))
  }
  if (bytes <= 1000) {
    rec = null
    dropTemps()
    if (mine.mouseFile) { try { fs.unlinkSync(mine.mouseFile) } catch { /* 无 */ } }
    toast(tr('录屏失败：', 'Recording failed: ') + (mine.err.trim().slice(-200) || tr('未生成视频文件', 'no video file produced')))
    return
  }
  if (!mine.tempVideo) {
    rec = null
    register(mine.source === 'mic' ? 'mic' : 'none', bytes)
    return
  }
  const pcmBytes = (p) => { try { return fs.statSync(p).size } catch { return 0 } }
  const sysOk = !!mine.audioInfo && pcmBytes(mine.tempPcm) > 0
  const micOk = !!mine.tempMicPcm && pcmBytes(mine.tempMicPcm) > 0
  if (!sysOk && !micOk) {
    rec = null
    try { fs.renameSync(mine.tempVideo, outPath) } catch { /* 已不存在 */ }
    dropTemps()
    register('none', bytes)
    return
  }
  mine.muxing = true
  const off = (t) => clamp((t - mine.startedAt) / 1000, 0, 2).toFixed(3)
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', videoPath]
  const maps = ['-map', '0:v']
  let filter = ''
  let audio = 'none'
  if (sysOk && micOk) {
    args.push('-f', 's16le', '-ar', String(mine.audioInfo.rate), '-ac', String(mine.audioInfo.channels), '-itsoffset', off(mine.audioStartedAt), '-i', mine.tempPcm)
    args.push('-f', 's16le', '-ar', '48000', '-ac', '2', '-itsoffset', off(mine.micStartedAt), '-i', mine.tempMicPcm)
    filter = '[1:a]aresample=48000,aformat=channel_layouts=stereo[a1];[2:a]aresample=48000,aformat=channel_layouts=stereo[a2];[a1][a2]amix=inputs=2:duration=longest:normalize=0[aout]'
    maps.push('-map', '[aout]')
    audio = 'both'
  } else if (sysOk) {
    args.push('-f', 's16le', '-ar', String(mine.audioInfo.rate), '-ac', String(mine.audioInfo.channels), '-itsoffset', off(mine.audioStartedAt), '-i', mine.tempPcm)
    maps.push('-map', '1:a')
    audio = 'system'
  } else {
    args.push('-f', 's16le', '-ar', '48000', '-ac', '2', '-itsoffset', off(mine.micStartedAt), '-i', mine.tempMicPcm)
    maps.push('-map', '1:a')
    audio = 'mic'
  }
  if (filter) args.push('-filter_complex', filter)
  args.push(...maps, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', outPath)
  const mux = spawn('ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  let muxErr = ''
  mux.stderr.on('data', (d) => { muxErr += String(d) })
  mux.on('error', (e) => { muxErr = e.message })
  mux.on('close', () => {
    if (rec !== mine) return
    rec = null
    let outBytes = 0
    try { outBytes = fs.statSync(outPath).size } catch { /* 未生成 */ }
    if (outBytes <= 1000) {
      audio = 'none'
      try { fs.renameSync(videoPath, outPath) } catch { /* 已不存在 */ }
      log('mux failed, keeping video-only: ' + muxErr.slice(-200))
      toast(tr('声音混流失败，已保留仅画面录屏', 'Audio muxing failed; kept the video-only recording'))
    }
    dropTemps()
    register(audio, outBytes > 1000 ? outBytes : bytes)
  })
}

// 录屏流程 v0.92：recbar 原生工具栏（声音/录屏提示/摄像头设置/全屏/开始/停止/计时）+ 持久选框（gdigrab 录不到）。
// region 复用 Overlay 选区（工具栏同屏可见），Enter/全屏 确认后工具栏发 start 自动开录；full 直接开录；camera 工具栏「开始」。
// 工具栏事件回写偏好（source/cursor/key/camdev/vb*）；提示开关录屏中实时重启覆盖层；stop→stopRec；cancel/Esc→busy 释放。
let barChild = null
// ---------- 记录 144：Linux 录屏流程（web recbar 工具栏＋选区页 kind=rec） ----------
// Wayland 无逐窗捕获排除、合成器禁止客户端定位（services.go 134 注释）→recbar 默认开始前三秒
// 倒计时后自隐（停止/计时走面板 rec-live＋快捷键 Ctrl+Alt+R）；勾「保留工具栏」则可见（可能录进画面，用户自选）。
let recBarRect = null // recbar 待开始区域矩形（null 且 full=整屏）
let recBarFull = false
// 记录 146：倒计时延时开录移到 sidecar——recbar 自隐关窗会销毁 iframe，UI 侧 setTimeout(begin)
// 随之被取消→根本没开录（144「录屏后没视频」根因）。改由插件定时器持活，关窗不影响开录。
let recCountdown = null // {rect, full, timer} 倒计时待开录
function linuxRecordFlow(mode) {
  if (mode === 'camera') throw new Error(tr('Linux 摄像头录屏待移植', 'Camera recording is not yet ported on Linux'))
  if (recCountdown) throw new Error(tr('录屏倒计时进行中，请稍候或按快捷键取消', 'A recording countdown is in progress; wait or press the shortcut to cancel'))
  if (rec) throw new Error(tr('已有录屏正在进行，请先「停止」', 'A recording is already in progress; stop it first'))
  if (busy) throw new Error(tr('已有截屏/选区正在进行，请先完成或取消（Esc）', 'A capture/selection is already in progress; finish or cancel it (Esc) first'))
  busy = true
  const openBar = (rect, full) => {
    recBarRect = rect
    recBarFull = !!full
    busy = false
    hostCall('open', { page: 'recbar', kind: 'rec', id: 'bar', title: tr('录屏工具栏', 'Recording toolbar'), chrome: true, width: 340, height: 300 }, 15000)
      .catch((e) => { recBarRect = null; recBarFull = false; toast(tr('录屏工具栏打开失败：', 'Failed to open the recording toolbar: ') + e.message) })
    return tr('录屏工具栏已打开：选声音来源后「开始」（默认倒计时 3 秒后工具栏自隐，停止用面板/快捷键）', 'Recording toolbar opened: pick an audio source and Start (the toolbar auto-hides after a 3s countdown by default; stop via the panel/shortcut)')
  }
  if (mode === 'full') {
    if (IS_WAYLAND) return openBar(null, true)
    try {
      return openBar(linuxCursorMonitor(), false)
    } catch (e) { busy = false; throw e }
  }
  const pid = 'p' + state.seq
  pendingSelect = { id: pid, kind: 'rec', after: (r) => openBar(r, false) }
  try {
    fs.mkdirSync(BIN_DIR, { recursive: true })
    pendingSelect.frame = linuxGrabFull(SEL_FRAME, IS_WAYLAND ? null : linuxCursorMonitor())
  } catch (e) {
    pendingSelect = null
    busy = false
    throw e
  }
  hostCall('open', { page: 'select', kind: 'rec', id: pid, title: tr('选区录屏', 'Select recording area'), chrome: false, fullscreen: true }, 15000)
    .catch((e) => {
      if (pendingSelect && pendingSelect.id === pid) {
        pendingSelect = null
        busy = false
        toast(tr('选区窗口打开失败：', 'Failed to open the selection window: ') + e.message)
      }
    })
  return tr('选区覆盖层已启动：拖拽选择录屏区域，回车确认开录屏工具栏，Esc/右键取消', 'Selection overlay started: drag to select the recording area; Enter confirms and opens the recording toolbar; Esc/right-click cancels')
}
function recordFlow(mode) {
  if (IS_MAC) throw new Error(tr('macOS 录屏暂未移植（当前支持截屏、贴图、识字、翻译、搜图）', 'Recording is not yet supported on macOS (capturing, pinning, OCR, translation and image search are available)'))
  if (IS_LINUX) return linuxRecordFlow(mode)
  if (rec) throw new Error(tr('已有录屏正在进行，请先「停止」', 'A recording is already in progress; stop it first'))
  if (busy) throw new Error(tr('已有截屏/选区正在进行，请先完成或取消（Esc）', 'A capture/selection is already in progress; finish or cancel it (Esc) first'))
  busy = true
  const cams = mode === 'camera' ? listVideoDevices() : []
  if (mode === 'camera' && !cams.length) { busy = false; throw new Error(tr('未找到摄像头设备（检查连接或是否被占用）', 'No camera device found (check the connection or whether it is in use)')) }
  const launch = (rect) => {
    const exe = ensureExe()
    const p = state.prefs
    const child = spawn(exe, [
      'recbar', mode, String(rect ? rect.x : 0), String(rect ? rect.y : 0), String(rect ? rect.w : 0), String(rect ? rect.h : 0),
      recSource(), p.cursorHint ? '1' : '0', p.keyHint ? '1' : '0', String(p.camDevice || ''), p.vbOn ? '1' : '0',
      String(p.vbKey || '#00FF00'), String(Math.round((Number(p.vbTol) || 0.3) * 100)), String(p.vbBg || ''), cams.join('\t'),
    ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    barChild = child
    const rl = readline.createInterface({ input: child.stdout, terminal: false })
    rl.on('line', (line) => {
      let j = null
      try { j = JSON.parse(line) } catch { return }
      if (!j || !j.ev) return
      if (j.ev === 'start') {
        busy = false
        if (rec) { toast(tr('上一段录屏正在收尾，请稍候再「开始」', 'The previous recording is still finishing; wait a moment before starting')); return } // 防 stop→start 竞态覆盖 rec（旧混流/子进程失联、旧定时误停新录屏）
        try {
          const r = startRec(mode === 'camera' ? null : { x: j.x, y: j.y, w: j.w, h: j.h }, mode, child)
          toast(tr(`🎬 录屏已开始 ${r.id}（${mode === 'camera' ? '摄像头' : j.w + '×' + j.h}，${sourceLabel(r.source)}），工具栏「停止」结束`, `🎬 Recording started ${r.id} (${mode === 'camera' ? 'camera' : j.w + '×' + j.h}, ${sourceLabel(r.source)}); stop via the toolbar`))
        } catch (e) {
          log('recording start failed: ' + e.message)
          toast(tr('录屏失败：', 'Recording failed: ') + e.message)
          try { child.stdin.write('q\n') } catch { /* 已退出 */ }
        }
      } else if (j.ev === 'cancel') busy = false
      else if (j.ev === 'stop') stopRec()
      else if (j.ev === 'source') { if (REC_SOURCES.indexOf(j.v) >= 0) { state.prefs.recSource = j.v; save() } }
      else if (j.ev === 'cursor' || j.ev === 'key') {
        state.prefs[j.ev === 'cursor' ? 'cursorHint' : 'keyHint'] = !!j.on
        save()
        if (rec) { stopOverlay(rec); rec.overlayChild = null; startOverlay(rec) }
      } else if (j.ev === 'camdev') { state.prefs.camDevice = String(j.v || ''); save() }
      else if (j.ev === 'vbon') { state.prefs.vbOn = !!j.on; save() }
      else if (j.ev === 'vbkey') { state.prefs.vbKey = String(j.v || ''); save() }
      else if (j.ev === 'vbtol') { const n = Number(j.v); if (Number.isFinite(n)) { state.prefs.vbTol = clamp(n / 100, 0.05, 1); save() } }
      else if (j.ev === 'vbbg') { state.prefs.vbBg = String(j.v || ''); save() }
    })
    child.on('error', (e) => {
      if (barChild === child) barChild = null
      busy = false
      log('rec toolbar start failed: ' + e.message)
      toast(tr('录屏工具栏启动失败：', 'Recording toolbar failed to start: ') + e.message)
    })
    child.on('close', () => {
      if (barChild === child) barChild = null
      if (rec && rec.barChild === child) rec.barChild = null
      busy = false
    })
  }
  if (mode === 'full') {
    return runExe(['bounds'], 5000).then((m) => {
      launch(m)
      return tr('录屏已开始（全屏，声音/提示/停止见录屏工具栏）', 'Recording started (fullscreen; audio/hints/stop are in the recording toolbar)')
    }).catch((e) => { busy = false; throw e })
  }
  try { launch(null) } catch (e) { busy = false; throw e } // ensureExe 同步抛错须释放 busy，否则后续截屏/录屏全被「正在进行」误拦
  return mode === 'camera'
    ? tr('摄像头工具栏已启动：设备/虚拟背景/声音/提示在工具栏设置，「开始」录制、「取消」放弃', 'Camera toolbar started: set device/virtual background/audio/hints in the toolbar; Start records, Cancel abandons')
    : tr('选区覆盖层已启动：拖拽选择要录屏的区域，松开后 F2 精调/自定义大小、方向键移动、手柄缩放、Enter 确认；工具栏可设声音/提示/全屏；Esc 或右键取消', 'Selection overlay started: drag to select the recording area; after release use F2 to fine-tune/custom size, arrow keys to move, handles to resize, Enter to confirm; the toolbar sets audio/hints/fullscreen; Esc or right-click cancels')
}

// ---------- 以图搜图（百度 graph 直传，失败兜底复制+引擎页） ----------
// 实测 2026-11：graph.baidu.com/upload 对非浏览器客户端一律 {"status":1,"msg":"Reject"}
// （含完整表单字段/cookie/wise 端点/1x1 图），直传保留尝试，兜底复制+引擎页为实际主路径。

async function searchShot(s) {
  const buf = fs.readFileSync(shotPath(s))
  const mime = s.fmt === 'jpeg' ? 'image/jpeg' : 'image/png'
  try {
    const fd = new FormData()
    fd.append('image', new Blob([buf], { type: mime }), s.file)
    const r = await fetch('https://graph.baidu.com/upload?uptime=' + now(), {
      method: 'POST', body: fd, signal: AbortSignal.timeout(20000),
    })
    const j = await r.json()
    const url = j && j.data && j.data.url
    if (!r.ok || !url) throw new Error(tr('百度识图返回异常（status=', 'Baidu image search returned an error (status=') + r.status + ')')
    openUrl(url)
    toast(tr(`🔍 已打开百度识图结果（${s.id}）`, `🔍 Opened Baidu image search results (${s.id})`))
    return tr(`已上传 ${s.id} 并打开百度识图结果页`, `Uploaded ${s.id} and opened the Baidu image search results page`)
  } catch (e) {
    log('baidu image search upload failed: ' + e.message)
    // 兜底：图片进剪贴板 + 打开引擎页，用户可手动粘贴/上传
    let copied = false
    try {
      const m = await copyImage(shotPath(s))
      copied = !!m.ok
    } catch { /* 剪贴板失败仍开引擎页 */ }
    openUrl('https://graph.baidu.com')
    toast(tr('识图上传失败，已打开百度识图', 'Image search upload failed; opened Baidu image search') + (copied ? tr('并复制图片，可粘贴上传', ' and copied the image for paste-upload') : tr('，可手动上传图片', '; you can upload the image manually')))
    return tr(`上传失败（${e.message}）；已打开百度识图引擎页`, `Upload failed (${e.message}); opened the Baidu image search page`) + (copied ? tr('，图片已复制到剪贴板，可粘贴上传', '; the image is on the clipboard for paste-upload') : '')
  }
}

function registerShot(m) {
  const id = 's' + state.seq++
  const s = {
    id, x: m.x, y: m.y, w: m.w, h: m.h,
    scale: Number(m.scale) || 1, fmt: m.fmt || 'png',
    file: path.basename(m.path), bytes: Number(m.bytes) || 0, createdAt: now(),
  }
  state.shots.unshift(s)
  while (state.shots.length > MAX_SHOTS) {
    const old = state.shots.pop()
    try { fs.unlinkSync(shotPath(old)) } catch { /* 已不存在 */ }
    cleanPrefs(old.id)
  }
  save()
  return s
}

function afterCapture(m) {
  const s = registerShot(m)
  const base = tr(`📸 已截屏 ${s.id}（${s.w}×${s.h}）`, `📸 Captured ${s.id} (${s.w}×${s.h})`)
  // 确认截屏后默认自动复制到系统剪贴板（区域/全屏/滚动截屏共用），失败只气泡提示不阻断截屏/贴图。
  if (state.prefs.autoCopy !== false) {
    copyImage(shotPath(s)).then((r) => {
      if (r && r.ok) toast(base + tr('，已复制到剪贴板', '; copied to clipboard'))
      else toast(base + tr('，复制到剪贴板失败', '; clipboard copy failed'))
    }).catch((e) => {
      const msg = String(e && e.message ? e.message : e)
      log('auto copy failed: ' + msg)
      toast(base + tr('，复制到剪贴板失败：', '; clipboard copy failed: ') + msg)
    })
  } else {
    toast(base)
  }
  if (state.prefs.autoPin !== false) openPin(s)
  return s
}

// eSearch 式「框选后额外动作」：确认并自动复制后按偏好再自动 识字/翻译/贴图（异步，失败仅气泡）。
// 'copy' 保留为旧配置/旧调用兼容别名：load 与 screen_prefs 会把它并入 autoCopy=true。
const AUTO_ACTIONS = ['none', 'ocr', 'translate', 'copy', 'pin']
function runAutoAction(s) {
  const act = state.prefs.autoAction || 'none'
  if (act === 'ocr') {
    ocrShot(s).catch((e) => { log('auto OCR failed: ' + e.message); toast(tr('自动识字失败：', 'Auto OCR failed: ') + e.message) })
  } else if (act === 'translate') {
    ocrShot(s, { open: false }).then((r) => {
      sendTranslate(r.text)
      toast(tr(`🌐 ${s.id} 已识别 ${r.text.length} 字并送入翻译窗口`, `🌐 ${s.id}: recognized ${r.text.length} characters and sent to the translate window`))
    }).catch((e) => { log('auto translate failed: ' + e.message); toast(tr('自动翻译失败：', 'Auto translate failed: ') + e.message) })
  } else if (act === 'pin') {
    if (state.prefs.autoPin === false) openPin(s)
  }
}

// OCR 识别（4K 整屏实测约 1s，25s 超时留足余量）；结果存 shot.ocr，默认开识字子页。
function ocrShot(s, opts) {
  const open = !opts || opts.open !== false
  return ocrFile(shotPath(s)).then((m) => {
    const text = String(m.text || '').trim()
    if (!text) throw new Error(tr('未识别到文字（试试更清晰、文字更大的区域）', 'No text recognized (try a clearer area with larger text)'))
    s.ocr = { text, lang: m.lang || '', at: now() }
    save()
    if (open) openOcr(s)
    toast(tr(`🔤 ${s.id} 识别 ${text.length} 字`, `🔤 ${s.id}: recognized ${text.length} characters`))
    return s.ocr
  })
}

function parseMode(a) {
  const mode = String(a.mode || a._raw || 'region').trim().toLowerCase()
  if (mode !== 'region' && mode !== 'full' && mode !== 'scroll') throw new Error(tr('mode 仅支持 region（选区）/ full（光标所在屏全屏）/ scroll（竖向滚动拼接）', 'mode only supports region (selection) / full (fullscreen of the monitor under the cursor) / scroll (vertical scroll stitching)'))
  return mode
}

function parseRecMode(a) {
  const mode = String(a.mode || a._raw || 'region').trim().toLowerCase()
  if (mode !== 'region' && mode !== 'full' && mode !== 'camera') throw new Error(tr('mode 仅支持 region（选区）/ full（光标所在屏全屏）/ camera（摄像头）', 'mode only supports region (selection) / full (fullscreen of the monitor under the cursor) / camera'))
  return mode
}

// 捕获流程（busy 防并发）：full 同步等结果；region 覆盖层由用户操作，立即返回，
// 完成后调 after(m)（可返回 Promise）。after 里自行决定贴图/识字/翻译。
function captureFlow(mode, after, verb, annotate, dir) {
  if (IS_LINUX || IS_MAC) return webCaptureFlow(mode, after, verb, dir)
  if (busy) throw new Error(tr('已有截屏正在进行，请先完成或取消（Esc）', 'A capture is already in progress; finish or cancel it (Esc) first'))
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  const outPath = path.join(SHOTS_DIR, 's' + state.seq + '.png')
  busy = true
  if (mode === 'full') {
    return runExe(['capture', 'full', outPath], 20000).then((m) => {
      busy = false
      if (m.cancel) return tr('已取消截屏', 'Capture cancelled')
      return after(m)
    }).catch((e) => { busy = false; throw e })
  }
  const args = mode === 'scroll' ? ['capture', 'scroll', outPath, dir || 'v'] : ['capture', 'region', outPath]
  if (annotate && mode !== 'scroll') args.push('annotate')
  runExe(args, 0).then((m) => {
    busy = false
    if (m.cancel) return
    return after(m)
  }).catch((e) => {
    busy = false
    log('region capture failed: ' + e.message)
    toast(tr('截屏失败：', 'Capture failed: ') + e.message)
  })
  if (mode === 'scroll') return tr('滚动截屏已启动：拖拽选择要拼接的区域，松开后自动' + (dir === 'h' ? '向右' : dir === 'd' ? '蛇形（竖横交替）' : '向下') + '滚动并逐帧拼接（滚完自动停止，上限 60 帧），Esc 或右键取消选区', 'Scroll capture started: drag to select the area to stitch; after release it auto-scrolls ' + (dir === 'h' ? 'rightward' : dir === 'd' ? 'in a snake pattern (alternating vertical/horizontal)' : 'downward') + ' and stitches frame by frame (auto-stops at the end, max 60 frames); Esc or right-click cancels the selection')
  if (annotate) return tr('选区覆盖层已启动：拖拽选区后进入标注（移动/矩形/椭圆/箭头/画笔/文字/马赛克/取色器/模糊，8 色 3 线宽、圆角/羽化弹层；Ctrl+Z 撤销、方向键微调选区、F2 四则运算精调 X/Y/W/H；未选区时放大镜看色/坐标、单击复制色值），回车确认（移动工具下双击亦可），Esc/右键取消', 'Selection overlay started: drag a selection to annotate (move/rectangle/ellipse/arrow/pen/text/mosaic/picker/blur, 8 colors and 3 widths, corner-radius/feather popups; Ctrl+Z undo, arrow keys nudge the selection, F2 fine-tunes X/Y/W/H with arithmetic; without a selection the magnifier shows color/coordinates and a click copies the color value); Enter confirms (double-click also works with the move tool), Esc/right-click cancels')
  const vz = verb === 'scroll' ? '滚动拼接' : verb === 'ocr' ? '识别' : verb === 'translate' ? '翻译' : '截屏'
  const ve = verb === 'scroll' ? 'scroll stitching' : verb === 'ocr' ? 'OCR' : verb === 'translate' ? 'translation' : 'capture'
  return tr(`选区覆盖层已启动：拖拽选择要${vz}的区域，Esc 或右键取消`, `Selection overlay started: drag to select the area for ${ve}; Esc or right-click cancels`)
}

// ---------- Linux / macOS 选区覆盖层（记录 127：宿主全屏无标题栏子页 + web canvas） ----------
// 流程：captureFlow(region) → 先抓冻结帧（记录 133，防覆盖层入镜）→ open select 页
// （fullscreen/chrome=false）→ 页 invoke screen_select_frame 读回预抓帧 → 拖拽选区 →
// 页内 canvas 裁剪 → invoke screen_select_done 回传 base64 落盘登记 → 页自行 close；
// Esc/右键 → screen_select_cancel。记录 139：页内标注编辑器对齐 Windows（9 工具/8 色 3 线宽/圆角羽化/撤销/F2/放大镜）。
let pendingSelect = null // {id, outPath, after, frame:{x,y,w,h,scale}}
const SEL_FRAME = path.join(BIN_DIR, 'select-frame.png')

function grabFullFrame(outPath) {
  if (IS_MAC) return macGrabFull(outPath, null)
  return linuxGrabFull(outPath, IS_WAYLAND ? null : linuxCursorMonitor())
}

function webCaptureFlow(mode, after, verb, dir) {
  if (busy) throw new Error(tr('已有截屏正在进行，请先完成或取消（Esc）', 'A capture is already in progress; finish or cancel it (Esc) first'))
  if (mode === 'scroll') {
    throw new Error(IS_MAC
      ? tr('macOS 暂不支持滚动截屏（待移植）', 'Scroll capture is not yet supported on macOS')
      : tr('Linux 暂不支持滚动截屏（待移植）', 'Scroll capture is not yet supported on Linux'))
  }
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  const outPath = path.join(SHOTS_DIR, 's' + state.seq + '.png')
  busy = true
  if (mode === 'full') {
    try {
      const m = grabFullFrame(outPath)
      busy = false
      m.fmt = 'png'
      m.path = outPath
      m.bytes = fs.statSync(outPath).size
      return Promise.resolve(after(m))
    } catch (e) {
      busy = false
      throw e
    }
  }
  const pid = 'p' + state.seq
  pendingSelect = { id: pid, outPath, after }
  // 记录 133：先抓冻结帧再开覆盖层——否则 portal/x11grab 会把覆盖层自身拍进帧里（黑屏）；
  // 对齐 Windows「先冻结后选区」语义，覆盖层打开即有帧。抓取失败释放 busy 直接报错。
  try {
    fs.mkdirSync(BIN_DIR, { recursive: true })
    pendingSelect.frame = grabFullFrame(SEL_FRAME)
  } catch (e) {
    pendingSelect = null
    busy = false
    throw e
  }
  hostCall('open', { page: 'select', kind: 'cap', id: pid, title: tr('选区截屏', 'Select region'), chrome: false, fullscreen: true }, 15000)
    .catch((e) => {
      if (pendingSelect && pendingSelect.id === pid) {
        pendingSelect = null
        busy = false
        toast(tr('选区窗口打开失败：', 'Failed to open the selection window: ') + e.message)
      }
    })
  return tr('选区覆盖层已启动：拖拽选区后标注（移动/矩形/椭圆/箭头/画笔/文字/马赛克/取色器/模糊，8 色 3 线宽、圆角/羽化；Ctrl+Z 撤销、方向键微调、F2 四则精调；放大镜看色/坐标、单击复制色值），回车确认、Esc/右键取消', 'Selection overlay started: drag a selection to annotate (move/rectangle/ellipse/arrow/pen/text/mosaic/picker/blur, 8 colors 3 widths, radius/feather; Ctrl+Z undo, arrows nudge, F2 arithmetic fine-tune; magnifier shows color/coords, click copies color); Enter confirms, Esc/right-click cancels')
}

function clearSelFrame() { try { fs.unlinkSync(SEL_FRAME) } catch { /* 已不存在 */ } }

// ---------- 命令 ----------

const handlers = {
  // Linux 选区页内部协议命令（manifest hidden，不进面板/LLM 工具）
  screen_select_frame() {
    const p = pendingSelect
    if (!p) throw new Error(tr('没有进行中的选区', 'No selection in progress'))
    // 记录 133：冻结帧已在覆盖层打开前抓好（linuxCaptureFlow），此处仅读回，不再现场捕获
    if (!p.frame || !fs.existsSync(SEL_FRAME)) throw new Error(tr('冻结帧缺失，请取消后重试', 'Frozen frame missing; cancel and retry'))
    const data = fs.readFileSync(SEL_FRAME).toString('base64')
    const sc = Number(p.frame.scale) || 1
    return JSON.stringify({
      x: p.frame.x, y: p.frame.y,
      w: Math.round(p.frame.w / sc), h: Math.round(p.frame.h / sc),
      scale: sc, data,
    })
  },

  screen_select_done(a) {
    const p = pendingSelect
    if (!p) throw new Error(tr('没有进行中的选区', 'No selection in progress'))
    pendingSelect = null
    busy = false
    clearSelFrame()
    // 记录 144：录屏选区只回传矩形（不裁剪图），after 开 recbar 工具栏
    if (p.kind === 'rec') {
      const r = {
        x: Math.round(Number(a.x) || 0), y: Math.round(Number(a.y) || 0),
        w: Math.round(Number(a.w) || 0), h: Math.round(Number(a.h) || 0),
      }
      if (r.w < 2 || r.h < 2) throw new Error(tr('选区过小', 'Selection too small'))
      return p.after(r)
    }
    const buf = Buffer.from(String(a.data || ''), 'base64')
    if (!buf.length) throw new Error(tr('选区数据为空', 'Empty selection data'))
    fs.writeFileSync(p.outPath, buf)
    const m = {
      x: Math.round(Number(a.x) || 0), y: Math.round(Number(a.y) || 0),
      w: Math.round(Number(a.w) || 0), h: Math.round(Number(a.h) || 0),
      scale: Number(a.scale) || 1, fmt: 'png', path: p.outPath, bytes: buf.length,
    }
    return p.after(m)
  },

  screen_select_cancel() {
    pendingSelect = null
    busy = false
    clearSelFrame()
    return tr('已取消截屏', 'Capture cancelled')
  },
  // 记录 144：recbar 页内部协议（manifest hidden，不进面板/LLM 工具）
  screen_rec_status() {
    // Wayland 整屏尺寸回填：临时文件有内容后探针一次（面板/recbar 显示真实分辨率）
    if (rec && !rec.w) {
      const vp = rec.tempVideo || path.join(REC_DIR, rec.file)
      try { if (fs.statSync(vp).size > 1000) { const sz = probeSize(vp); if (sz) { rec.w = sz.w; rec.h = sz.h } } } catch { /* 未生成 */ }
    }
    return JSON.stringify({
      rect: recBarRect, full: recBarFull,
      barOpen: recBarRect !== null || recBarFull, selecting: !!pendingSelect, countdown: !!recCountdown,
      rec: rec ? { id: rec.id, sec: (now() - rec.startedAt) / 1000, source: rec.source, stopping: rec.stopping, w: rec.w, h: rec.h } : null,
      source: recSource(), wayland: IS_WAYLAND,
    })
  },
  screen_rec_start(a) {
    if (IS_MAC) throw new Error(tr('macOS 录屏暂未移植（当前支持截屏、贴图、识字、翻译、搜图）', 'Recording is not yet supported on macOS (capturing, pinning, OCR, translation and image search are available)'))
    if (rec) throw new Error(tr('已有录屏正在进行，请先「停止」', 'A recording is already in progress; stop it first'))
    if (recCountdown) throw new Error(tr('录屏倒计时进行中', 'A recording countdown is in progress'))
    const full = !!(a && a.full)
    let rect = null
    if (!full) {
      rect = {
        x: Math.round(Number(a && a.x) || 0), y: Math.round(Number(a && a.y) || 0),
        w: Math.round(Number(a && a.w) || 0), h: Math.round(Number(a && a.h) || 0),
      }
      if (rect.w < 2 || rect.h < 2) throw new Error(tr('录屏区域无效', 'Invalid recording area'))
    } else if (!IS_WAYLAND) {
      rect = linuxCursorMonitor()
    }
    recBarRect = null
    recBarFull = false // Wayland 整屏会话也须清，否则停止后 toggle 误入「取消工具栏」分支（144 实机 harness 暴露）
    busy = false
    const launch = () => {
      const r = startRec(rect, full ? 'full' : 'region', null)
      toast(tr(`🎬 录屏已开始 ${r.id}（${full ? tr('全屏', 'fullscreen') : rect.w + '×' + rect.h}，${sourceLabel(r.source)}），面板「停止」或快捷键结束`, `🎬 Recording started ${r.id} (${full ? 'fullscreen' : rect.w + '×' + rect.h}, ${sourceLabel(r.source)}); stop via the panel or the shortcut`))
      return r
    }
    // 记录 146：delayMs>0＝倒计时后由 sidecar 定时器开录（recbar 自隐关窗后仍存活）；
    // UI 不再用 setTimeout(begin)（关窗销毁 iframe 会取消它→144 无视频根因）。
    const delayMs = Math.max(0, Math.round(Number(a && a.delayMs) || 0))
    if (delayMs > 0) {
      recCountdown = {
        rect, full,
        timer: setTimeout(() => {
          recCountdown = null
          if (rec) return // 竞态兜底：倒计时期间已有别的录屏
          try { launch() } catch (e) { log('recording start failed: ' + e.message); toast(tr('录屏失败：', 'Recording failed: ') + e.message) }
        }, delayMs),
      }
      return JSON.stringify({ countdown: Math.round(delayMs / 1000) })
    }
    const r = launch()
    return JSON.stringify({ id: r.id })
  },
  screen_rec_cancel() {
    if (recCountdown) { clearTimeout(recCountdown.timer); recCountdown = null }
    recBarRect = null
    recBarFull = false
    busy = false
    return tr('已取消录屏', 'Recording cancelled')
  },
  // 记录 135：选区页生命周期落盘（纯黑无提示条＝页面未呈现，需判别窗口层/页面层；SSH 取证入口）
  screen_ui_log(a) {
    capDbg('ui ' + String((a && a.text) || '').slice(0, 200))
    return 'ok'
  },
  screen_capture(a) {
    const mode = parseMode(a)
    return captureFlow(mode, (m) => {
      const s = afterCapture(m)
      if (mode === 'region' || mode === 'scroll') runAutoAction(s)
      return tr(`已截屏 ${s.id}（${s.w}×${s.h}）`, `Captured ${s.id} (${s.w}×${s.h})`)
    }, null, true, mode === 'scroll' ? String((a && a.dir) || 'v') : undefined)
  },

  // 滚动拼接（eSearch 清单第④批）：选区松开后自动滚动逐帧拼接，到底自动停；dir=v 竖/h 横/d 对角
  screen_scroll(a) {
    const dir = String((a && a.dir) || 'v').trim().toLowerCase()
    if (dir !== 'v' && dir !== 'h' && dir !== 'd') throw new Error(tr('dir 仅支持 v（竖向）/ h（横向）/ d（对角）', 'dir only supports v (vertical) / h (horizontal) / d (diagonal)'))
    return captureFlow('scroll', (m) => {
      const s = afterCapture(m)
      runAutoAction(s)
      return tr(`已滚动截屏 ${s.id}（${s.w}×${s.h}）`, `Scroll-captured ${s.id} (${s.w}×${s.h})`)
    }, 'scroll', false, dir)
  },

  // 识字：Windows 离线 OCR。传 id 识别已有截屏；否则先截屏（默认选区）再识别。
  // 结果存 shot.ocr 并开识字子页（复制/翻译/贴图），不走 autoPin。
  screen_ocr(a) {
    const id = String(a.id || '').trim()
    if (id) {
      const s = findShot(id)
      if (!s) throw new Error(tr(`截屏不存在：${id}`, `Screenshot not found: ${id}`))
      return ocrShot(s).then((r) => r.text)
    }
    return captureFlow(parseMode(a), (m) => {
      const s = registerShot(m)
      return ocrShot(s).then((r) => r.text)
    }, 'ocr')
  },

  // 屏幕翻译：OCR 后经宿主 translate 送入现有翻译窗口（LLM 翻译链，遵循仅本地锁）。
  // 传 text 直接翻译；传 id 用已有截屏（有缓存 OCR 则复用）；否则先截屏再识别。
  screen_translate(a) {
    const direct = String(a.text || '').trim()
    if (direct) {
      sendTranslate(direct)
      return tr(`已送入翻译窗口（${direct.length} 字）`, `Sent to the translate window (${direct.length} characters)`)
    }
    const id = String(a.id || '').trim()
    if (id) {
      const s = findShot(id)
      if (!s) throw new Error(tr(`截屏不存在：${id}`, `Screenshot not found: ${id}`))
      const p = s.ocr && s.ocr.text ? Promise.resolve(s.ocr) : ocrShot(s, { open: false })
      return p.then((r) => {
        sendTranslate(r.text)
        return tr(`已识别 ${r.text.length} 字并送入翻译窗口`, `Recognized ${r.text.length} characters and sent to the translate window`)
      })
    }
    return captureFlow(parseMode(a), (m) => {
      const s = registerShot(m)
      return ocrShot(s, { open: false }).then((r) => {
        sendTranslate(r.text)
        return tr(`已识别 ${r.text.length} 字并送入翻译窗口`, `Recognized ${r.text.length} characters and sent to the translate window`)
      })
    }, 'translate')
  },

  // 复制识别文本到剪贴板：传 text 直接复制；传 id 复制该截屏的 OCR 结果。
  screen_copytext(a) {
    let text = String(a.text || '')
    if (!text.trim()) {
      const s = findShot(String(a.id || a._raw || ''))
      if (!s) throw new Error(tr(`截屏不存在：${a.id || a._raw}`, `Screenshot not found: ${a.id || a._raw}`))
      if (!s.ocr || !s.ocr.text) throw new Error(tr('该截屏尚未识别文字，请先「识字」', 'This screenshot has no recognized text yet; run OCR first'))
      text = s.ocr.text
    }
    const tmp = path.join(DATA_DIR, `copytext.${process.pid}.${Date.now()}.tmp`) // 唯一名免并发互覆；失败也清理
    fs.writeFileSync(tmp, text, 'utf8')
    const drop = () => { try { fs.unlinkSync(tmp) } catch { /* 已不存在 */ } }
    return copyTextFile(tmp).then((m) => {
      drop()
      if (m.ok) return tr(`已复制 ${text.length} 字到剪贴板`, `Copied ${text.length} characters to the clipboard`)
      throw new Error(tr('复制失败', 'Copy failed'))
    }, (e) => { drop(); throw e })
  },

  screen_list(a) {
    const q = String(a.query || a._raw || '').trim().toLowerCase()
    const list = state.shots.filter((s) => !q || s.id.toLowerCase().includes(q))
    if (!list.length) return q ? tr(`没有匹配「${q}」的截屏`, `No screenshots matching "${q}"`) : tr('暂无截屏', 'No screenshots yet')
    return tr(`截屏 ${list.length} 张：\n`, `${list.length} screenshot(s):\n`) + list.map((s) => `${s.id} | ${s.w}×${s.h} | ${fmt(s.createdAt)} | ${s.fmt}`).join('\n')
  },

  // 面板/贴图窗口使用：返回图片 base64（可能很大，LLM 慎用）
  screen_get(a) {
    const s = findShot(String(a.id || a._raw || ''))
    if (!s) throw new Error(tr(`截屏不存在：${a.id || a._raw}`, `Screenshot not found: ${a.id || a._raw}`))
    const data = fs.readFileSync(shotPath(s)).toString('base64')
    return JSON.stringify({ id: s.id, w: s.w, h: s.h, scale: s.scale, fmt: s.fmt, createdAt: s.createdAt, data })
  },

  screen_pin(a) {
    const s = findShot(String(a.id || a._raw || ''))
    if (!s) throw new Error(tr(`截屏不存在：${a.id || a._raw}`, `Screenshot not found: ${a.id || a._raw}`))
    openPin(s)
    return tr(`已打开贴图窗口 ${s.id}（${s.w}×${s.h}）`, `Opened pin window ${s.id} (${s.w}×${s.h})`)
  },

  screen_copy(a) {
    const s = findShot(String(a.id || a._raw || ''))
    if (!s) throw new Error(tr(`截屏不存在：${a.id || a._raw}`, `Screenshot not found: ${a.id || a._raw}`))
    return copyImage(shotPath(s)).then((m) => {
      if (m.ok) return tr(`已复制截屏 ${s.id} 到剪贴板`, `Copied screenshot ${s.id} to the clipboard`)
      throw new Error(tr('复制失败', 'Copy failed'))
    })
  },

  screen_saveas(a) {
    const s = findShot(String(a.id || a._raw || ''))
    if (!s) throw new Error(tr(`截屏不存在：${a.id || a._raw}`, `Screenshot not found: ${a.id || a._raw}`))
    const p = IS_MAC
      ? Promise.resolve().then(() => macSaveAs(shotPath(s), s.file))
      : IS_LINUX ? Promise.resolve().then(() => linuxSaveAs(shotPath(s), s.file)) : runExe(['saveas', shotPath(s)], 0)
    return p.then((m) => {
      if (m.cancel) return tr('已取消另存', 'Save-as cancelled')
      if (m.fallback) toast(tr('未找到 zenity，已存到 Pictures：', 'zenity not found; saved to Pictures: ') + m.path)
      return tr(`已另存为 ${m.path}`, `Saved as ${m.path}`)
    })
  },

  screen_delete(a) {
    const id = String(a.id || a._raw || '')
    const i = state.shots.findIndex((x) => x.id === id)
    if (i < 0) throw new Error(tr(`截屏不存在：${id}`, `Screenshot not found: ${id}`))
    const [s] = state.shots.splice(i, 1)
    try { fs.unlinkSync(shotPath(s)) } catch { /* 已不存在 */ }
    cleanPrefs(s.id)
    save()
    return tr(`已删除截屏 ${s.id}`, `Deleted screenshot ${s.id}`)
  },

  screen_folder(a) {
    const id = String(a.id || a._raw || '').trim()
    if (IS_MAC) {
      // macOS 访达：有具体文件时用 open -R 定位并选中；否则打开目录。
      if (id.startsWith('v')) {
        fs.mkdirSync(REC_DIR, { recursive: true })
        const r = findRec(id)
        if (!r) throw new Error(tr(`录屏不存在：${id}`, `Recording not found: ${id}`))
        const child = spawn('open', ['-R', recPath(r)], { detached: true, stdio: 'ignore' })
        child.unref()
        return tr(`已在访达中定位 ${r.id}`, `Revealed ${r.id} in Finder`)
      }
      fs.mkdirSync(SHOTS_DIR, { recursive: true })
      const s = id ? findShot(id) : null
      if (id && !s) throw new Error(tr(`截屏不存在：${id}`, `Screenshot not found: ${id}`))
      const child = spawn('open', s ? ['-R', shotPath(s)] : [SHOTS_DIR], { detached: true, stdio: 'ignore' })
      child.unref()
      return s ? tr(`已在访达中定位 ${s.id}`, `Revealed ${s.id} in Finder`) : tr('已打开截屏文件夹', 'Opened the screenshots folder')
    }
    if (IS_LINUX) {
      // Linux 文件管理器无统一「定位文件」协议，退化为打开所在目录
      const dir = id.startsWith('v') ? REC_DIR : SHOTS_DIR
      fs.mkdirSync(dir, { recursive: true })
      if (id.startsWith('v') && !findRec(id)) throw new Error(tr(`录屏不存在：${id}`, `Recording not found: ${id}`))
      if (!id.startsWith('v') && id && !findShot(id)) throw new Error(tr(`截屏不存在：${id}`, `Screenshot not found: ${id}`))
      openUrl(dir)
      return tr('已打开所在文件夹', 'Opened the containing folder')
    }
    if (id.startsWith('v')) {
      fs.mkdirSync(REC_DIR, { recursive: true })
      const r = findRec(id)
      if (!r) throw new Error(tr(`录屏不存在：${id}`, `Recording not found: ${id}`))
      const child = spawn('explorer.exe', ['/select,', recPath(r)], { detached: true, stdio: 'ignore' })
      child.unref()
      return tr(`已在资源管理器中定位 ${r.id}`, `Located ${r.id} in Explorer`)
    }
    fs.mkdirSync(SHOTS_DIR, { recursive: true })
    const s = id ? findShot(id) : null
    const args = s ? ['/select,', shotPath(s)] : [SHOTS_DIR]
    const child = spawn('explorer.exe', args, { detached: true, stdio: 'ignore' })
    child.unref()
    return s ? tr(`已在资源管理器中定位 ${s.id}`, `Located ${s.id} in Explorer`) : tr('已打开截屏文件夹', 'Opened the screenshots folder')
  },

  // 录屏：ffmpeg gdigrab 画面 + 声音（recSource：system/mic/both/none）+ recbar 工具栏/持久选框。region 选区异步立即返回（F2 精调）；full 光标所在屏；camera 工具栏开始。
  screen_record(a) {
    return recordFlow(parseRecMode(a))
  },

  screen_record_stop() {
    if (!rec) throw new Error(tr('当前没有进行中的录屏', 'No recording is in progress'))
    stopRec()
    return tr('正在停止录屏，完成后气泡通知并登记到列表', 'Stopping the recording; a bubble will notify on completion and it will be listed')
  },

  // 录屏开关（快捷键动作，与面板「录屏」按钮同功能）：进行中=停止；选区相再按=取消；否则 region 选区+工具栏
  screen_record_toggle() {
    if (rec) {
      if (!rec.stopping) stopRec()
      return tr('正在停止录屏，完成后气泡通知并登记到列表', 'Stopping the recording; a bubble will notify on completion and it will be listed')
    }
    if (barChild) {
      try { barChild.stdin.write('q\n') } catch { /* 已退出 */ }
      return tr('已取消录屏选区', 'Recording selection cancelled')
    }
    // 记录 144：Linux 选区相/recbar 相再按=取消（页轮询 status 自关）
    if (IS_LINUX) {
      // 记录 146：倒计时相再按=取消延时开录（sidecar 定时器）
      if (recCountdown) {
        clearTimeout(recCountdown.timer)
        recCountdown = null
        return tr('已取消录屏倒计时', 'Recording countdown cancelled')
      }
      if (pendingSelect && pendingSelect.kind === 'rec') {
        pendingSelect = null
        busy = false
        clearSelFrame()
        return tr('已取消录屏选区', 'Recording selection cancelled')
      }
      if (recBarRect || recBarFull) {
        recBarRect = null
        recBarFull = false
        return tr('已取消录屏工具栏', 'Recording toolbar cancelled')
      }
    }
    return recordFlow('region')
  },

  screen_record_play(a) {
    const r = findRec(String(a.id || a._raw || ''))
    if (!r) throw new Error(tr(`录屏不存在：${a.id || a._raw}`, `Recording not found: ${a.id || a._raw}`))
    openUrl(recPath(r))
    return tr(`已用默认播放器打开 ${r.id}`, `Opened ${r.id} in the default player`)
  },

  // 编辑器子页（预览走本地媒体服务 Range 流）
  screen_record_edit(a) {
    const r = findRec(String(a.id || a._raw || ''))
    if (!r) throw new Error(tr(`录屏不存在：${a.id || a._raw}`, `Recording not found: ${a.id || a._raw}`))
    send({
      id: outSeq++,
      method: 'open',
      params: { page: 'edit', kind: 'rec', id: r.id, title: tr(`编辑 · ${r.id}`, `Edit · ${r.id}`), width: 960, height: 900 },
    })
    return tr(`已打开编辑器 ${r.id}`, `Opened editor for ${r.id}`)
  },

  screen_record_info(a) {
    const r = findRec(String(a.id || a._raw || ''))
    if (!r) throw new Error(tr(`录屏不存在：${a.id || a._raw}`, `Recording not found: ${a.id || a._raw}`))
    const dur = probeDuration(recPath(r)) || r.durationMs / 1000
    return JSON.stringify({ id: r.id, file: r.file, w: r.w, h: r.h, audio: r.audio || 'none', format: r.format || 'mp4', duration: Math.round(dur * 1000) / 1000, url: mediaUrl(r), hasMouse: !!r.mouse })
  },

  // 当前帧存为截屏（逐帧操作：-ss 精确抽帧登记 shots）
  screen_record_frame(a) {
    // 选区/截屏进行中（busy）抽帧会与 captureFlow 预留的 s<seq>.png 同号互覆：先完成或取消选区
    if (busy) throw new Error(tr('已有截屏/选区正在进行，请先完成或取消（Esc）再抽帧', 'A capture/selection is already in progress; finish or cancel it (Esc) before grabbing a frame'))
    const r = findRec(String(a.id || a._raw || ''))
    if (!r) throw new Error(tr(`录屏不存在：${a.id || a._raw}`, `Recording not found: ${a.id || a._raw}`))
    const dur = probeDuration(recPath(r)) || r.durationMs / 1000
    const t = clamp(Number(a.t) || 0, 0, Math.max(0, dur - 0.05))
    fs.mkdirSync(SHOTS_DIR, { recursive: true })
    const out = path.join(SHOTS_DIR, 's' + state.seq + '.png')
    const rr = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', recPath(r), '-frames:v', '1', '-y', out], { encoding: 'utf8', timeout: 20000, windowsHide: true })
    if (rr.status !== 0 || !fs.existsSync(out)) throw new Error(tr('抽帧失败：', 'Frame grab failed: ') + String(rr.stderr || '').slice(-160))
    const sz = probeSize(out) || { w: r.w, h: r.h }
    const s = registerShot({ x: 0, y: 0, w: sz.w, h: sz.h, scale: 1, fmt: 'png', path: out, bytes: fs.statSync(out).size })
    toast(tr(`🎞 已存帧 ${r.id}@${t.toFixed(2)}s → ${s.id}`, `🎞 Saved frame ${r.id}@${t.toFixed(2)}s → ${s.id}`))
    return tr(`已存当前帧为截屏 ${s.id}（${t.toFixed(2)}s，${s.w}×${s.h}）`, `Saved the current frame as screenshot ${s.id} (${t.toFixed(2)}s, ${s.w}×${s.h})`)
  },

  // 导出：时间裁剪 start/end + 空间裁剪 crop + 变速 speed（atempo 音画同步）+ 六格式；异步进度见 board.exporting
  screen_record_export(a) {
    if (exportJob) throw new Error(tr('已有导出正在进行，请等待完成', 'An export is already in progress; wait for it to finish'))
    const r = findRec(String(a.id || a._raw || ''))
    if (!r) throw new Error(tr(`录屏不存在：${a.id || a._raw}`, `Recording not found: ${a.id || a._raw}`))
    const j = exportRec(r, a)
    return tr(`导出已开始 ${j.id}（${j.format}，${j.outDur.toFixed(1)}s），完成气泡通知并登记列表`, `Export started ${j.id} (${j.format}, ${j.outDur.toFixed(1)}s); a bubble will notify on completion and it will be listed`)
  },

  screen_record_delete(a) {
    const id = String(a.id || a._raw || '')
    const i = state.recordings.findIndex((x) => x.id === id)
    if (i < 0) throw new Error(tr(`录屏不存在：${id}`, `Recording not found: ${id}`))
    if (exportJob && exportJob.srcId === id) throw new Error(tr('该录屏正在导出，请等待完成后再删除', 'This recording is being exported; wait for it to finish before deleting'))
    const [r] = state.recordings.splice(i, 1)
    try { fs.unlinkSync(recPath(r)) } catch { /* 已不存在 */ }
    if (r.mouse) { try { fs.unlinkSync(path.join(REC_DIR, r.mouse)) } catch { /* 已不存在 */ } }
    for (const suffix of ['.video.mp4', '.pcm']) {
      try { fs.unlinkSync(path.join(REC_DIR, r.id + suffix)) } catch { /* 已不存在 */ }
    }
    save()
    return tr(`已删除录屏 ${r.id}`, `Deleted recording ${r.id}`)
  },

  // 以图搜图：百度 graph 直传开结果页；失败兜底复制图片+打开引擎页。
  screen_search(a) {
    const s = findShot(String(a.id || a._raw || ''))
    if (!s) throw new Error(tr(`截屏不存在：${a.id || a._raw}`, `Screenshot not found: ${a.id || a._raw}`))
    return searchShot(s)
  },

  // 面板偏好（置顶、自动贴图、贴图窗可见度/尺寸/缩放），面板 UI 使用；随 screen_board 下发
  // 采集设备枚举（面板摄像头/声音下拉用）：dshow 音频=麦克风、视频=摄像头。
  screen_devices() {
    if (IS_LINUX || IS_MAC) return JSON.stringify({ mics: [], cameras: [] }) // Linux/macOS 采集设备枚举待录屏移植（记录 129/218）
    return JSON.stringify({ mics: listMicDevices(), cameras: listVideoDevices() })
  },

  // macOS 打开「屏幕录制」隐私设置面板（首次授权引导；不修改系统设置，由用户手动勾选）。
  screen_open_perms() {
    if (!IS_MAC) return tr('仅 macOS 需要屏幕录制授权', 'Screen Recording permission is only needed on macOS')
    const child = spawn('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'], { detached: true, stdio: 'ignore' })
    child.unref()
    return macPermHint()
  },

  screen_prefs(a) {
    if (a.panelTopmost !== undefined) state.prefs.panelTopmost = !!a.panelTopmost
    if (a.autoPin !== undefined) state.prefs.autoPin = !!a.autoPin
    if (a.autoCopy !== undefined) state.prefs.autoCopy = !!a.autoCopy
    if (a.recSource !== undefined) {
      const s = String(a.recSource)
      if (REC_SOURCES.indexOf(s) >= 0) state.prefs.recSource = s
    }
    if (a.camDevice !== undefined) state.prefs.camDevice = String(a.camDevice).slice(0, 200)
    if (a.vbOn !== undefined) state.prefs.vbOn = !!a.vbOn
    if (a.vbKey !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(a.vbKey))) state.prefs.vbKey = String(a.vbKey)
    if (a.vbTol !== undefined) {
      const n = Number(a.vbTol)
      if (Number.isFinite(n)) state.prefs.vbTol = Math.round(clamp(n, 0.05, 1) * 100) / 100
    }
    if (a.vbBg !== undefined) state.prefs.vbBg = String(a.vbBg).slice(0, 500)
    if (a.cursorHint !== undefined) state.prefs.cursorHint = !!a.cursorHint
    if (a.keyHint !== undefined) state.prefs.keyHint = !!a.keyHint
    if (a.autoAction !== undefined) {
      const s = String(a.autoAction)
      if (s === 'copy') {
        state.prefs.autoCopy = true
        state.prefs.autoAction = 'none'
      } else if (AUTO_ACTIONS.indexOf(s) >= 0) {
        state.prefs.autoAction = s
      }
    }
    if (a.opacity && typeof a.opacity === 'object') {
      if (!state.prefs.opacity) state.prefs.opacity = {}
      for (const [id, v] of Object.entries(a.opacity)) {
        const n = Math.round(Number(v))
        if (!id || !Number.isFinite(n)) continue
        state.prefs.opacity[id] = clamp(n, 20, 100)
      }
    }
    if (a.size && typeof a.size === 'object') {
      if (!state.prefs.size) state.prefs.size = {}
      for (const [id, wh] of Object.entries(a.size)) {
        if (!id || !Array.isArray(wh) || wh.length !== 2) continue
        const w = Math.round(Number(wh[0]))
        const h = Math.round(Number(wh[1]))
        if (!Number.isFinite(w) || !Number.isFinite(h)) continue
        state.prefs.size[id] = [clamp(w, 260, 1600), clamp(h, 260, 1200)]
      }
    }
    if (a.zoom && typeof a.zoom === 'object') {
      if (!state.prefs.zoom) state.prefs.zoom = {}
      for (const [id, v] of Object.entries(a.zoom)) {
        const n = Number(v)
        if (!id || !Number.isFinite(n)) continue
        state.prefs.zoom[id] = Math.round(clamp(n, 0.1, 8) * 100) / 100
      }
    }
    save()
    return tr('已保存面板偏好', 'Panel preferences saved')
  },

  screen_board() {
    return JSON.stringify({
      ...state,
      recording: rec ? { id: rec.id, w: rec.w, h: rec.h, mode: rec.mode, source: rec.source, startedAt: rec.startedAt, stopping: rec.stopping } : null,
      mediaPort,
      platform: process.platform,
      screenPerm: macScreenPerm(), // macOS 屏幕录制授权预检；其它平台为 null
      exporting: exportJob ? { id: exportJob.id, srcId: exportJob.srcId, format: exportJob.format, pct: exportJob.pct } : null,
    })
  },
}

// ---------- RPC ----------

rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg && typeof msg.id === 'number' && !msg.method) {
    const p = hostPending.get(msg.id)
    if (p) {
      hostPending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.result || {})
    }
    return
  }
  if (!msg || typeof msg.id !== 'number' || !msg.method) return

  if (msg.method === 'initialize') {
    config = (msg.params && msg.params.config) || {}
    setLang(msg.params && msg.params.language)
    load()
    if (IS_MAC) macScreenPerm() // 预检屏幕录制授权并落诊断日志（不弹窗、不改设置），预热缓存
    fs.mkdirSync(SHOTS_DIR, { recursive: true })
    cleanRecTemps()
    startMediaServer()
    send({ id: msg.id, result: { ok: true } })
    return
  }

  if (msg.method === 'command.invoke') {
    const name = msg.params && msg.params.name
    const text = (msg.params && msg.params.args && msg.params.args.text) || ''
    const fn = handlers[name]
    if (!fn) { send({ id: msg.id, error: tr(`未知命令：${name}`, `Unknown command: ${name}`) }); return }
    try {
      const r = fn(parseArgs(text))
      if (r && typeof r.then === 'function') {
        r.then((text2) => send({ id: msg.id, result: { text: String(text2), speak: false } }))
          .catch((e) => send({ id: msg.id, error: String(e && e.message ? e.message : e) }))
      } else {
        send({ id: msg.id, result: { text: String(r), speak: false } })
      }
    } catch (e) {
      send({ id: msg.id, error: String(e && e.message ? e.message : e) })
    }
    return
  }

  if (msg.method === 'event') {
    const eventName = msg.params && msg.params.name
    const payload = (msg.params && msg.params.payload) || {}
    if (eventName === 'ui.language-changed') setLang(payload.language)
    send({ id: msg.id, result: { ok: true } })
    return
  }

  send({ id: msg.id, error: tr(`未知方法：${msg.method}`, `Unknown method: ${msg.method}`) })
})

// 退出统一收口：停录屏/覆盖层/轨迹/工具栏 + 杀选区覆盖层与工具栏孤儿，再限时等混流收尾（rec 置空）后退出，
// 避免立即 exit 丢正在收尾的录屏、或漏杀 mouseChild/barChild/activeChild 留孤儿。
let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  if (rec) stopRec()
  if (barChild) { try { barChild.kill() } catch { /* 已退出 */ } }
  for (const c of activeChildren) { try { c.kill() } catch { /* 已退出 */ } }
  const t0 = Date.now()
  const wait = () => {
    if (!rec || Date.now() - t0 > 5000) { process.exit(0) }
    setTimeout(wait, 100)
  }
  wait()
}
process.on('SIGTERM', shutdown)
process.on('disconnect', shutdown)
// 宿主崩溃/强杀时 stdin EOF：与 SIGTERM 同样优雅停录屏后退出，避免孤儿进程
rl.on('close', shutdown)