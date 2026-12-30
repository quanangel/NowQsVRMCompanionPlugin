# NowQsVRMCompanionPlugin

简体中文 | [English](README.md)

[NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion) 的官方示例与配套插件仓库。

> 从 v0.107 起，插件源码独立于主程序仓库维护；主程序首次运行不再自动播种示例插件，需按下方说明手动安装。插件开发指南提供简体中文 [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md) 与英文 [`PLUGINS.md`](PLUGINS.md) 两个版本，随本仓库维护。

## 插件列表

| 目录 | 插件 ID | 版本 | 平台 | 说明 |
|------|---------|------|------|------|
| [`nowqs.screen`](nowqs.screen/) | `nowqs.screen` | 1.24.1 | Windows / Linux / macOS | 截屏（确认后自动复制到剪贴板）、贴图、离线 OCR、屏幕翻译、录屏 + 编辑器（Linux 已移植核心链路；macOS 已移植截屏/标注/贴图/OCR/翻译/搜图核心链，首次需屏幕录制授权；摄像头/光标击键提示/滚动截屏待移植） |
| [`nowqs.audiostation`](nowqs.audiostation/) | `nowqs.audiostation` | 1.2.5 | 全平台 | Audio Station 播放器：在面板内播放群晖 NAS Audio Station 与本机音乐，支持面板内设置 NAS、共享/个人/本地曲库、自建歌单、搜索与专辑 |
| [`nowqs.newsnow`](nowqs.newsnow/) | `nowqs.newsnow` | 1.0.31 | 全平台 | NewsNow 热榜：面板内实时热榜聚合阅读，单源独立弹窗，支持栏目筛选、搜索、刷新与关注；52 个数据源全部内置直连抓取器，并保留 `apiBaseUrl` 兜底与自定义 RSS |
| [`nowqs.videofactory`](nowqs.videofactory/) | `nowqs.videofactory` | 1.2.4 | Windows / Linux / macOS | 视频工厂：跨平台批量视频转换与画质不变压缩，支持原生选择文件/文件夹、无损瘦身/无损重编码/视觉无损三档、同目录或指定目录输出、自动并发与实时进度；默认启用硬件加速（NVENC / QSV / AMF / VideoToolbox，失败自动回退软件编码），FFmpeg 按平台自动探测或下载校验 |
| [`nowqs.notes`](nowqs.notes/) | `nowqs.notes` | 2.0.0 | 全平台 | Markdown 便签 + 面板 UI（「窗口」独立显示 / 独立编辑窗；记录 189 拆分自原便签待办提醒） |
| [`nowqs.todos`](nowqs.todos/) | `nowqs.todos` | 1.0.0 | 全平台 | 待办清单：截止日期、优先级、完成状态 + 面板 UI |
| [`nowqs.reminders`](nowqs.reminders/) | `nowqs.reminders` | 1.0.0 | 全平台 | 定时提醒：到点气泡与对话通知、可选朗读 + 面板 UI |
| [`demo.echo`](demo.echo/) | `demo.echo` | 0.5.1 | 全平台 | 最小回声演示：命令、工具栏、配置、事件、工具、UI 面板 |
| [`plugin-template`](plugin-template/) | `com.example.template` | 1.0.1 | 全平台 | 新插件脚手架：双语清单、RPC 示例与适配浅/深主题、中/英双语的 UI 面板 |

每个顶层目录都是一个可直接安装的插件（`manifest.json` + `plugin.js` + 可选 `ui/`）。`plugin-template` 是开发起点，复制并修改后使用。完整的插件开发指南（清单 schema、RPC 协议、生命周期、权限、UI 面板桥与调试技巧）提供中文 [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md) 与英文 [`PLUGINS.md`](PLUGINS.md) 两份。

## 与主程序进度同步（截至主程序记录 233）

- 当前主程序版本线：v0.113；本仓库 8 个插件与 1 个脚手架（索引共 9 条）的 `apiVersion` 均为 `"1"`，官方市场索引 `market/index.json` 与各插件 `manifest.json` 的版本一致（索引版本取自 `manifest.json`；`market.json` 只承载 `tags` / `icon` / `changelog` / `minAppVersion`，没有 `version` 字段）。`nowqs.screen` 1.24.1 的 `minAppVersion` 为 `0.109.0`：macOS 选区覆盖层依赖该版本宿主的 `pluginfull_darwin.go`（光标所在显示器落位）。
- 主程序记录 188：`nowqs.notes` / `nowqs.screen` / `demo.echo` / `plugin-template` 的 UI 完成浅/深主题与中/英双语适配，本仓库同步补充「UI 主题与多语言」规范。
- 主程序记录 189：原 `nowqs.notes` 拆分为 `nowqs.notes` 2.0.0（便签）、`nowqs.todos` 1.0.0（待办）、`nowqs.reminders` 1.0.0（提醒），各自独立数据并在首次启动时从旧 `plugin-data/nowqs.notes/data.json` 过滤迁移；官方市场索引更新为 6 个插件。
- 主程序记录 190：宿主插件管理页的「面板」「设置」按钮改为开关切换（对应窗口已打开时再次点击关闭，否则打开/聚焦）；插件清单、sidecar 协议与面板 UI 无需改动。
- 主程序记录 191：宿主主界面透明区域支持鼠标点击穿透（仅模型可见区域与可见控件响应鼠标，并保留整窗手动穿透开关）；插件面板/设置窗口行为不受影响，插件无需改动。
- 主程序记录 192：两仓库同步更新文档，补充透明区域自动穿透、插件市场/已安装双页签与官方市场索引入口说明。
- 主程序记录 193：插件开发指南 `PLUGINS.md` 由主程序仓库迁入本仓库维护；主程序仓库仅保留跳转入口并更新相关文档链接，不涉及程序代码与插件运行。
- 主程序记录 194：对两仓库执行只读敏感信息审计，未发现真实密钥、令牌、密码、私钥、凭据或用户配置；仅发现 `nowqs.screen/cs/ScreenCap.cs` 的 `#if DEBUGAFF` 调试探针含本机路径，以及提交作者邮箱暴露和远端 HTTP 提示。
- 主程序记录 195：修复 `nowqs.screen/cs/ScreenCap.cs` 两处 `#if DEBUGAFF` 调试探针的本机路径硬编码，改用 `Path.GetTempPath()` 下的 `nowqs-perf-dbg.txt` 与 `nowqs-overlay-hwnd.txt`；两仓库全部历史提交的作者/提交者统一为 `NowQs <quanangel@outlook.com>` 并强制推送远端；不影响插件功能与 API。
- 主程序记录 196：文档同步与双语化——本仓库 `README` 与 `PLUGINS` 均提供英文（`README.md` / `PLUGINS.md`）与简体中文（`README.zh-CN.md` / `PLUGINS.zh-CN.md`）两份；主程序中/英 README 同步更新 Linux X11 视线跟随/空闲打盹、Debian 10 armhf GTK3 `.deb` 实机验证状态以及双语文档链接。
- 主程序记录 197：新增官方插件 `nowqs.audiostation` 1.2.4（Audio Station 播放器，Node.js sidecar + 面板 UI，权限 `network` / `notify`，`keepAlive: true`）；重新生成市场索引，官方市场现为 7 个插件。
- 主程序记录 204：新增官方插件 `nowqs.newsnow` 1.0.0（NewsNow 热榜，Node.js sidecar + 面板 UI，权限 `network` / `notify`，`keepAlive: true`，内置抓取器并支持 `apiBaseUrl` 兜底与自定义 RSS，浅/深主题与中/英双语）；重新生成市场索引，官方市场现为 8 个插件。
- 主程序记录 205：宿主插件管理 → 插件市场工具栏新增「显示已安装」筛选（默认勾选；取消勾选后隐藏已安装插件）；插件清单与市场索引无需改动。
- 主程序记录 206：`nowqs.newsnow` 更新至 1.0.1（修复宿主面板桥协议不兼容导致的面板空白问题：`nn_ui_*` 命令结果统一封装为 `result.text` JSON 字符串，面板 UI 按规范解析并兼容对象形式；补充面板设置页与 MIT 归属声明）；重新生成市场索引，`nowqs.newsnow@1.0.1` 已更新。
- 主程序记录 209：`nowqs.screen` 更新至 1.23.5（确认截屏后自动复制：区域/全屏/滚动截屏确认完成后默认自动复制最终图片到系统剪贴板，面板按钮栏新增「确认后自动复制」开关，默认开启；旧版「框选后 → 自动复制」偏好自动迁移为 `autoCopy=true` 且不重复复制；manifest、市场索引与文档同步）。
- 主程序记录 218：`nowqs.screen` 更新至 1.24.0（macOS 移植：清单 `platforms` 加入 `darwin`；`screencapture -x -t png -R` 按光标所在显示器逻辑点抓屏并按 PNG 尺寸登记 Retina scale，选区覆盖层复用宿主全屏子页（宿主新增 `internal/window/pluginfull_darwin.go` 以 NSScreen/NSEvent 落位到光标所在显示器），标注编辑器/确认后自动复制与贴图、`osascript` PNG 剪贴板 / `pbcopy`、JXA Vision 中英 OCR、屏幕翻译、以图搜图兜底、`osascript` 另存对话框、`open -R` 访达定位；面板显示屏幕录制授权提示与「打开系统设置」按钮；录屏/摄像头/滚动截屏暂未移植并隐藏入口，命令调用返回明确提示；`screen_select_frame` 新增 `scale` 供 Retina 选区坐标/尺寸换算）。
- 记录 218 插件补充：`nowqs.newsnow` 更新至 1.0.23（单源弹窗圆角裁剪改为约每 100ms 按窗口物理尺寸与 DPI 自适应重设 `SetWindowRgn`，支持拖角缩放、跨屏不同缩放比例与还原窗口；圆角按 CSS 16px 下发并按 DPI 换算物理像素；弹窗获得焦点/重新可见时补裁剪；新增无边框子窗拖动与重建辅助命令；Windows 用 `ShellExecute` 语义打开原文，macOS 用 `open`，Linux 用 `xdg-open`）；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 218 增补（`nowqs.screen` 1.24.1）：macOS 面板经 JXA `bindFunction` 调用 `CGPreflightScreenCaptureAccess` 预检屏幕录制授权（不弹窗、不修改系统设置），已授权时自动隐藏授权提示与「打开系统设置」按钮（未授权或探测失败时仍显示）；`screen_board` 新增 `screenPerm` 字段，预检结果缓存 5s 避免面板轮询频繁拉起 `osascript`，授权状态变化写入 `capture-debug.log`；截屏失败时清除缓存强制重新预检；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 218 增补（`nowqs.newsnow` 1.0.24）：为原先仅依赖 `apiBaseUrl` 兜底的 36 个数据源补齐内置直连抓取器（酷安、MKTNews、36氪人气榜、抖音、虎扑、懂球帝、AIHOT、贴吧、今日头条、卫星通讯社、参考消息、远景论坛、财联社深度/热门、雪球、格隆汇、法布财经、Solidot、Product Hunt、快手、靠谱新闻、金十数据、百度热搜、牛客、少数派、稀土掘金、凤凰网、虫部落、豆瓣电影、Steam、腾讯新闻、Freebuf、腾讯视频、爱奇艺），联合早报改用官网实时版块，52 个非跳转数据源现已全部具备本地抓取器；面板栏抓取总预算由 12s 提到 15s；无抓取器且未配置兜底的源改为返回明确错误而非空结果，`http.fetchRaw` 支持 `allowError` 并对外导出；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 218 增补（`nowqs.newsnow` 1.0.25）：新增「弹窗强制刷新间隔（分钟）」设置项（`autoRefreshMinutes`，默认 `0` 表示关闭，可填 0–1440）：大于 0 时，数据源弹窗每 N 分钟强制联网抓取一次并更新列表，绕过缓存有效期与最小抓取间隔，过程静默（不弹「正在刷新」提示与 toast、不打断滚动），弹窗保持打开时于下次取数自动生效；`0` 保持原有行为（每 2 分钟检查一次，缓存过期才真正抓取）；`nn_ui_source_items` / `nn_ui_state` 会返回当前生效的 `autoRefreshMinutes`；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 218 增补（`nowqs.newsnow` 1.0.26）：修复数据源弹窗两个 UI 缺陷。① 拖动失效——无边框弹窗的圆角裁剪与拖动共用一个命令/状态文件（sidecar RPC 并发），按下未聚焦弹窗时「聚焦→裁剪」与「pointerdown→拖动」互相覆盖，拖动指令丢失、2.5s 超时后还会 `stopDragHelper()` 杀掉常驻辅助进程（下次拖动要重新 `Add-Type` 编译约 1s，手已松开），表现为窗口拖不动；现改为裁剪与拖动各自独立的命令/状态文件，拖动超时不再结束辅助进程，`Find-Target` 在标题匹配失败时依次回落到「前台 520×640 弹窗」（`IsPopupSized`，按窗口 DPI 换算）与「最近裁剪过的弹窗」，宿主 `init` 改写子窗标题时也能拖；拖动失败经 toast 提示原因，不再静默。② 圆角白角——`CreateRoundRectRgn` 的 w/h 是圆角椭圆直径，原先直接传 CSS 半径 16，窗口实际只裁成 8px 圆角，卡片 16px 圆角外侧露出 `body` 底色（浅色 `#fafbff`、深色 `#0e111a`）；现按 `radius × 2` 裁剪，并把弹窗页底色（`#page-source` 固定铺满窗口）改为与卡片、卡片头同一套「数据源色调 + 底色」渐变，深色主题复用 `body[data-theme="dark"] .tone-*` 变量，圆角处不再有白边；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 218 增补（`nowqs.newsnow` 1.0.27）：数据源弹窗改为跟随各源自身节奏自动刷新——弹窗轮询取数（`nn_ui_source_items`）不再只等 `cacheMinutes` 缓存过期才真正抓取，缓存超过该源的抓取间隔（`intervalFor`，仍受最小抓取间隔约束）即视为过期并联网更新，因此 `autoRefreshMinutes=0`（默认）时弹窗也会按各源 2/5/10/30/60 分钟的节奏自动刷新，最长等待由 30 分钟降到各源自己的间隔；`autoRefreshMinutes>0` 的强制刷新路径与面板/命令行的 `cacheMinutes` 缓存有效期语义保持不变；同时修复每 2 分钟的静默轮询重建卡片导致列表回弹顶部的问题——数据未变化时只刷新「x 分钟前更新」文案，数据变化需要重建时保留原滚动位置；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 218 增补（`nowqs.newsnow` 1.0.28）：修复 Linux/macOS 上数据源弹窗无法拖动——无标题栏弹窗（`chrome=false`）的卡片头按下时，UI 立即经面板桥向宿主发送 `drag` 消息，宿主调用 Wails 原生窗口拖动（Linux GTK `gtk_window_begin_move_drag`，macOS `performWindowDragWithEvent`），不再依赖仅 Windows 可用的 Win32 辅助进程；Windows 仍沿用原有拖动/圆角裁剪路径，非 Windows 下不再弹出「仅 Windows 支持无边框拖动」提示；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 218 增补（`nowqs.newsnow` 1.0.29）：修复 Linux/macOS 上数据源弹窗圆角显示——弹窗页底色（`body[data-page="source"]` / `#page-source`）改为透明，仅由 16px 圆角的 `#source-card` 绘制窗口内容，窗口四角透出桌面而不再出现方形不透明底（与 Windows 的 `SetWindowRgn` 圆角裁剪视觉一致；深色主题移除阴影以免透明角出现暗晕）；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 229：新增官方插件 `nowqs.videofactory` 1.2.1（视频工厂，Node.js sidecar + 面板 UI，权限 `network` / `notify`，`keepAlive: true`，`platforms: ["windows","linux","darwin"]`，`minAppVersion: "0.107.0"`，浅/深主题与中/英双语）：跨平台批量视频转换与画质不变压缩，支持原生选择文件/文件夹、无损瘦身/无损重编码/视觉无损三档、同目录或指定目录输出、自动并发与实时进度；默认启用硬件加速（NVENC / QSV / AMF / VideoToolbox，失败自动回退软件编码）；`bin/sources.json` 记录各平台 FFmpeg 下载源与 SHA-256 校验（二进制不随插件打包，运行时下载到插件数据目录）；重新生成市场索引，官方市场现为 9 个插件。
- 记录 230：主程序 v0.113.0 支持插件安装/更新/卸载免重启热更新——仅停止并替换目标插件运行时，其他运行中插件不中断；更新后已打开面板自动重载、设置窗保留未保存输入，卸载关闭对应窗口并保留插件配置与 `plugin-data`；插件协议与官方插件无需改动。
- 记录 231：主程序 v0.113.1 修复插件管理窗口滚动——仅插件列表区域内部滚动，顶部标签页、搜索/筛选/操作按钮与底部状态栏保持固定；插件无需改动。
- 记录 232：`nowqs.videofactory` 更新至 1.2.3（视频工厂面板：v1.2.2 任务队列标题新增「未完成 N · 已完成 M」计数，输出体积变大时显示「涨 X%」；v1.2.3 添加文件/文件夹加载提示——选择器打开及分析文件、扫描文件夹期间在队列内显示旋转指示与「正在分析视频信息…」/「正在扫描文件夹并分析视频…」，同时禁用两个添加按钮，分析开始自动隐藏旧选择器提示，分析失败弹出错误）；同步 `manifest.json` / `market.json` / `ui/index.html`，重新生成市场索引，官方市场仍为 9 个插件。
- 记录 232 增补（`nowqs.newsnow` 1.0.30）：重写设置页配置了 HTTP 代理时的抓取链路——https 目标改为在 CONNECT 隧道上完成 TLS 握手后复用该 socket（此前的 `agent: false` 写法会让 Node 忽略 `createConnection`、绕过隧道，代理下的 https 抓取全部失败），并校验证书链与主机名、指定 ALPN `http/1.1`；请求补齐 method、请求体与 `Content-Length`，支持 301/302/303 跟随（沿用剩余时间预算），明文 http 目标改用 absolute-form 转发；代理分支与直连一致地尊重 `allowError`；超时改为单一硬截止，不再使用会被 TCP 重传重置的不活动计时（此前实测耗时约为预算的 2 倍）；代理层错误统一带上代理地址（如 `CONNECT 407`），目标侧超时不再被误报为「代理不可用」；同步修正设置项描述里「可使用 HTTPS_PROXY」的不实承诺（插件只用设置页显式配置的代理，与面板提示一致）；同步 `manifest.json` / `market.json` 并重新生成市场索引。
- 记录 233：`nowqs.newsnow` 更新至 1.0.31、`nowqs.videofactory` 更新至 1.2.4、`nowqs.audiostation` 更新至 1.2.5，按复核结论完成一轮清理（逐条细节见各插件 `market.json` 更新日志）：newsnow 修复代理链路 —— 代理分支响应头统一为 WHATWG Headers（需要 Cookie 的源如远景论坛在代理下能取到 `Set-Cookie`，不再静默退化成空结果），重定向语义对齐 fetch（301/302 的 POST 与 303 的非 GET/HEAD 转 GET 并丢弃请求体，307/308 保留方法与请求体，超过 20 跳报错，没有 Location 的 3xx 不再当成功），代理错误细分（只有连不上代理本身才提示 `Proxy unavailable`，代理已转发后的目标侧错误保持原样），并支持代理 URL 内嵌 `user:pass` 时自动发送 `Proxy-Authorization`、https 目标为 IP 字面量时省略 SNI（改用 IP 校验证书）、`Content-Length` 仅对字符串 / Buffer 请求体计算，非 Windows 平台的数据源弹窗不再每次 focus/resize 白跑一次必然失败的 Win32 圆角裁剪；videofactory 移除未使用的 `notify` 权限与两条不可达隐藏命令 `vc_ui_probe` / `vc_ui_settings_get`，面板底部新增「打开目录」按钮接上 `vc_ui_open_folder`，`ffmpegPath` 设置项描述改为与 `engine.js` 的实际解析顺序一致（数据目录已下载构建 → 系统 PATH，下载由「下载引擎」触发）；audiostation 移除未使用的 `notify` 权限与无 UI 调用的 `as_ui_pin_get`，密码存储文案改为如实说明「本地密钥 AES-256-GCM + 同目录密钥文件，属本地混淆而非宿主 DPAPI 级保护」；三个插件的 `manifest.json` / `market.json` 与面板文案同步，重新生成市场索引，`docs/overview.html` 的卡片版本与权限药丸同步。
- 记录 233 补充（权限更正）：自本记录起 `nowqs.audiostation` 与 `nowqs.videofactory` 的 `permissions` 均收窄为仅 `network`；记录 197 / 229 中写的「`network` + `notify`」为当时清单原文，`notify` 从未被这两个插件的代码使用。

## 环境要求

- [Node.js](https://nodejs.org) 18+：本仓库所有插件均为 Node.js sidecar（`entry.command = "node"`），需在 PATH 中可用。
- `nowqs.videofactory` 额外依赖：`ffmpeg` / `ffprobe`（可选；显式填写 `ffmpegPath` 优先，留空时先探测插件数据目录中已下载的构建，再探测系统 PATH 中的 `ffmpeg`；面板「下载引擎」会按平台下载构建到插件数据目录并校验 SHA-256，Windows/macOS 支持自动下载，Linux 建议用系统包管理器安装或手动填写 `ffmpegPath`）；硬件加速按平台自动探测，无需额外依赖。Linux 上面板的最小化按钮需要 `xdotool` 或 `wmctrl`，两者都没有时会提示错误而不会最小化。
- `nowqs.screen` 额外依赖（按功能需要）：
  - Windows：系统自带 WinForms / `csc`，`ffmpeg`（录屏），Windows OCR 语言包。
  - Linux：`ffmpeg`（X11 抓屏/录屏）、`tesseract-ocr`（OCR，可加 `tesseract-ocr-chi-sim`）、`xclip` 或 `wl-clipboard`（剪贴板）、`zenity`（另存对话框）、`xrandr` / `xdotool`（显示器与光标定位）。
  - macOS：需要主程序 v0.109.0+（`nowqs.screen` 1.24.1 的 `minAppVersion`）；系统自带 `screencapture`、`osascript`（显示器/光标查询、屏幕录制授权预检、PNG 剪贴板、保存对话框、Vision OCR）、`pbcopy`、`open`，无需第三方工具；录屏/摄像头/滚动截屏暂未移植。首次截屏需在 系统设置 → 隐私与安全性 → 屏幕录制 勾选 NowQsVRMCompanion 后重启应用（未授权时面板显示授权提示与「打开系统设置」按钮，仅打开设置面板，不修改系统设置；已授权后自动隐藏提示与按钮）。

## 安装

主程序插件目录：

| 平台 | 插件目录 |
|------|----------|
| Windows | `%APPDATA%\NowQsVRMCompanion\plugins\` |
| Linux | `~/.config/NowQsVRMCompanion/plugins/`（遵循 `XDG_CONFIG_HOME`） |
| macOS | `~/Library/Application Support/NowQsVRMCompanion/plugins/` |

任选一种方式安装：

1. **插件市场**：在主程序 **插件管理 → 插件市场** 中浏览官方源并一键安装；安装/更新时下载本仓库归档并抽取对应插件目录。
2. **复制目录**：把插件目录（如 `nowqs.notes`）整个复制到上述 `plugins\` 目录，然后重启应用或在 **插件管理 → 已安装** 点击刷新。
3. **zip 安装**：将插件目录压缩为 zip（`manifest.json` 位于压缩包根目录或单层子目录），在 **插件管理 → 已安装 → 安装 zip** 中选择安装包。
4. **开发调试**：直接编辑仓库中的插件文件，再复制/链接到插件目录；`plugin-template` 可作为新插件起点。

升级插件时，请替换插件目录中的 `manifest.json`、`plugin.js`、`ui/`、`cs/` 等程序文件；用户数据保存在主程序配置目录下的 `plugin-data/<插件 ID>/`，不会被覆盖。卸载插件默认保留配置与 `plugin-data/<插件 ID>/` 数据。

### 从「便签待办提醒」拆分升级（记录 189）

原合并插件 `nowqs.notes`（1.x，便签/待办/提醒）已拆分为三个独立插件，均按插件目录/市场 `subdir` 独立安装：

| 插件 ID | 目录 | 数据文件 | 迁移来源（旧 `nowqs.notes/data.json`） |
|---------|------|----------|------------------------------------------|
| `nowqs.notes` | `nowqs.notes/` | `plugin-data/nowqs.notes/notes.json` | `notes` |
| `nowqs.todos` | `nowqs.todos/` | `plugin-data/nowqs.todos/todos.json` | `todos` |
| `nowqs.reminders` | `nowqs.reminders/` | `plugin-data/nowqs.reminders/reminders.json` | `reminders`（含旧面板偏好中的提醒条目） |

- 三个插件首次启动且自身数据文件不存在时，会自动读取旧版 `plugin-data/nowqs.notes/data.json` 对应字段并写入各自数据文件；**旧 `data.json` 保留不动**，不会删除或改写。
- 已安装旧版合并插件的用户请先移除/替换插件目录中的 `nowqs.notes/`（或用插件市场更新 `nowqs.notes` 至 2.0.0），再安装 `nowqs.todos`、`nowqs.reminders`。旧版 `nowqs.notes` 1.x 的 `todo_*`、`remind_*` 命令与提醒朗读配置 `speakReminders` 已迁至 `nowqs.todos`、`nowqs.reminders`。

## 插件市场索引

仓库内的 [`market/index.json`](market/index.json) 是主程序插件市场的官方索引，包含每个插件的双语名称/描述、版本、平台、标签、命令与权限摘要、`ref`、`subdir`、下载地址（本仓库归档 `https://github.com/quanangel/NowQsVRMCompanionPlugin/archive/main.zip`）与更新日志。

- 发布或更新插件时：修改对应插件的 `manifest.json`（版本等），在插件目录的 `market.json` 中维护 `tags` / `icon` / `changelog` / `minAppVersion`（可选，`download` 可覆盖默认下载地址）。
- 运行 `node scripts/build-market-index.js` 重新生成 `market/index.json` 并提交。
- 第三方市场只需提供兼容 `schemaVersion: 1` 的 `index.json`，并在主程序插件市场页的「市场源管理」中添加索引 URL；客户端只接受 `http`/`https` 源，按源独立缓存并在离线时回退缓存。
- 索引条目中的 `download` 指向 zip：可以是包含 `subdir/manifest.json` 的仓库归档（推荐，主程序按 `subdir` 抽取），也可以是根目录/单层子目录含 `manifest.json` 的单插件 zip。安装时仍校验清单 ID、`apiVersion`、平台门禁、32MB 上限与 zip-slip 防护。

## UI 主题与多语言

插件 UI 面板（`ui/index.html`，单文件、CSS/JS 内联）遵循与宿主一致的浅/深主题与中/英双语规范，`plugin-template/ui/index.html` 是可直接复制的参考实现：

- **浅色主题**：`body` 背景透明（透出宿主 `.plugin-panel` 的浅色玻璃底），文字 `#2b3242`，按钮/输入白玻璃底 `rgba(255,255,255,.85–.9)`，主色 `#7c5cff` / `#6a7bff`。
- **深色主题**：`body[data-theme="dark"]` 覆写背景 `#0e111a`、文字 `#cdd4e6`、按钮/输入 `rgba(255,255,255,.06–.07)`、主色 `#7cc7ff`；表单控件统一设置 `color-scheme`，滚动条与焦点环一并适配。
- **消息协议**：`init` 消息带 `theme`（`light`/`dark`）与 `language`（`zh`/`en`）用于初始化；宿主在切换主题/语言时另发 `{ vrc: true, type: 'theme', theme }` 与 `{ vrc: true, type: 'language', language }`，插件 UI 应监听并活刷新。
- **文案刷新**：静态文案集中在 `applyStatic()`/`applyI18n()`（由 `init` 与 `language` 消息调用）；动态渲染（列表、提示、命令输出、子页面标题、工具栏按钮 `title` 等）用 `m(zh, en)`/`tr(zh, en)` 并在语言切换时按当前语言重渲染，避免残留旧语言。
- **sidecar 同步**：插件进程按 `initialize.params.language` 初始化文案，并在收到 `ui.language-changed` 事件时切换自身词典；命令回复、气泡、提醒等动态文本同样走双语函数。
- **通用控件规范**：提供 `button:disabled` 降透明与禁用光标、`:focus-visible` 焦点环、`flex-wrap` 窄窗换行、`overflow-wrap: anywhere` 长文本换行，以及跨平台 CJK 字体回退（`"Segoe UI", "Microsoft YaHei", "Noto Sans CJK SC", "PingFang SC"`）。

## 开发文档

插件清单 schema、NDJSON JSON-RPC 协议、生命周期、权限、UI 面板桥与调试技巧见本仓库 [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md)（简体中文）与 [`PLUGINS.md`](PLUGINS.md)（English）——两份内容同步维护（记录 193 自主程序仓库迁移至此，记录 196 完成中英双语化）。

快速验证 sidecar：

```bash
echo '{"id":1,"method":"initialize","params":{}}' | node plugin-template/plugin.js
node --check demo.echo/plugin.js
```

## 版本与兼容性

- 插件 `apiVersion` 当前为 `"1"`，需与主程序支持的 API 版本一致。
- 主程序版本线：v0.113（插件宿主实现位于主程序 `internal/plugin`）。
- 本仓库独立于主程序仓库；修改插件后请在本仓库提交，主程序构建不再嵌入这些插件。
- 文档约定：英文文档使用 `README.md` / `PLUGINS.md`，简体中文文档使用 `README.zh-CN.md` / `PLUGINS.zh-CN.md`；修改其中一份时请同步更新另一份。

## 许可证

本仓库以 [Apache License 2.0](LICENSE) 许可开源。`nowqs.newsnow` 中移植自 newsnext/newsnow 的代码保留其原始 MIT 归属（见 [`nowqs.newsnow/LICENSE-NEWSNOW`](nowqs.newsnow/LICENSE-NEWSNOW) 与源文件注释）；各插件内的第三方组件适用其各自许可。`nowqs.videofactory` 不随插件打包 FFmpeg 二进制，运行时从上游下载的 FFmpeg 构建适用其各自许可（如 LGPL/GPL）。
