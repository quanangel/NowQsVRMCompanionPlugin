# NowQsVRMCompanion 插件开发指南

简体中文 | [English](PLUGINS.md)

NowQsVRMCompanion 的插件系统采用**进程外 sidecar + NDJSON JSON-RPC** 架构：插件是一个独立可执行程序（Go/Rust/Node/Python 均可），通过标准输入/输出的逐行 JSON 与宿主通信。

> 本指南随插件仓库维护（记录 193 自主程序仓库迁移至此，记录 196 起提供中/英双语版本）。宿主程序位于 [NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion)，本仓库提供官方插件、`plugin-template` 脚手架与官方市场索引 `market/index.json`。

## 目录

1. [快速开始](#1-快速开始)
2. [插件目录结构](#2-插件目录结构)
3. [清单 manifest.json](#3-清单-manifestjson)
4. [扩展点](#4-扩展点)
5. [RPC 协议](#5-rpc-协议)
6. [生命周期与超时](#6-生命周期与超时)
7. [安装与启用](#7-安装与启用)
8. [权限与安全](#8-权限与安全)
9. [完整示例](#9-完整示例)
10. [调试技巧](#10-调试技巧)

---

## 1. 快速开始

创建目录 `%APPDATA%\NowQsVRMCompanion\plugins\my.first\`，放入两个文件：

**manifest.json**
```json
{
  "schemaVersion": 1,
  "id": "my.first",
  "name": "我的第一个插件",
  "version": "1.0.0",
  "apiVersion": "1",
  "description": "回显输入",
  "entry": { "command": "node", "args": ["plugin.js"] },
  "contributes": {
    "commands": [
      { "name": "hello", "usage": "/hello 名字", "description": "打招呼" }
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
    send({ id: msg.id, result: { text: `你好，${text || '世界'}！`, speak: false } })
  }
})
```

打开应用 → 插件管理 → 已安装 → 刷新，即可看到「我的第一个插件」。在对话中输入 `/hello 小伴` 或按 `Ctrl+Shift+Space` 搜索「hello」执行。

> 名称/描述等文案字段支持中/英双语对象（兼容上面的纯字符串写法），见 §3「双语文案」；完整脚手架见本仓库的 [`plugin-template/`](plugin-template/)。

---

## 2. 插件目录结构

```
%APPDATA%\NowQsVRMCompanion\plugins\<id>\
├── manifest.json          # 必需
├── plugin.js              # entry.command 指向的主程序
└── ui\                    # 可选：UI 面板页面（单文件 HTML）
    └── index.html
```

- `<id>` 必须与 manifest 的 `id` 一致，仅允许 `[A-Za-z0-9._-]`
- `entry.command` 可以是任意可执行文件路径（相对插件目录）或系统命令（如 `node`/`python`）
- `entry.args` 是传给命令的参数
- **运行时须已安装且在 PATH 中**：示例插件均为 Node.js sidecar（`entry.command=node`），未装 Node.js 时调用会报「找不到命令 node…」并附安装指引（Ubuntu/Debian：`sudo apt install nodejs`；deb 包已 recommends nodejs，apt 默认随装）。示例插件位于本仓库，主程序不再内置或自动播种，需通过插件市场、手动复制到插件目录或 zip 安装后启用
- **跨平台路径**：Linux 下插件目录为 `~/.config/NowQsVRMCompanion/plugins/`；macOS 下为 `~/Library/Application Support/NowQsVRMCompanion/plugins/`（下文 `%APPDATA%\NowQsVRMCompanion\` 路径同理）

### 宿主实现（贡献者）

宿主侧插件实现位于主程序仓库 [NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion) 的 `internal/plugin`（清单解析、发现、生命周期、NDJSON RPC、zip 安装）；插件面板/子页面窗口在 `internal/window`，插件全局快捷键在 `internal/shortcut`（目标由 `main.go` 注入），LLM 工具桥在 `internal/agent`。`main.go` 仅做装配，`embeds.go` 集中 go:embed 并注入各域包。

---

## 3. 清单 manifest.json

| 字段 | 类型 | 必需 | 说明 |
|------|------|------|------|
| `schemaVersion` | int | 是 | 固定 `1` |
| `id` | string | 是 | 全局唯一，`[A-Za-z0-9._-]`，建议反向域名如 `com.example.weather` |
| `name` | string 或双语 | 是 | 显示名（双语见下） |
| `version` | string | 是 | 语义版本 |
| `apiVersion` | string | 是 | 固定 `"1"`（不匹配则拒绝加载） |
| `description` | string 或双语 | 否 | 描述 |
| `author` | string | 否 | 作者 |
| `entry.command` | string | 是 | 可执行文件（相对插件目录或系统 PATH） |
| `entry.args` | string[] | 否 | 命令参数 |
| `permissions` | string[] | 否 | 声明权限（见 §8） |
| `contributes.commands` | array | 否 | 命令声明 |
| `contributes.events` | string[] | 否 | 订阅的事件名 |
| `contributes.ui.toolbar` | array | 否 | 工具栏按钮 |
| `contributes.ui.panel` | object | 否 | UI 面板 |
| `config` | object | 否 | 配置项 schema |
| `keepAlive` | bool | 否 | 常驻进程：空闲不被回收（见 §6），默认 `false` |
| `platforms` | string[] | 否 | 支持的操作系统（`windows`/`linux`/`darwin`），缺省=全平台（见下） |

### 双语文案（v0.104）

清单中所有**用户可见文案字段**支持双语：写纯字符串（语言中立，zh/en 下同样显示，兼容旧清单），或写 `{"zh":"…","en":"…"}` 对象按界面语言解析：

```json
"name": { "zh": "天气助手", "en": "Weather Helper" },
"description": { "zh": "查询天气", "en": "Query the weather" }
```

- **支持字段**：`name`、`description`、`contributes.commands[].usage/description`、`contributes.shortcuts[].name`、`contributes.ui.toolbar[].label/title`、`contributes.ui.panel.title`、`config.*.label/description`
- **回退规则**：缺 `en` 回退 `zh`，缺 `zh` 回退 `en`；纯字符串两种语言下原样显示
- **活刷新**：语言切换时宿主重解析全部清单文案并发 `plugins:changed`——插件列表/插件设置窗/命令面板/工具栏按钮/面板窗口标题即时跟随，无需重启插件
- **仍为数据不译**：`id`/`version`/命令 `name`/快捷键 `id`/加速键/配置 `default` 与 `options` 值/`entry` 路径；插件 UI 内的用户内容同样不译
- 命令 `description` 同时作为 **LLM 工具描述**——英文界面下模型看到英文描述
- 完整示例见本仓库 `plugin-template` 与各官方插件的 manifest（`demo.echo`、`nowqs.notes`、`nowqs.todos`、`nowqs.reminders`、`nowqs.screen`）

### 平台声明（v0.107）

宿主支持 Windows / Linux / macOS。插件若依赖特定平台能力（如 Windows 的 csc/WinForms/gdigrab/WASAPI），用 `platforms` 声明：

```json
"platforms": ["windows"]
```

- 取值 `windows` / `linux` / `darwin`（匹配 `runtime.GOOS`，忽略大小写）；**缺省=全平台**
- 不匹配当前系统时：插件在管理窗可见但标记「此插件仅支持 …」，**不启动进程**，命令/工具栏/快捷键/事件钩子/LLM 工具全部不生效
- 插件仓库中的 `nowqs.screen`（截屏/录屏/离线 OCR）与 `nowqs.videofactory`（批量视频转换/压缩；FFmpeg 引擎按平台自动探测/下载校验，Linux 上面板最小化按钮需要 `xdotool` 或 `wmctrl`）声明 `["windows","linux","darwin"]`（Windows 全功能；Linux 记录 127 起截屏核心链、139 标注编辑器、144 录屏；macOS 记录 218 起截屏核心链，录屏/摄像头/滚动截屏待移植，见下）；`nowqs.audiostation`、`nowqs.newsnow`、`nowqs.notes`、`nowqs.todos`、`nowqs.reminders` 与 `demo.echo` 为纯 Node 实现，全平台可用
- 跨平台插件注意宿主能力差异：Linux 系统语音需 `espeak-ng`、剪贴板需 `wl-clipboard`/`xclip`/`xsel`；macOS 用系统 `say`/`pbpaste`；本地语音识别（SAPI）仅 Windows，其余平台走云端 Whisper；视线跟随/空闲打盹在非 Windows 降级关闭

### nowqs.screen 的 Linux / macOS 边界（v0.109，插件 1.24.1）

Linux 已移植截屏、标注、OCR、翻译与录屏核心链；macOS 已移植截屏核心链（截屏、标注、贴图、OCR、翻译、以图搜图）。Windows 专属能力（摄像头/虚拟背景、光标高亮/击键浮显覆盖层、滚动截屏等）仍在移植中：

- **捕获后端（三级梯）**：**Wayland GNOME** 首选 `xdg-desktop-portal` Screenshot（合成器授权，无需额外权限；旧 `org.gnome.Shell.Screenshot` 在 GNOME 50 被拒后回退），**wlroots** 兜底 `grim`；**X11** 用 `ffmpeg x11grab` 单帧抓屏（需 `ffmpeg` 在 PATH），显示器/光标定位经 `xrandr`/`xdotool`。选区覆盖层＝宿主全屏无标题栏子页（`open` 传 `fullscreen:true, chrome:false`），先抓冻结帧再开页（避免把覆盖层自身拍进去），拖拽选区→页内裁剪→回传 base64 落盘登记
- **标注编辑器**（记录 139 起对齐 Windows）：9 工具（移动/矩形/椭圆/箭头/画笔/文字/马赛克/取色器/模糊）、8 色×3 线宽、圆角/羽化、撤销、F2 四则运算精调、放大镜取色/坐标、文字输入；图标用内联 SVG 避免字体缺字形
- **OCR/剪贴板/另存/打开**：OCR＝`tesseract`（`sudo apt install tesseract-ocr tesseract-ocr-chi-sim`，自动选 `chi_sim+eng`）；剪贴板＝`xclip`(X11)/`wl-copy`(Wayland)；另存＝`zenity` 对话框，缺省自动存 `~/Pictures`；打开＝`xdg-open`（播放等外部打开会主动发现 XAUTHORITY，兼容 VLC/XWayland）
- **录屏**（记录 144/146/147）：Wayland GNOME Screencast（`org.gnome.Shell.Screencast`，默认 h264/mp4）/ X11 `x11grab` 画面 + `pulse` 系统/麦克风音频（`default.monitor`/`default`，无 pulse 时降级仅画面）；web 录屏工具栏支持声音来源、区域/全屏选项、倒计时 3 秒自隐（开录延时由 sidecar 持有，避免关窗取消定时器）、停止与计时；播放/打开走 `openUrl` 主动发现 `XAUTHORITY`
- **macOS（记录 218，需宿主 v0.109.0+ / `minAppVersion` 0.109.0）**：抓屏走系统 `/usr/sbin/screencapture -x -t png -R x,y,w,h`，坐标由 JXA 查询 `NSScreen.screens` / `NSEvent.mouseLocation` 得到逻辑点（主屏左上角原点、Y 向下）；按 PNG IHDR 物理像素计算 Retina `scale`（Retina 为 2×）；选区覆盖层复用宿主全屏无标题栏子页，宿主新增 `internal/window/pluginfull_darwin.go` 在主线程经 NSScreen/NSEvent 落位到光标所在显示器；标注编辑器对齐 Windows；剪贴板=`osascript` PNG（`«class PNGf»`）/ `pbcopy`；离线识字=系统 Vision（`VNRecognizeTextRequest`，`zh-Hans`+`zh-Hant`+`en-US`，无第三方依赖）；屏幕翻译=OCR 后走宿主 translate；以图搜图兜底剪贴板+浏览器；另存=`osascript choose file name`；打开/定位=`open` / `open -R`。首次截屏需授权**屏幕录制**（系统设置 → 隐私与安全性 → 屏幕录制 → 勾选 NowQsVRMCompanion → 重启应用）；面板经 JXA 绑定 `CGPreflightScreenCaptureAccess` 预检授权（`screen_board.screenPerm`，结果缓存 5s），未授权或探测失败时显示授权提示与「打开系统设置」按钮，已授权时自动隐藏提示与按钮（`screen_open_perms` 仅打开设置面板，不修改系统设置）
- **仍待移植**：摄像头/虚拟背景、光标高亮/击键浮显覆盖层、滚动截屏（以及依赖鼠标轨迹的编辑器自动缩放等 Windows 专属能力）——面板在 Linux 自动隐藏对应入口，命令调用返回明确的「待移植」提示；**macOS** 的录屏（屏幕/摄像头）、滚动截屏与光标/击键提示覆盖层也暂未移植——面板隐藏对应入口，命令调用返回明确提示
- 依赖工具缺失时返回可读错误（提示安装命令），不静默失败；Wayland 合成器禁止客户端定位窗口，全屏子页退化为合成器全屏；macOS 截屏失败会给出屏幕录制授权路径，面板可打开系统设置；已授权时自动隐藏授权提示与按钮

### 命令声明

```json
{ "name": "weather", "usage": { "zh": "/weather 城市", "en": "/weather city" }, "description": { "zh": "查询天气", "en": "Query the weather" } }
```

- `name`：全局唯一（不同插件不能有同名命令）
- `usage`：显示在命令面板和帮助中；纯语法（无中文）可写纯字符串
- `description`：简短说明；`usage`/`description` 均支持双语（见上）
- `hidden`（bool，v0.107）：`true` 时命令**不进命令面板、不作 LLM 工具**，仅供插件 UI 桥 `invoke` 调用（内部协议命令，如 `nowqs.screen` 的 Linux/macOS 选区页协议 `screen_select_frame/done/cancel` 与 `screen_open_perms`）。桥 `invoke` 的 allowlist 仍按 manifest 声明校验，故 hidden 命令须在清单中声明才能被页面调用

### 工具栏按钮

```json
{ "label": { "zh": "天", "en": "Wx" }, "title": { "zh": "天气助手", "en": "Weather Helper" }, "command": "weather" }
```

- 一个插件在主界面**最多显示 1 个按钮**，取 `toolbar` 数组的**第一条**声明；其余声明仅用于文档/未来扩展
- `label`/`title` 支持双语；`label` 建议短词（按钮位窄）
- `panel: true`：点击打开 UI 面板而非执行命令
- **默认不显示**在主界面按钮组；用户在「插件管理 → 已安装 → 设置」中逐个开启
- 每个插件还可绑定一个专属全局快捷键，触发与主界面按钮相同的默认动作

### UI 面板

```json
"panel": { "title": { "zh": "天气面板", "en": "Weather Panel" }, "entry": "ui/index.html", "width": 420, "height": 480 }
```

- `entry`：相对于插件目录的 HTML 文件路径
- `title` 支持双语，语言切换时面板窗口标题活刷新；插件 UI 经桥 `title` 消息自设的标题（如子页面）由插件在语言切换时自行重发
- 面板以**沙箱 iframe**（`sandbox="allow-scripts allow-forms"`）承载，通过 `postMessage` 桥与宿主通信
- **单文件 HTML**：暂不支持相对资源引用（CSS/JS 需内联或用 data URL）
- **主题与多语言适配**：面板应监听 `init`（带 `theme`/`language`）以及 `theme`/`language` 消息并活刷新；浅色主题背景保持透明（透出宿主玻璃底），深色用 `body[data-theme="dark"]` 覆写为 `#0e111a`；切语言后除静态文案外，已渲染的动态内容也应按当前语言重渲染。参考范式见本仓库 [`plugin-template/ui/index.html`](plugin-template/ui/index.html)（含 focus/disabled/滚动条/浅深主题样式）

### 配置项

```json
"config": {
  "apiKey": { "type": "string", "label": "API Key", "secret": true },
  "city": { "type": "string", "label": { "zh": "默认城市", "en": "Default city" }, "default": "北京" },
  "unit": { "type": "select", "label": { "zh": "温度单位", "en": "Temperature unit" }, "options": ["摄氏", "华氏"] },
  "autoSpeak": { "type": "bool", "label": { "zh": "自动朗读", "en": "Auto speak" } }
}
```

- `secret: true` 的字段加密存储（Windows DPAPI；Linux/macOS 用 AES-256-GCM + 每用户 `0600` 密钥文件），设置页显示为密码框
- `label`/`description` 支持双语；`default`/`options` 是**配置值（数据）不译**
- 配置值在 `initialize` 时通过 `params.config` 下发（secret 已解密为明文）
- 保存配置后插件进程会重启以应用新值

---

## 4. 扩展点

| 扩展点 | 优先级 | 触发方式 |
|--------|--------|----------|
| 命令（`/xxx`） | ✅ 已实现 | 对话输入 `/命令 参数` 或命令面板搜索执行 |
| 工具栏按钮 | ✅ 已实现 | 默认隐藏；每个插件最多 1 个，用户在插件设置中开启 |
| 专属快捷键 | ✅ 已实现 | 插件设置中绑定默认动作全局快捷键；manifest 可声明多动作快捷键（见下） |
| UI 面板 | ✅ 已实现 | 工具栏 `panel:true` 按钮、命令面板「打开面板」或插件设置窗口 |
| 事件钩子 | ✅ 已实现 | 见下表 |
| LLM 工具调用 | ✅ 已实现 | 插件管理 → 已安装 → 启用后，模型可自动调用插件命令 |

### 插件按钮与快捷键

- 工具栏按钮由 manifest 的 `contributes.ui.toolbar` 声明，但**不会自动出现**在主界面
- 插件管理 → 已安装 → 每个插件卡片右侧有「设置」按钮，打开该插件**独立的设置窗口**
- 在插件设置窗口中：
  - **在主界面按钮组显示**：仅对声明了工具栏按钮的插件可用
  - **快捷键**：例如 `Ctrl+Alt+1`，留空表示不绑定；被占用时会提示
  - 插件自身配置项（如 API Key）也在此编辑
- **一个插件最多显示 1 个按钮**，动作取 `toolbar` 数组第一条：`panel:true` 打开面板，否则执行其命令；没有工具栏声明时退化为面板或首个命令
- 快捷键与主界面按钮执行同一默认动作；修改后立即生效，插件禁用时快捷键自动注销

### 动作快捷键（多动作）

manifest 可用 `contributes.shortcuts` 声明多个动作，各自独立绑定全局快捷键：

```json
"shortcuts": [
  { "id": "region", "name": { "zh": "区域截屏", "en": "Region capture" }, "command": "screen_capture", "args": "{\"mode\":\"region\"}", "default": "Ctrl+Alt+A" },
  { "id": "panel", "name": { "zh": "插件面板", "en": "Plugin panel" }, "panel": true, "default": "Ctrl+Alt+O" },
  { "id": "record", "name": { "zh": "录屏开关", "en": "Toggle recording" }, "command": "screen_record_toggle", "default": "Ctrl+Alt+R" }
]
```

- 字段：`id`/`name` 必填（id 插件内唯一，`name` 支持双语）；`command` 执行已声明命令（`args` 为 JSON 字符串，作为 `text` 传入）；`panel: true` 改为**开关面板**（再按隐藏），须已声明 `ui.panel`；`default` 为默认加速键
- 插件设置窗「动作快捷键」区逐行编辑：键存在=用户覆盖（**留空=解绑**），不存在=沿用 manifest `default`；保存一次提交、立即重注册，占用冲突逐行提示
- 注册键 `plugin:id[:action]`，与默认动作快捷键共用冲突检测；插件禁用/卸载时全部注销
- 面板等窗口操作在主线程同步执行（Wails 建窗不可在后台 goroutine），命令 RPC 异步不阻塞
- 截屏插件内置三动作：区域截屏 `Ctrl+Alt+A`、插件面板 `Ctrl+Alt+O`、录屏开关 `Ctrl+Alt+R`（进行中=停止保存，否则按偏好声音来源全屏开始）

### 事件列表

| 事件名 | 触发时机 | 可否改写 | 超时 |
|--------|----------|----------|------|
| `app.startup` | 宿主启动后（仅订阅了此事件的插件会被拉起） | 否 | 2s（异步） |
| `chat.before_send` | 用户发送消息前 | **是**（返回 `{"text":"改写后"}`） | 300ms/插件 |
| `chat.reply` | 回复生成完成后 | 否（仅通知） | 2s（异步） |
| `ui.language-changed` | 界面语言切换后（v0.102） | 否（仅通知） | 2s（异步） |

- `ui.language-changed` 为**广播**：向所有运行中插件发送（不受 `contributes.events` 订阅限制），payload `{"language":"zh"|"en"}`；插件可忽略，keepAlive 插件据此活刷新自身文案

### LLM 工具调用

在 插件管理 → 已安装 中开启「启用 LLM 工具调用」后，所有启用插件的命令会暴露给模型：

- 工具参数 schema 固定为 `{"text": string}`
- 流程：模型发起一次工具请求 → 宿主执行插件命令 → 结果回填 → 模型生成最终回答（**非流式**）
- 任一步超过 90s 会自动回退为普通流式对话，并提示用户
- 命令多、模型小的情况下建议只保留必要插件，减少工具选择负担

### 多语言（中/英，v0.100–v0.104）

宿主界面为中/英双语（设置→通用切换，默认跟随系统）。插件侧约定：

- **清单文案双语（v0.104）**：`name`/`description`/命令 `usage`/`description`/快捷键名/工具栏 `label`/`title`/面板标题/配置 `label`/`description` 支持 `{"zh":…,"en":…}` 对象（兼容纯字符串），宿主按界面语言解析并**活刷新**（见 §3「双语文案」）
- **initialize 下发 `params.language`**（`zh`/`en`）：插件启动时据此选择自身文案词典
- **`ui.language-changed` 事件**：语言切换时广播给所有运行中插件（payload `{"language":…}`），无需订阅即可收到；keepAlive 插件据此活刷新
- **面板桥**：`init` 消息带 `theme`/`language` 字段；语言/主题变化时宿主另发 `{"vrc":true,"type":"language","language":…}` / `{"vrc":true,"type":"theme","theme":…}`（见 §5）；插件 UI 应监听这些消息并活刷新（静态文案 + 动态输出；浅色透明底、深色 `body[data-theme="dark"]`）
- **插件运行时文案自维护**：命令回复/气泡/UI 动态内容由插件自维护 zh/en 词典并按 `language` 切换（范式：`let LANG='zh'; const m=(zh,en)=>…`，见本仓库 `plugin-template`）；用户内容（便签正文等）为数据不译
- 宿主侧错误/气泡/托盘/窗口标题已双语（共享 `i18n` 包），插件无需处理

---

## 5. RPC 协议

通信使用**逐行 JSON**（NDJSON）：每条消息是一行 JSON 对象，以 `\n` 结尾。

### 宿主 → 插件

**initialize（握手）**
```json
{"id":1,"method":"initialize","params":{"apiVersion":"1","pluginId":"my.first","permissions":[],"dir":"C:\\...\\plugins\\my.first","config":{"city":"北京"},"language":"zh"}}
```

- `permissions` 仅回显清单声明（清单未声明时为空数组，如快速开始示例）。真正的权限只有 `notify` / `translate` / `ui.panel` / `network`（见 §8）；旧示例中出现过的 `chat.append` 从未实现为宿主权限（截至 v0.113 仍未实现），声明后没有任何效果——写入对话请用面板桥 `chat.append`（见下）或 `notify` 的 `chat:true`。
- `language`：宿主当前生效界面语言（`zh`/`en`，v0.102 起下发），插件据此选择自身文案词典；语言切换时另经 `ui.language-changed` 事件与面板桥 `language` 消息活刷新（见 §4「多语言」）

**command.invoke（执行命令）**
```json
{"id":2,"method":"command.invoke","params":{"name":"weather","args":{"text":"上海","raw":"上海"}}}
```

**event（事件通知）**
```json
{"id":3,"method":"event","params":{"name":"chat.reply","payload":{"text":"你好","provider":"ollama","kind":"local"}}}
```

### 插件 → 宿主

**响应**（必须带与请求相同的 `id`）
```json
{"id":2,"result":{"text":"上海 26℃","speak":false}}
```

**错误**
```json
{"id":2,"error":"城市不存在"}
```

**主动请求**（带 `method`、`id` 自增；宿主回包 `{id,result/error}` 可按 `id` 关联——`nowqs.screen` 的 `hostCall` 即据此取 `open` 落位矩形；无需回包时可 fire-and-forget）
```json
{"id":10,"method":"notify","params":{"text":"提醒内容","speak":false,"chat":true}}
{"id":11,"method":"ping","params":{}}
{"id":12,"method":"open","params":{"page":"pin","kind":"shot","id":"s1","title":"贴图 · s1","width":500,"height":400}}
{"id":13,"method":"translate","params":{"text":"要翻译的文本"}}
{"id":14,"method":"open","params":{"page":"select","kind":"cap","id":"p1","chrome":false,"fullscreen":true}}
```

- `notify`：需 manifest `permissions` 声明 `notify`；`chat:false` 时仅气泡不进对话
- `open`：主动打开**本插件**的子页面窗口（与面板桥 `open` 同协议，同键复用）；需 manifest 声明 `ui.panel`；用于截屏完成后自动贴图等场景
  - `chrome`（bool，v0.107，缺省 `true`）：`false` 隐藏子页标题栏/拖角，iframe 铺满全窗（选区覆盖层等整窗 UI）
  - `fullscreen`（bool，v0.107，缺省 `false`）：`true` 铺满**光标所在显示器**（宿主按平台查询落位：Windows `MonitorFromPoint`、Linux GDK/X11、macOS `NSScreen`/`NSEvent`（逻辑点、主屏左上角原点）；Wayland 无法客户端定位时退合成器全屏），跳过常规尺寸夹取
  - 响应 `result` 回传落位矩形 `{ok:true,x,y,w,h}`（逻辑像素；非 fullscreen 时 `w/h=0`），供插件做屏幕坐标换算
- `translate`：需 manifest `permissions` 声明 `translate`；打开宿主翻译窗口并送入文本（与剪贴板翻译/命令面板同链路，走 LLM 双通道、遵循「仅本地」隐私锁）；用于屏幕翻译等场景
- 单行 JSON 上限 **16MB**（v0.72 起，原 1MB；供整屏图片 base64 回传）

### command.invoke 返回格式

```json
{ "text": "回复文本", "speak": true }
```

- `text`：将显示在对话气泡和聊天窗口
- `speak: true`：触发 TTS 朗读

### chat.before_send 返回格式

```json
{ "text": "改写后的消息" }
```

### UI 面板 postMessage 桥

面板 HTML（沙箱 iframe）通过 `parent.postMessage` 与宿主通信：

**插件 → 宿主**
```js
parent.postMessage({ vrc: true, type: 'ready' }, '*') // 通知就绪
parent.postMessage({ vrc: true, type: 'invoke', id: 1, name: 'weather', args: '上海' }, '*')
parent.postMessage({ vrc: true, type: 'chat.append', text: '写入对话的消息' }, '*') // 面板桥，v0.113 可用
parent.postMessage({ vrc: true, type: 'toast', text: '提示文字' }, '*')
parent.postMessage({ vrc: true, type: 'close' }, '*')
parent.postMessage({ vrc: true, type: 'drag' }, '*') // 开始原生窗口拖动（Linux/macOS；Windows 忽略；宿主 v0.112.0+）
parent.postMessage({ vrc: true, type: 'help', visible: true, on: false }, '*') // 标题栏「?」说明按钮（宿主 v0.93+）
```

`ready` 会触发宿主回送一次 `init`；`invoke` 只能调用本插件 manifest 已声明的命令。`chat.append` 把文本追加到对话窗口，且仅是面板桥消息（v0.113 可用；宿主转发 `chat:append` / `ui:chat-reply`），与同名的未实现清单权限无关。`drag` 供无标题栏子页（`chrome:false`）在 Linux GTK（`gtk_window_begin_move_drag`）与 macOS（`performWindowDragWithEvent`）上调用 Wails runtime 的 `wails:drag` 移动窗口；须在 `pointerdown` 中同步发送，确保宿主仍持有原生按下事件。Windows 下宿主忽略该消息，无边框插件继续使用各自的 Win32 拖动辅助进程。`help` 声明标题栏「?」说明按钮：`visible:false` 隐藏按钮，`on` 设置按下状态；点击按钮时宿主向面板回发 `help-toggle`（宿主 → 插件），插件据此切换自己的说明浮层。

**宿主 → 插件**
```json
{ "vrc": true, "type": "init", "pluginId": "my.first", "page": "", "kind": "", "id": "", "theme": "light", "language": "zh" }
{ "vrc": true, "type": "theme", "theme": "dark" }
{ "vrc": true, "type": "language", "language": "en" }
{ "vrc": true, "type": "help-toggle" }
{ "vrc": true, "type": "result", "id": 1, "text": "上海 26℃" }
{ "vrc": true, "type": "result", "id": 1, "error": "城市不存在" }
```

- `init` 在 iframe load 与收到 `ready` 时各回送一次；`page`/`kind`/`id` 仅子页面窗口非空
- `theme`/`language` 在设置变化（`config:changed`）时重发，供面板活刷新主题与文案（v0.102）

---

## 6. 生命周期与超时

| 阶段 | 超时 | 说明 |
|------|------|------|
| 启动 | — | **按需**：首次执行命令/打开面板/触发事件时才启动进程 |
| initialize 握手 | 5s | 超时则加载失败 |
| command.invoke | 30s | 超时返回错误 |
| chat.before_send | 300ms/插件 | 超时跳过该插件 |
| 其他事件 | 2s（异步） | fire-and-forget |
| 空闲回收 | 5 分钟 | 无调用后自动停止进程；manifest `keepAlive:true` 的插件不回收 |
| 崩溃/退出后 | 按需重启 | 进程退出仅标记失活，下次命令/事件触发时立即重新拉起（**无指数退避、不自动禁用**）；禁用须手动操作或清单错误 |
| 进程树回收 | Job Object | 宿主退出时连同子进程一起结束 |

---

## 7. 安装与启用

插件管理窗口包含 **插件市场** 与 **已安装** 两个页签（记录 179）。

### 方式一：插件市场

**插件管理 → 插件市场** 会从市场源索引拉取插件列表，支持搜索、来源筛选、仅显示兼容插件、查看详情、一键安装/更新，并在「已安装」页提供检查更新、更新与卸载。

- 默认官方源：`https://raw.githubusercontent.com/quanangel/NowQsVRMCompanionPlugin/main/market/index.json`（索引 `market/index.json`，仓库归档 `https://github.com/quanangel/NowQsVRMCompanionPlugin/archive/main.zip`，插件仓库 [NowQsVRMCompanionPlugin](https://github.com/quanangel/NowQsVRMCompanionPlugin)）。
- **市场源管理**（市场页右上按钮）：可新增、编辑、启用/停用或删除市场源，支持自定义显示名称，并可一键恢复默认源；同时可开启「打开市场时自动检查更新」。
- 仅接受 `http`/`https` 索引 URL；每个源独立缓存（ETag 条件请求 + 上次成功结果），网络失败或离线时回退缓存并提示。
- 多源出现同一插件 ID 时：版本号高者优先；版本相同官方源优先，其次按来源顺序靠前优先。
- 安装/更新按 `sourceId + pluginId` 定位 `download` zip：支持仓库归档（按 `subdir` 抽取插件目录）或根目录/单层子目录含 `manifest.json` 的单插件 zip；仍校验清单 ID、`apiVersion`、平台门禁、32MB 上限与 zip-slip。
- 卸载会停止插件进程并删除 `plugins/<id>/` 程序文件，**默认保留**插件配置（启用状态/配置项/快捷键/工具栏设置）与 `plugin-data/<id>/` 用户数据。
- **免重启热更新（v0.113.0+）**：安装、更新或卸载插件无需重启应用——仅停止并替换目标插件的运行时，其他运行中的插件继续运行。更新后已打开的面板自动重载，插件设置窗保留未保存的输入；卸载会关闭该插件的窗口，仍保留其配置与 `plugin-data/<id>/` 数据。`plugins:changed` 事件载荷为 `{id, action, version}`。v0.113.1 起插件管理窗口仅插件列表区域内部滚动（标签页、搜索/筛选/操作行与状态栏保持固定）。
- 第三方市场源索引格式见本仓库的 [`market/index.json`](market/index.json) 与 [`README.zh-CN.md`](README.zh-CN.md)（`schemaVersion: 1`，条目包含双语名称/描述、版本、平台、标签、命令/权限摘要、`ref`、`subdir`、`download`、`changelog`、`minAppVersion`）。添加第三方源前请确认其可信，安装时宿主仍会做完整校验。

### 方式二：目录安装

把插件目录放入 `%APPDATA%\NowQsVRMCompanion\plugins\`：

```
%APPDATA%\NowQsVRMCompanion\plugins\my.first\
├── manifest.json
└── plugin.js
```

插件管理 → 已安装 → **刷新** 即可发现。

### 方式三：zip 安装

插件管理 → 已安装 → **安装 zip**，选择 `.zip` 文件。

要求：
- zip 内含 `manifest.json`（在根目录或单层子目录下）
- 自动解压到 `plugins\<id>\`（从 manifest 读取 id）
- 同名插件会被覆盖
- 大小上限 32MB
- 防 zip-slip 目录穿越

### 启用/禁用

插件管理 → 已安装 勾选/取消勾选。禁用时立即停止进程，并注销该插件的快捷键。

每个插件右侧的「设置」按钮会打开独立设置窗口，可配置主界面按钮、快捷键和插件自身配置项。

### 卸载

插件管理 → 已安装 → **卸载**（二次确认）；或取消启用后直接删除 `%APPDATA%\NowQsVRMCompanion\plugins\<id>\` 目录（zip 安装的插件同样位于此目录）。卸载不会删除 `plugin-data/<id>/` 与插件配置。

---

## 8. 权限与安全

| 权限 | 含义 | 强制性 |
|------|------|--------|
| `notify` | 主动气泡通知；`chat:true` 时写入对话 | ✅ 宿主校验 manifest 声明 |
| `translate` | 把文本送入宿主翻译窗口 | ✅ 宿主校验 manifest 声明 |
| `ui.panel` | 提供 UI 面板 / `open` 子页窗口 | ✅ 沙箱 iframe；`open` 须已声明面板 |
| `network` | 发起网络请求 | ⚠️ 仅声明+审计（sidecar 无法硬限制） |

> 插件→宿主的主动请求当前仅实现 `ping`/`notify`/`open`/`translate`（见 §5）。早期设想的 `chat.append`/`llm`/`filesystem` 宿主代理权限**尚未实现**：写入对话经 `notify(chat:true)` 或面板桥完成；插件如需 LLM/文件能力须自行在 sidecar 内实现。

**安全规则**：
- stdout **仅用于协议**；日志必须走 stderr（否则会破坏 JSON 流）
- UI 面板在 `sandbox="allow-scripts allow-forms"` 的 iframe 中运行，无 same-origin，无法访问宿主 DOM
- `invoke` 桥只能调用**本插件 manifest 声明过的命令**
- secret 配置加密落盘（Windows DPAPI；Linux/macOS AES-256-GCM 每用户 `0600` 密钥文件），前端零接触

---

## 9. 完整示例

### Node.js：带命令 + 工具栏 + 面板 + 配置 + 事件

参见本仓库的 [`demo.echo/`](demo.echo/)（命令 + 工具栏 + 面板 + 配置 + 事件的完整示例）与 [`plugin-template/`](plugin-template/)（最小模板）。主程序不内置示例插件，可通过插件市场一键安装、手动复制到插件目录或 zip 安装后启用。

核心逻辑：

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
      const prefix = config.greeting || '你好'
      send({ id: msg.id, result: { text: `${prefix}，${args.text}！`, speak: false } })
    }
    return
  }

  if (msg.method === 'event') {
    const { name, payload } = msg.params
    if (name === 'chat.before_send') {
      // 改写用户消息
      send({ id: msg.id, result: { text: payload.text + ' [已处理]' } })
    } else {
      send({ id: msg.id, result: { ok: true } })
    }
    return
  }
})

process.on('SIGTERM', () => process.exit(0))
process.on('disconnect', () => process.exit(0))
```

### Python 示例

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

manifest entry：`{ "command": "python", "args": ["plugin.py"] }`

---

## 10. 调试技巧

- **查看日志**：在主程序仓库以 debug 模式运行（`go build -o bin\debug.exe . && bin\debug.exe`），stderr 会显示 `[plugin] <id> started`、`[TTS]`、`[ASR]` 等（开发日志统一英文，不随界面语言）
- **插件 stderr**：宿主会捕获插件的 stderr（用于错误诊断），在初始化失败时会附带最后 400 字符
- **手动测试协议**：`echo '{"id":1,"method":"initialize","params":{}}' | node plugin.js`
- **命令面板**：`Ctrl+Shift+Space` 搜索插件命令
- **对话路由**：输入 `/命令名 参数` 直接调用
- **工具调用**：插件管理 → 已安装 → 启用 LLM 工具调用后，模型可自动选择调用插件命令（非流式，90s 超时自动回退普通对话）

### 常见问题

| 现象 | 原因 / 解决 |
|------|-------------|
| 插件列表不显示 | 目录层级不对；`manifest.json` 解析失败；`id` 非法 |
| 显示但无法启用 | `apiVersion` 不是 `"1"`；`entry.command` 缺失 |
| 命令冲突 | 两个插件声明了同名命令（后加载的失败） |
| `/cmd` 无响应 | 插件未在 5s 内回应 initialize；stdout 混入非 JSON |
| 工具调用报错 | 未开启「LLM 工具调用」；模型不支持 tools（超时会回退） |
| 面板空白 | HTML 非单文件或引用了相对资源；未发送 `ready` |
| 快捷键无效 | 被其他程序占用；插件已禁用；在设置页重新保存查看冲突提示 |

---

## 参考文件

- [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md) — 本指南（简体中文，维护于本仓库）；英文版 [`PLUGINS.md`](PLUGINS.md)
- [`README.zh-CN.md`](README.zh-CN.md) — 插件仓库中文说明（含插件列表、安装、市场索引、UI 主题与多语言规范）；英文版 [`README.md`](README.md)
- [`plugin-template/`](plugin-template/) — 模板插件（manifest + plugin.js + UI 面板）
- [`demo.echo/`](demo.echo/) — 完整示例插件（需安装后启用，主程序不内置）
- [`market/index.json`](market/index.json) — 官方插件市场索引（由 `node scripts/build-market-index.js` 生成）
- [NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion) — 主程序仓库（宿主插件实现位于 `internal/plugin`、面板/子页面窗口位于 `internal/window`）