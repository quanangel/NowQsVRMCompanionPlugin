# NowQsVRMCompanion Plugin Development Guide

English | [简体中文](PLUGINS.zh-CN.md)

NowQsVRMCompanion's plugin system uses an **out-of-process sidecar + NDJSON JSON-RPC** architecture: a plugin is an independent executable (Go / Rust / Node / Python, etc.) that communicates with the host through line-delimited JSON on stdin/stdout.

> This guide is maintained in the plugin repository (moved from the main app repository in record 193; available in English and Simplified Chinese since record 196). The host application lives in [NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion); this repository provides official plugins, the `plugin-template` scaffold and the official market index `market/index.json`.

## Table of Contents

1. [Quick Start](#1-quick-start)
2. [Plugin Directory Structure](#2-plugin-directory-structure)
3. [Manifest manifest.json](#3-manifest-manifestjson)
4. [Extension Points](#4-extension-points)
5. [RPC Protocol](#5-rpc-protocol)
6. [Lifecycle and Timeouts](#6-lifecycle-and-timeouts)
7. [Installation and Enabling](#7-installation-and-enabling)
8. [Permissions and Security](#8-permissions-and-security)
9. [Complete Example](#9-complete-example)
10. [Debugging Tips](#10-debugging-tips)

---

## 1. Quick Start

Create the directory `%APPDATA%\NowQsVRMCompanion\plugins\my.first\` and put two files in it:

**manifest.json**
```json
{
  "schemaVersion": 1,
  "id": "my.first",
  "name": "My First Plugin",
  "version": "1.0.0",
  "apiVersion": "1",
  "description": "Echoes input",
  "entry": { "command": "node", "args": ["plugin.js"] },
  "contributes": {
    "commands": [
      { "name": "hello", "usage": "/hello name", "description": "Say hello" }
    ]
  }
}
```

**plugin.js**
```js
const readline = require('readline')
const rl = readline.createInterface({ input: process.stdin, terminal: false })

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }

rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { ok: true } })
  }
  if (msg.method === 'command.invoke') {
    const text = msg.params.args.text
    send({ id: msg.id, result: { text: `Hello, ${text || 'world'}!`, speak: false } })
  }
})
```

Open the app → Plugin Manager → Installed → Refresh to see "My First Plugin". In chat, type `/hello ...` or press `Ctrl+Shift+Space` and search for "hello" to run it.

> Text fields such as name/description support zh/en bilingual objects (and remain compatible with plain strings as shown above); see §3 "Localized Text". For a complete scaffold, see [`plugin-template/`](plugin-template/) in this repository.

---

## 2. Plugin Directory Structure

```
%APPDATA%\NowQsVRMCompanion\plugins\<id>\
├── manifest.json          # Required
├── plugin.js              # Main program referenced by entry.command
└── ui\                    # Optional: UI panel page (single-file HTML)
    └── index.html
```

- `<id>` must match the manifest's `id` and may contain only `[A-Za-z0-9._-]`
- `entry.command` can be any executable path (relative to the plugin directory) or a system command (such as `node`/`python`)
- `entry.args` are the arguments passed to the command
- **Runtime must be installed and on PATH**: the example plugins are all Node.js sidecars (`entry.command=node`). If Node.js is missing, invoking them reports "command node not found…" with installation guidance (Ubuntu/Debian: `sudo apt install nodejs`; the deb package recommends nodejs, so apt installs it by default). Example plugins live in this repository; the main app no longer bundles or auto-seeds them—install them through the Plugin Market, by copying into the plugin directory, or via zip
- **Cross-platform paths**: on Linux the plugin directory is `~/.config/NowQsVRMCompanion/plugins/`; on macOS it is `~/Library/Application Support/NowQsVRMCompanion/plugins/` (the `%APPDATA%\NowQsVRMCompanion\` paths below follow the same pattern)

### Host Implementation (Contributors)

The host-side plugin implementation lives in the main app repository [NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion): `internal/plugin` (manifest parsing, discovery, lifecycle, NDJSON RPC, zip installation); plugin panel/sub-page windows live in `internal/window`, plugin global shortcuts in `internal/shortcut` (targets injected by `main.go`), and the LLM tool bridge in `internal/agent`. `main.go` only wires things together; `embeds.go` centralizes `go:embed` declarations and injects them into domain packages.

---

## 3. Manifest manifest.json

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `schemaVersion` | int | Yes | Fixed `1` |
| `id` | string | Yes | Globally unique, `[A-Za-z0-9._-]`, reverse-domain style such as `com.example.weather` recommended |
| `name` | string or bilingual | Yes | Display name (bilingual; see below) |
| `version` | string | Yes | Semantic version |
| `apiVersion` | string | Yes | Fixed `"1"` (loading is rejected on mismatch) |
| `description` | string or bilingual | No | Description |
| `author` | string | No | Author |
| `entry.command` | string | Yes | Executable (relative to the plugin directory or on system PATH) |
| `entry.args` | string[] | No | Command arguments |
| `permissions` | string[] | No | Declared permissions (see §8) |
| `contributes.commands` | array | No | Command declarations |
| `contributes.events` | string[] | No | Subscribed event names |
| `contributes.ui.toolbar` | array | No | Toolbar buttons |
| `contributes.ui.panel` | object | No | UI panel |
| `config` | object | No | Configuration schema |
| `keepAlive` | bool | No | Resident process: never idle-reclaimed (see §6); default `false` |
| `platforms` | string[] | No | Supported operating systems (`windows`/`linux`/`darwin`); omitted = all platforms (see below) |

### Localized Text (v0.104)

All **user-visible text fields** in the manifest support bilingual values: either a plain string (language-neutral, shown in both zh/en, compatible with older manifests) or a `{"zh":"…","en":"…"}` object resolved according to the UI language:

```json
"name": { "zh": "天气助手", "en": "Weather Helper" },
"description": { "zh": "查询天气", "en": "Query the weather" }
```

- **Supported fields**: `name`, `description`, `contributes.commands[].usage/description`, `contributes.shortcuts[].name`, `contributes.ui.toolbar[].label/title`, `contributes.ui.panel.title`, `config.*.label/description`
- **Fallback rules**: missing `en` falls back to `zh`, missing `zh` falls back to `en`; plain strings display as-is in both languages
- **Live refresh**: on language change the host re-resolves all manifest text and emits `plugins:changed`—the plugin list / plugin settings window / command palette / toolbar buttons / panel window title update immediately without restarting plugins
- **Still untranslated data**: `id`/`version`/command `name`/shortcut `id`/accelerators/config `default` and `options` values/`entry` paths; user content inside plugin UIs is likewise untranslated
- Command `description` also serves as the **LLM tool description**—models see the English description in the English UI
- For complete examples, see `plugin-template` and the manifests of the official plugins in this repository (`demo.echo`, `nowqs.notes`, `nowqs.todos`, `nowqs.reminders`, `nowqs.screen`)

### Platform Declaration (v0.107)

The host supports Windows / Linux / macOS. If a plugin depends on platform-specific capabilities (such as Windows csc/WinForms/gdigrab/WASAPI), declare them with `platforms`:

```json
"platforms": ["windows"]
```

- Values: `windows` / `linux` / `darwin` (matched against `runtime.GOOS`, case-insensitive); **omitted = all platforms**
- On a non-matching system the plugin remains visible in Plugin Manager but is marked "This plugin only supports …"; its **process is not started**, and all commands/toolbar/shortcuts/event hooks/LLM tools are inactive
- In this repository, `nowqs.screen` (screenshot/recording/offline OCR) and `nowqs.videofactory` (batch video conversion/compression; FFmpeg engine auto-detected/downloaded per platform, and the panel minimize button on Linux needs `xdotool` or `wmctrl`) declare `["windows","linux","darwin"]` (full features on Windows; on Linux the capture core chain landed in record 127, the annotation editor in 139 and recording in 144; on macOS the capture core chain landed in record 218, with recording/camera/scrolling capture still pending—see below); `nowqs.audiostation`, `nowqs.newsnow`, `nowqs.notes`, `nowqs.todos`, `nowqs.reminders` and `demo.echo` are pure Node implementations and work on all platforms
- Cross-platform plugins should note host capability differences: Linux system speech needs `espeak-ng` and clipboard needs `wl-clipboard`/`xclip`/`xsel`; macOS uses system `say`/`pbpaste`; local speech recognition (SAPI) is Windows-only, with other platforms using cloud Whisper; gaze follow/idle dozing are disabled on non-Windows platforms (except Linux/X11 in cgo builds—see the main app README)

### nowqs.screen Linux / macOS Boundaries (v0.109, plugin 1.24.1)

Linux has ported the core screenshot, annotation, OCR, translation and recording pipeline; macOS has ported the capture core chain (screenshot, annotation, pin, OCR, translation, reverse image search). Windows-only capabilities (camera/virtual background, cursor highlight/key-press overlay, scrolling capture, etc.) are still being ported:

- **Capture backends (three-tier ladder)**: **Wayland GNOME** prefers `xdg-desktop-portal` Screenshot (compositor-authorized, no extra permission needed; falls back after the legacy `org.gnome.Shell.Screenshot` was rejected in GNOME 50), with **wlroots** falling back to `grim`; **X11** captures a single frame via `ffmpeg x11grab` (requires `ffmpeg` on PATH), with monitor/cursor positioning via `xrandr`/`xdotool`. The selection overlay is a host fullscreen frameless sub-page (`open` with `fullscreen:true, chrome:false`): capture a frozen frame first, then open the page (so the overlay itself is not captured), drag-select → crop in-page → return base64 to save and register
- **Annotation editor** (aligned with Windows since record 139): 9 tools (move/rectangle/ellipse/arrow/pen/text/mosaic/color picker/blur), 8 colors × 3 line widths, rounded corners/feathering, undo, F2 four-operation fine adjustment, magnifier color picker/coordinates, text input; icons use inline SVG to avoid missing glyphs
- **OCR/clipboard/save-as/open**: OCR via `tesseract` (`sudo apt install tesseract-ocr tesseract-ocr-chi-sim`, automatically selects `chi_sim+eng`); clipboard via `xclip` (X11)/`wl-copy` (Wayland); save-as via `zenity` dialogs, defaulting to `~/Pictures`; open via `xdg-open` (external playback and similar proactively discover `XAUTHORITY` to support VLC/XWayland)
- **Recording** (records 144/146/147): Wayland GNOME Screencast (`org.gnome.Shell.Screencast`, default h264/mp4) / X11 `x11grab` video + `pulse` system/microphone audio (`default.monitor`/`default`, degrading to video-only without pulse); the web recording toolbar supports audio source, region/fullscreen options, a 3-second countdown that hides itself (the start delay is held by the sidecar so closing the window does not cancel the timer), stop and timer; playback/open uses `openUrl` with proactive `XAUTHORITY` discovery
- **macOS (record 218, host v0.109.0+ / `minAppVersion` 0.109.0)**: capture via system `/usr/sbin/screencapture -x -t png -R x,y,w,h` with logical-point coordinates from JXA `NSScreen.screens` / `NSEvent.mouseLocation` (top-left origin, Y down); PNG IHDR physical pixels determine the Retina `scale` (2× on Retina); the selection overlay reuses the host fullscreen frameless sub-page, with the host placing it on the cursor's display via `internal/window/pluginfull_darwin.go` (NSScreen/NSEvent on the main thread); the annotation editor is aligned with Windows; clipboard = `osascript` PNG (`«class PNGf»`) / `pbcopy`; offline OCR = system Vision (`VNRecognizeTextRequest`, `zh-Hans`+`zh-Hant`+`en-US`, no third-party dependencies); translation uses OCR + host translate; reverse image search falls back to clipboard + browser; save-as = `osascript choose file name`; open/reveal = `open` / `open -R`. First capture requires **Screen Recording** permission (System Settings → Privacy & Security → Screen Recording → enable NowQsVRMCompanion → restart the app); the panel preflights permission via JXA-bound `CGPreflightScreenCaptureAccess` (`screen_board.screenPerm`, result cached for 5 s), shows the permission hint and Open Settings button when not granted or detection fails, and hides them automatically once granted (`screen_open_perms` only opens the settings pane and never changes system settings)
- **Still pending port**: camera/virtual background, cursor highlight/key-press overlay, scrolling capture (and Windows-only editor capabilities such as auto-zoom based on mouse tracking)—the panel automatically hides the corresponding entries on Linux, and command invocations return a clear "pending port" message; on **macOS**, screen/camera recording, scrolling capture and cursor/key-press overlays are also not yet ported—the panel hides those entries and command invocations return a clear message
- Missing dependency tools return readable errors (with install commands) instead of failing silently; Wayland compositors forbid client window positioning, so fullscreen sub-pages degrade to compositor fullscreen; on macOS, capture failures report the Screen Recording authorization path and the panel can open System Settings; once permission is granted, the permission hint and button are hidden automatically

### Command Declarations

```json
{ "name": "weather", "usage": { "zh": "/weather 城市", "en": "/weather city" }, "description": { "zh": "查询天气", "en": "Query the weather" } }
```

- `name`: globally unique (different plugins cannot share a command name)
- `usage`: shown in the command palette and help; pure syntax (no Chinese) may be a plain string
- `description`: short description; both `usage`/`description` support bilingual values (see above)
- `hidden` (bool, v0.107): when `true`, the command **does not appear in the command palette and is not exposed as an LLM tool**; it is only callable from the plugin UI bridge `invoke` (internal protocol commands, such as the `screen_select_frame/done/cancel` Linux/macOS selection-page protocol and `screen_open_perms` in `nowqs.screen`). The bridge `invoke` allowlist is still validated against manifest declarations, so hidden commands must be declared in the manifest to be callable from the page

### Toolbar Buttons

```json
{ "label": { "zh": "天", "en": "Wx" }, "title": { "zh": "天气助手", "en": "Weather Helper" }, "command": "weather" }
```

- A plugin displays **at most 1 button** on the main UI, taking the **first** entry of the `toolbar` array; remaining declarations are for documentation/future extension only
- `label`/`title` support bilingual values; `label` should be short (the button slot is narrow)
- `panel: true`: clicking opens the UI panel instead of invoking a command
- **Hidden by default** from the main UI button group; users enable it per plugin in **Plugin Manager → Installed → Settings**
- Each plugin can also bind one dedicated global shortcut that triggers the same default action as its main UI button

### UI Panel

```json
"panel": { "title": { "zh": "天气面板", "en": "Weather Panel" }, "entry": "ui/index.html", "width": 420, "height": 480 }
```

- `entry`: path to an HTML file relative to the plugin directory
- `title` supports bilingual values and refreshes live in the panel window title when the language changes; titles set by the plugin UI through the bridge `title` message (e.g. sub-pages) must be re-sent by the plugin on language change
- The panel runs in a **sandboxed iframe** (`sandbox="allow-scripts allow-forms"`) and communicates with the host through a `postMessage` bridge
- **Single-file HTML**: relative resources are not supported yet (inline CSS/JS or use data URLs)
- **Theme and localization**: panels should listen for `init` (carrying `theme`/`language`) plus `theme`/`language` messages and update live; the light theme keeps a transparent background (showing the host glass background), dark theme overrides `body[data-theme="dark"]` to `#0e111a`; after a language switch, re-render already-rendered dynamic content in the current language in addition to static text. See [`plugin-template/ui/index.html`](plugin-template/ui/index.html) in this repository for the reference pattern (including focus/disabled/scrollbar/light-dark styles)

### Configuration Items

```json
"config": {
  "apiKey": { "type": "string", "label": "API Key", "secret": true },
  "city": { "type": "string", "label": { "zh": "默认城市", "en": "Default city" }, "default": "北京" },
  "unit": { "type": "select", "label": { "zh": "温度单位", "en": "Temperature unit" }, "options": ["摄氏", "华氏"] },
  "autoSpeak": { "type": "bool", "label": { "zh": "自动朗读", "en": "Auto speak" } }
}
```

- Fields with `secret: true` are stored encrypted (Windows DPAPI; Linux/macOS AES-256-GCM with a per-user `0600` key file) and shown as password inputs in settings
- `label`/`description` support bilingual values; `default`/`options` are **configuration values (data) and are not translated**
- Configuration values are delivered in `initialize` via `params.config` (secrets decrypted to plaintext)
- Saving configuration restarts the plugin process to apply the new values

---

## 4. Extension Points

| Extension point | Status | Trigger |
|-----------------|--------|---------|
| Commands (`/xxx`) | ✅ Implemented | Type `/command args` in chat or search and execute from the command palette |
| Toolbar button | ✅ Implemented | Hidden by default; at most 1 per plugin, enabled by the user in plugin settings |
| Dedicated shortcut | ✅ Implemented | Bind a global shortcut for the default action in plugin settings; manifests can declare multi-action shortcuts (see below) |
| UI panel | ✅ Implemented | `panel:true` toolbar button, "Open panel" from the command palette, or the plugin settings window |
| Event hooks | ✅ Implemented | See the table below |
| LLM tool calls | ✅ Implemented | After enabling in Plugin Manager → Installed, models can invoke plugin commands automatically |

### Plugin Buttons and Shortcuts

- Toolbar buttons are declared by `contributes.ui.toolbar` in the manifest but **do not appear automatically** on the main UI
- In **Plugin Manager → Installed**, each plugin card has a "Settings" button on the right that opens a **dedicated settings window** for that plugin
- In the plugin settings window:
  - **Show in main UI button group**: only available for plugins that declare a toolbar button
  - **Hotkey**: for example `Ctrl+Alt+1`; leave empty to unbind; conflicts are reported
  - Plugin-specific configuration (such as API keys) is edited here too
- **A plugin displays at most 1 button**, taking the first entry of `toolbar`: `panel:true` opens the panel, otherwise invokes its command; without a toolbar declaration it falls back to the panel or the first command
- The hotkey and the main UI button run the same default action; changes take effect immediately, and hotkeys are unregistered automatically when the plugin is disabled

### Action Shortcuts (Multi-Action)

A manifest can declare multiple actions with `contributes.shortcuts`, each independently bound to a global shortcut:

```json
"shortcuts": [
  { "id": "region", "name": { "zh": "区域截屏", "en": "Region capture" }, "command": "screen_capture", "args": "{\"mode\":\"region\"}", "default": "Ctrl+Alt+A" },
  { "id": "panel", "name": { "zh": "插件面板", "en": "Plugin panel" }, "panel": true, "default": "Ctrl+Alt+O" },
  { "id": "record", "name": { "zh": "录屏开关", "en": "Toggle recording" }, "command": "screen_record_toggle", "default": "Ctrl+Alt+R" }
]
```

- Fields: `id`/`name` required (`id` unique within the plugin, `name` supports bilingual values); `command` invokes a declared command (`args` is a JSON string passed as `text`); `panel: true` toggles the **panel** (press again to hide) and requires a declared `ui.panel`; `default` is the default accelerator
- In the plugin settings window's "Action hotkeys" section, edit row by row: a present key means a user override (**empty = unbound**), an absent key uses the manifest `default`; saving submits once and re-registers immediately, with per-row conflict messages
- Registration key `plugin:id[:action]`, sharing conflict detection with the default action shortcut; all unregistered when the plugin is disabled/uninstalled
- Window operations such as panels run synchronously on the main thread (Wails cannot create windows from a background goroutine); command RPC is asynchronous and non-blocking
- The screen plugin ships three built-in actions: region capture `Ctrl+Alt+A`, plugin panel `Ctrl+Alt+O`, toggle recording `Ctrl+Alt+R` (when recording = stop and save, otherwise start fullscreen with the preferred audio source)

### Event List

| Event name | Trigger | Can rewrite | Timeout |
|------------|---------|-------------|---------|
| `app.startup` | After host startup (only plugins subscribed to this event are launched) | No | 2s (async) |
| `chat.before_send` | Before the user's message is sent | **Yes** (return `{"text":"rewritten"}`) | 300ms/plugin |
| `chat.reply` | After a reply is generated | No (notification only) | 2s (async) |
| `ui.language-changed` | After the UI language changes (v0.102) | No (notification only) | 2s (async) |

- `ui.language-changed` is a **broadcast**: sent to all running plugins (not restricted by `contributes.events` subscriptions), payload `{"language":"zh"|"en"}`; plugins may ignore it, while keepAlive plugins can refresh their own text live from it

### LLM Tool Calls

After enabling "Enable LLM tool calls" in Plugin Manager → Installed, commands from all enabled plugins are exposed to the model:

- The tool argument schema is fixed as `{"text": string}`
- Flow: model issues one tool request → host runs the plugin command → result is fed back → model generates the final answer (**non-streaming**)
- If any step exceeds 90s, it automatically falls back to plain streaming chat and notifies the user
- With many commands or a small model, keep only the necessary plugins to reduce tool-selection burden

### Localization (zh/en, v0.100–v0.104)

The host UI is bilingual (switch in Settings → General; follows the system by default). Plugin-side conventions:

- **Bilingual manifest text (v0.104)**: `name`/`description`/command `usage`/`description`/shortcut names/toolbar `label`/`title`/panel title/config `label`/`description` support `{"zh":…,"en":…}` objects (plain strings remain compatible); the host resolves them according to the UI language and **refreshes live** (see §3 "Localized Text")
- **`initialize` delivers `params.language`** (`zh`/`en`): the plugin chooses its own text dictionary at startup
- **`ui.language-changed` event**: broadcast to all running plugins on language change (payload `{"language":…}`), received without subscribing; keepAlive plugins refresh their text live from it
- **Panel bridge**: the `init` message carries `theme`/`language`; on language/theme changes the host also sends `{"vrc":true,"type":"language","language":…}` / `{"vrc":true,"type":"theme","theme":…}` (see §5); plugin UIs should listen for these messages and update live (static text + dynamic output; transparent light background, dark `body[data-theme="dark"]`)
- **Plugin runtime text is self-maintained**: command replies/bubbles/UI dynamic content use the plugin's own zh/en dictionaries switched by `language` (pattern: `let LANG='zh'; const m=(zh,en)=>…`, see `plugin-template` in this repository); user content (note bodies, etc.) is data and is not translated
- Host-side errors/bubbles/tray/window titles are already bilingual (shared `i18n` package); plugins do not need to handle them

---

## 5. RPC Protocol

Communication uses **line-delimited JSON** (NDJSON): each message is one JSON object per line, terminated by `\n`.

### Host → Plugin

**initialize (handshake)**
```json
{"id":1,"method":"initialize","params":{"apiVersion":"1","pluginId":"my.first","permissions":[],"dir":"C:\\...\\plugins\\my.first","config":{"city":"Beijing"},"language":"zh"}}
```

- `permissions` echoes the manifest declaration (`[]` when the manifest declares none, as in the quick-start example). Only `notify` / `translate` / `ui.panel` / `network` are real permissions (§8); the legacy `chat.append` permission shown in older examples was never implemented by the host (still unimplemented as of v0.113) and has no effect — to write into chat, use the panel bridge `chat.append` (below) or `notify` with `chat:true`.
- `language`: the host's currently effective UI language (`zh`/`en`, delivered since v0.102); plugins choose their text dictionary from it. On language change, refresh live via the `ui.language-changed` event and the panel bridge `language` message (see §4 "Localization")

**command.invoke (run command)**
```json
{"id":2,"method":"command.invoke","params":{"name":"weather","args":{"text":"Shanghai","raw":"Shanghai"}}}
```

**event (event notification)**
```json
{"id":3,"method":"event","params":{"name":"chat.reply","payload":{"text":"Hello","provider":"ollama","kind":"local"}}}
```

### Plugin → Host

**Response** (must carry the same `id` as the request)
```json
{"id":2,"result":{"text":"Shanghai 26°C","speak":false}}
```

**Error**
```json
{"id":2,"error":"City not found"}
```

**Proactive requests** (carry `method` and a self-incrementing `id`; host replies `{id,result/error}` correlated by `id`—`nowqs.screen`'s `hostCall` uses this to obtain the `open` placement rectangle; fire-and-forget when no reply is needed)
```json
{"id":10,"method":"notify","params":{"text":"Reminder text","speak":false,"chat":true}}
{"id":11,"method":"ping","params":{}}
{"id":12,"method":"open","params":{"page":"pin","kind":"shot","id":"s1","title":"Pin · s1","width":500,"height":400}}
{"id":13,"method":"translate","params":{"text":"Text to translate"}}
{"id":14,"method":"open","params":{"page":"select","kind":"cap","id":"p1","chrome":false,"fullscreen":true}}
```

- `notify`: requires `notify` in the manifest's `permissions`; when `chat:false` it shows only a bubble and does not enter chat
- `open`: proactively opens a **sub-page window for this plugin** (same protocol as the panel bridge `open`, reusing windows by key); requires `ui.panel` in the manifest; used for scenarios such as automatically pinning a screenshot after capture
  - `chrome` (bool, v0.107, default `true`): `false` hides the sub-page title bar/resize corners and fills the whole window with the iframe (whole-window UIs such as selection overlays)
  - `fullscreen` (bool, v0.107, default `false`): `true` fills the **monitor under the cursor** (host queries placement per platform: Windows `MonitorFromPoint`, Linux GDK/X11, macOS `NSScreen`/`NSEvent` in logical points with a top-left origin; on Wayland where clients cannot position windows it falls back to compositor fullscreen), skipping the usual size clamping
  - The response `result` returns the placement rectangle `{ok:true,x,y,w,h}` (logical pixels; `w/h=0` when not fullscreen) so plugins can convert screen coordinates
- `translate`: requires `translate` in the manifest's `permissions`; opens the host translation window with the given text (same pipeline as clipboard translation / command palette, using the dual-channel LLM and honoring the "Local only" privacy lock); used for screen translation and similar scenarios
- Single-line JSON limit: **16MB** (since v0.72, previously 1MB; supports returning full-screen images as base64)

### command.invoke Return Format

```json
{ "text": "Reply text", "speak": true }
```

- `text`: displayed in the chat bubble and chat window
- `speak: true`: triggers TTS speech

### chat.before_send Return Format

```json
{ "text": "Rewritten message" }
```

### UI Panel postMessage Bridge

Panel HTML (sandboxed iframe) communicates with the host via `parent.postMessage`:

**Plugin → Host**
```js
parent.postMessage({ vrc: true, type: 'ready' }, '*') // Notify ready
parent.postMessage({ vrc: true, type: 'invoke', id: 1, name: 'weather', args: 'Shanghai' }, '*')
parent.postMessage({ vrc: true, type: 'chat.append', text: 'Message appended to chat' }, '*') // Panel bridge, available in v0.113
parent.postMessage({ vrc: true, type: 'toast', text: 'Toast text' }, '*')
parent.postMessage({ vrc: true, type: 'close' }, '*')
parent.postMessage({ vrc: true, type: 'drag' }, '*') // Start a native window drag (Linux/macOS; ignored on Windows; host v0.112.0+)
parent.postMessage({ vrc: true, type: 'help', visible: true, on: false }, '*') // Title-bar help (?) button (host v0.93+)
```

`ready` causes the host to send one `init`; `invoke` can only call commands declared in this plugin's manifest. `chat.append` appends text to the chat window and is a panel-bridge message only (available in v0.113; it emits `chat:append` / `ui:chat-reply`), unrelated to the unimplemented manifest permission of the same name. `drag` lets a frameless sub-page (`chrome:false`) move its window on Linux GTK (`gtk_window_begin_move_drag`) and macOS (`performWindowDragWithEvent`) by calling the Wails runtime `wails:drag`; send it synchronously from `pointerdown` so the host still has the native press event. The host ignores it on Windows, where frameless plugins keep using their own Win32 drag helper. `help` declares the title-bar help (?) button: `visible:false` hides it and `on` sets its pressed state; clicking the button sends `help-toggle` back to the panel (host → plugin), so the plugin can toggle its own help overlay.

**Host → Plugin**
```json
{ "vrc": true, "type": "init", "pluginId": "my.first", "page": "", "kind": "", "id": "", "theme": "light", "language": "zh" }
{ "vrc": true, "type": "theme", "theme": "dark" }
{ "vrc": true, "type": "language", "language": "en" }
{ "vrc": true, "type": "help-toggle" }
{ "vrc": true, "type": "result", "id": 1, "text": "Shanghai 26°C" }
{ "vrc": true, "type": "result", "id": 1, "error": "City not found" }
```

- `init` is sent once on iframe load and once upon receiving `ready`; `page`/`kind`/`id` are non-empty only for sub-page windows
- `theme`/`language` are re-sent when settings change (`config:changed`) so panels can refresh theme and text live (v0.102)

---

## 6. Lifecycle and Timeouts

| Stage | Timeout | Description |
|-------|---------|-------------|
| Startup | — | **On demand**: the process starts only on the first command/panel open/event trigger |
| initialize handshake | 5s | Loading fails on timeout |
| command.invoke | 30s | Returns an error on timeout |
| chat.before_send | 300ms/plugin | Skipped for that plugin on timeout |
| Other events | 2s (async) | Fire-and-forget |
| Idle reclamation | 5 minutes | Process stops automatically after no calls; plugins with manifest `keepAlive:true` are not reclaimed |
| After crash/exit | Restart on demand | Process exit only marks it inactive; the next command/event trigger relaunches it immediately (**no exponential backoff, no automatic disabling**); disabling must be done manually or via manifest errors |
| Process tree reclamation | Job Object | Child processes are terminated together when the host exits |

---

## 7. Installation and Enabling

The Plugin Manager window has two tabs: **Plugin Market** and **Installed** (record 179).

### Method 1: Plugin Market

**Plugin Manager → Plugin Market** fetches the plugin list from market source indexes and supports search, source filtering, compatible-only filtering, details, one-click install/update, plus update checks, updates and uninstalls on the **Installed** tab.

- Default official source: `https://raw.githubusercontent.com/quanangel/NowQsVRMCompanionPlugin/main/market/index.json` (index `market/index.json`, repository archive `https://github.com/quanangel/NowQsVRMCompanionPlugin/archive/main.zip`, plugin repository [NowQsVRMCompanionPlugin](https://github.com/quanangel/NowQsVRMCompanionPlugin)).
- **Manage sources** (button at the top right of the market page): add, edit, enable/disable or delete market sources, with custom display names and one-click restore of default sources; also toggle "Check for updates when opening the market".
- Only `http`/`https` index URLs are accepted; each source is cached independently (ETag conditional requests + last successful result), falling back to cache with a notice on network failure or offline.
- When multiple sources contain the same plugin ID: the higher version wins; for equal versions the official source wins first, then the earlier source in order.
- Install/update locates a `download` zip by `sourceId + pluginId`: either a repository archive (extracting the plugin directory by `subdir`) or a single-plugin zip with `manifest.json` at the root or one directory level down; still validates manifest ID, `apiVersion`, platform gate, 32MB limit and zip-slip.
- Uninstall stops the plugin process and deletes `plugins/<id>/` program files, **keeping by default** plugin configuration (enabled state/configuration/hotkeys/toolbar settings) and `plugin-data/<id>/` user data.
- **Hot reload (v0.113.0+)**: installing, updating or uninstalling a plugin no longer requires restarting the app — only the target plugin runtime is stopped and replaced while other running plugins keep running. After an update, open plugin panels reload automatically and the plugin settings window keeps unsaved input; uninstalling closes that plugin's windows and still keeps its configuration and `plugin-data/<id>/` data. The `plugins:changed` event carries `{id, action, version}`. Since v0.113.1 the Plugin Manager scrolls only the plugin list area (tabs, search/filter/action rows and the status bar stay fixed).
- For the third-party market source index format, see [`market/index.json`](market/index.json) and [`README.md`](README.md) in this repository (`schemaVersion: 1`; entries include bilingual name/description, version, platforms, tags, command/permission summaries, `ref`, `subdir`, `download`, `changelog`, `minAppVersion`). Verify that a third-party source is trustworthy before adding it; the host still performs full validation during installation.

### Method 2: Directory Installation

Place the plugin directory under `%APPDATA%\NowQsVRMCompanion\plugins\`:

```
%APPDATA%\NowQsVRMCompanion\plugins\my.first\
├── manifest.json
└── plugin.js
```

Then click Refresh in **Plugin Manager → Installed** to discover it.

### Method 3: Zip Installation

Go to **Plugin Manager → Installed → Install zip** and choose a `.zip` file.

Requirements:
- The zip contains `manifest.json` (at the root or one directory level down)
- Automatically extracted to `plugins\<id>\` (ID read from the manifest)
- Plugins with the same name are overwritten
- Maximum size 32MB
- Zip-slip directory traversal protection

### Enable/Disable

In **Plugin Manager → Installed**, check/uncheck the plugin. Disabling immediately stops the process and unregisters the plugin's hotkeys.

The "Settings" button on the right of each plugin opens a dedicated settings window for the main UI button, hotkeys and plugin-specific configuration.

### Uninstall

Go to **Plugin Manager → Installed → Uninstall** (with confirmation); or disable the plugin and delete the `%APPDATA%\NowQsVRMCompanion\plugins\<id>\` directory directly (zip-installed plugins live there too). Uninstalling does not delete `plugin-data/<id>/` or plugin configuration.

---

## 8. Permissions and Security

| Permission | Meaning | Enforcement |
|------------|---------|-------------|
| `notify` | Proactive bubble notifications; `chat:true` also writes to chat | ✅ Host validates manifest declaration |
| `translate` | Sends text to the host translation window | ✅ Host validates manifest declaration |
| `ui.panel` | Provides a UI panel / `open` sub-page windows | ✅ Sandboxed iframe; `open` requires a declared panel |
| `network` | Makes network requests | ⚠️ Declaration + audit only (cannot be hard-enforced on a sidecar) |

> Plugin → host proactive requests currently implement only `ping`/`notify`/`open`/`translate` (see §5). The host-proxy permissions envisioned earlier (`chat.append`/`llm`/`filesystem`) are **not yet implemented**: writing to chat goes through `notify(chat:true)` or the panel bridge; plugins needing LLM/file capabilities must implement them inside the sidecar.

**Security rules**:
- stdout is **protocol-only**; logs must go to stderr (otherwise the JSON stream is corrupted)
- UI panels run in an iframe with `sandbox="allow-scripts allow-forms"`, no same-origin, and cannot access the host DOM
- The `invoke` bridge can only call commands **declared in this plugin's manifest**
- Secret configuration is stored encrypted (Windows DPAPI; Linux/macOS AES-256-GCM with a per-user `0600` key file); the frontend never touches it

---

## 9. Complete Example

### Node.js: Commands + Toolbar + Panel + Config + Events

See [`demo.echo/`](demo.echo/) in this repository (a complete example with commands + toolbar + panel + config + events) and [`plugin-template/`](plugin-template/) (minimal template). The main app does not bundle example plugins; install them from the Plugin Market, copy them into the plugin directory, or install via zip and then enable them.

Core logic:

```js
const readline = require('readline')
const rl = readline.createInterface({ input: process.stdin, terminal: false })
let config = {}

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }
function log(msg) { process.stderr.write(`[myplugin] ${msg}\n`) }

rl.on('line', (line) => {
  const msg = JSON.parse(line)

  if (msg.method === 'initialize') {
    config = msg.params.config || {}
    send({ id: msg.id, result: { ok: true } })
    return
  }

  if (msg.method === 'command.invoke') {
    const { name, args } = msg.params
    if (name === 'greet') {
      const prefix = config.greeting || 'Hello'
      send({ id: msg.id, result: { text: `${prefix}, ${args.text}!`, speak: false } })
    }
    return
  }

  if (msg.method === 'event') {
    const { name, payload } = msg.params
    if (name === 'chat.before_send') {
      // Rewrite the user message
      send({ id: msg.id, result: { text: payload.text + ' [processed]' } })
    } else {
      send({ id: msg.id, result: { ok: true } })
    }
    return
  }
})

process.on('SIGTERM', () => process.exit(0))
process.on('disconnect', () => process.exit(0))
```

### Python Example

```python
import sys, json

def send(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()

config = {}

for line in sys.stdin:
    msg = json.loads(line)
    if msg["method"] == "initialize":
        config = msg["params"].get("config", {})
        send({"id": msg["id"], "result": {"ok": True}})
    elif msg["method"] == "command.invoke":
        name = msg["params"]["name"]
        text = msg["params"]["args"]["text"]
        send({"id": msg["id"], "result": {"text": f"Python: {text}", "speak": False}})
    elif msg["method"] == "event":
        send({"id": msg["id"], "result": {"ok": True}})
```

manifest entry: `{ "command": "python", "args": ["plugin.py"] }`

---

## 10. Debugging Tips

- **View logs**: run the main app in debug mode from the main app repository (`go build -o bin\debug.exe . && bin\debug.exe`); stderr shows `[plugin] <id> started`, `[TTS]`, `[ASR]`, etc. (development logs are always English and do not follow the UI language)
- **Plugin stderr**: the host captures plugin stderr for diagnostics and includes the last 400 characters when initialization fails
- **Manually test the protocol**: `echo '{"id":1,"method":"initialize","params":{}}' | node plugin.js`
- **Command palette**: press `Ctrl+Shift+Space` and search for plugin commands
- **Chat routing**: type `/command args` to invoke directly
- **Tool calls**: enable LLM tool calls in Plugin Manager → Installed, then the model can choose plugin commands automatically (non-streaming; falls back to plain chat after a 90s timeout)

### Troubleshooting

| Symptom | Cause / Solution |
|---------|------------------|
| Plugin not listed | Wrong directory level; `manifest.json` parse failure; invalid `id` |
| Listed but cannot be enabled | `apiVersion` is not `"1"`; `entry.command` missing |
| Command conflict | Two plugins declare the same command name (the later one fails to load) |
| `/cmd` does not respond | Plugin failed to answer initialize within 5s; non-JSON output on stdout |
| Tool call error | "Enable LLM tool calls" is off; model does not support tools (times out and falls back) |
| Blank panel | HTML is not single-file or references relative resources; `ready` not sent |
| Shortcut not working | Occupied by another program; plugin disabled; re-save in the settings page to see conflict hints |

---

## Reference Files

- [`PLUGINS.md`](PLUGINS.md) — this guide (English, maintained in this repository); Simplified Chinese: [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md)
- [`README.md`](README.md) — plugin repository README (plugin list, installation, market index, UI theme/localization; Simplified Chinese: [`README.zh-CN.md`](README.zh-CN.md))
- [`plugin-template/`](plugin-template/) — template plugin (manifest + plugin.js + UI panel)
- [`demo.echo/`](demo.echo/) — complete example plugin (install and enable it; not bundled in the main app)
- [`market/index.json`](market/index.json) — official plugin market index (generated by `node scripts/build-market-index.js`)
- [NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion) — main app repository (host plugin implementation in `internal/plugin`, panel/sub-page windows in `internal/window`)
