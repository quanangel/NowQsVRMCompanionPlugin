# NowQsVRMCompanionPlugin

English | [简体中文](README.zh-CN.md)

Official example and companion plugin repository for [NowQsVRMCompanion](https://github.com/quanangel/NowQsVRMCompanion).

> Since v0.107, plugin sources are maintained separately from the main application repository. The host no longer bundles or auto-seeds example plugins on first launch; install them manually as described below. The plugin development guide is maintained here in two versions: English [`PLUGINS.md`](PLUGINS.md) and Simplified Chinese [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md).

## Plugins

| Directory | Plugin ID | Version | Platforms | Description |
|-----------|-----------|---------|-----------|-------------|
| [`nowqs.screen`](nowqs.screen/) | `nowqs.screen` | 1.24.1 | Windows / Linux / macOS | Screenshot (auto-copy to clipboard on confirm), sticky image, offline OCR, screen translation, screen recording + editor (core pipeline ported to Linux; capture/annotation/pin/OCR/translation/image-search core ported to macOS, Screen Recording permission required on first use; camera/cursor key-press overlay/scrolling capture pending port) |
| [`nowqs.audiostation`](nowqs.audiostation/) | `nowqs.audiostation` | 1.2.4 | All platforms | Audio Station Player: plays Synology NAS Audio Station and local music in a panel, with in-panel NAS settings, shared/personal/local libraries, custom playlists, search and albums |
| [`nowqs.newsnow`](nowqs.newsnow/) | `nowqs.newsnow` | 1.0.29 | All platforms | NewsNow Trends: real-time trending news reader with source cards in a panel, per-source pop-out windows, column filters, search, refresh and favorites; all 52 sources have built-in direct fetchers, plus `apiBaseUrl` fallback and custom RSS |
| [`nowqs.videofactory`](nowqs.videofactory/) | `nowqs.videofactory` | 1.2.1 | Windows / Linux / macOS | Video Factory: cross-platform batch video conversion and quality-safe compression with a native file/folder picker, lossless remux / lossless transcode / visually lossless presets, same-folder or custom output, adaptive concurrency and live progress; hardware acceleration (NVENC / QSV / AMF / VideoToolbox) is on by default with automatic software fallback, and FFmpeg is auto-detected or downloaded and verified per platform |
| [`nowqs.notes`](nowqs.notes/) | `nowqs.notes` | 2.0.0 | All platforms | Markdown notes + panel UI (standalone "Window" display / standalone editor window; split from the original notes/todos/reminders plugin in record 189) |
| [`nowqs.todos`](nowqs.todos/) | `nowqs.todos` | 1.0.0 | All platforms | Todo lists: due dates, priorities, completion state + panel UI |
| [`nowqs.reminders`](nowqs.reminders/) | `nowqs.reminders` | 1.0.0 | All platforms | Timed reminders: due-time bubble and chat notifications, optional speech + panel UI |
| [`demo.echo`](demo.echo/) | `demo.echo` | 0.5.1 | All platforms | Minimal echo demo: commands, toolbar, config, events, tools, UI panel |
| [`plugin-template`](plugin-template/) | `com.example.template` | 1.0.1 | All platforms | New-plugin scaffold: bilingual manifest, RPC examples, light/dark theme and zh/en UI panel |

Each top-level directory is a directly installable plugin (`manifest.json` + `plugin.js` + optional `ui/`). `plugin-template` is the starting point for development; copy and modify it. The full plugin development guide (manifest schema, RPC protocol, lifecycle, permissions, UI panel bridge and debugging tips) is available in [`PLUGINS.md`](PLUGINS.md) (English) and [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md) (Simplified Chinese).

## Progress Sync with the Main App (through main app record 229)

- Current main app line: v0.112. All 9 official plugins in this repository declare `apiVersion: "1"`, and the official market index `market/index.json` matches the versions in each plugin's `manifest.json` / `market.json`. `nowqs.screen` 1.24.1 has `minAppVersion` `0.109.0`: the macOS selection overlay depends on that host version's `pluginfull_darwin.go` (monitor-under-cursor placement).
- Main app record 188: UI for `nowqs.notes` / `nowqs.screen` / `demo.echo` / `plugin-template` gained light/dark themes and zh/en bilingual support; this repository added the "UI Theme and Localization" specification accordingly.
- Main app record 189: the original `nowqs.notes` was split into `nowqs.notes` 2.0.0 (notes), `nowqs.todos` 1.0.0 (todos) and `nowqs.reminders` 1.0.0 (reminders), each with independent data and a filtered migration from the legacy `plugin-data/nowqs.notes/data.json` on first launch; the official market index now lists 6 plugins.
- Main app record 190: the "Panel" and "Settings" buttons in the host's Plugin Manager now toggle their windows (click again to close when already open, otherwise open/focus); no changes were needed for plugin manifests, the sidecar protocol or panel UIs.
- Main app record 191: the host's main window now supports mouse click-through on transparent areas (only visible model pixels and visible controls respond to the mouse, while keeping the manual full-window click-through toggle); plugin panels/settings windows and plugins themselves require no changes.
- Main app record 192: documentation was synchronized across both repositories, adding notes on automatic click-through, the Plugin Market / Installed tabs and the official market index entry.
- Main app record 193: the plugin development guide `PLUGINS.md` was migrated from the main app repository to this repository; the main repository keeps a redirect entry and updated links, with no changes to code or plugin runtime behavior.
- Main app record 194: a read-only sensitive-information audit of both repositories found no real keys, tokens, passwords, private keys, credentials or user configuration; it only found local machine paths in the `#if DEBUGAFF` debug probes of `nowqs.screen/cs/ScreenCap.cs`, plus author email exposure in commit metadata and an HTTP remote notice.
- Main app record 195: fixed the two hardcoded local machine paths in the `#if DEBUGAFF` debug probes of `nowqs.screen/cs/ScreenCap.cs`, now using `nowqs-perf-dbg.txt` and `nowqs-overlay-hwnd.txt` under `Path.GetTempPath()`; unified all historical commit authors/committers in both repositories to `NowQs <quanangel@outlook.com>` and force-pushed the remotes; no impact on plugin functionality or API.
- Main app record 196: documentation sync and bilingualization — this repository now provides both English (`README.md` / `PLUGINS.md`) and Simplified Chinese (`README.zh-CN.md` / `PLUGINS.zh-CN.md`) versions of its README and plugin development guide; the main app's English/Chinese READMEs were updated with Linux X11 gaze/idle status, Debian 10 armhf GTK3 `.deb` verification and bilingual documentation links.
- Main app record 197: added the official plugin `nowqs.audiostation` 1.2.4 (Audio Station Player, Node.js sidecar with panel UI, `network` + `notify` permissions, `keepAlive: true`); regenerated the market index, now listing 7 plugins.
- Main app record 204: added the official plugin `nowqs.newsnow` 1.0.0 (NewsNow Trends, Node.js sidecar with panel UI, `network` + `notify` permissions, `keepAlive: true`, built-in fetchers plus `apiBaseUrl` fallback and custom RSS, light/dark themes and zh/en UI); regenerated the market index, now listing 8 plugins.
- Main app record 205: the host Plugin Manager → Plugin Market toolbar gained a "Show installed" filter (checked by default; unchecking hides installed plugins); plugin manifests and the market index needed no changes.
- Main app record 206: updated `nowqs.newsnow` to 1.0.1 (fixed the blank panel caused by host UI bridge protocol mismatch: `nn_ui_*` command results are now wrapped as a `result.text` JSON string and parsed per spec by the panel UI, with object form still supported; added in-panel settings page and MIT attribution); regenerated the market index with `nowqs.newsnow@1.0.1`.
- Main app record 209: updated `nowqs.screen` to 1.23.5 (auto-copy on capture confirm: region/fullscreen/scrolling captures now copy the final image to the system clipboard by default once confirmed, with a new "Auto-copy on confirm" toggle in the panel button bar, on by default; the legacy "After selection → Auto copy" preference migrates to `autoCopy=true` without copying twice; manifest, market index and docs updated).
- Main app record 218: updated `nowqs.screen` to 1.24.0 (macOS port: manifest `platforms` now includes `darwin`; `screencapture -x -t png -R` captures the monitor under the cursor in logical points and records the Retina scale from the PNG dimensions; the selection overlay reuses the host fullscreen sub-page (host adds `internal/window/pluginfull_darwin.go` using NSScreen/NSEvent to place it on the cursor's display), annotation editor / auto-copy and auto-pin on confirm, `osascript` PNG clipboard / `pbcopy`, JXA Vision Chinese+English OCR, screen translation, reverse image search fallback, `osascript` save-as dialog and `open -R` Finder reveal; the panel shows the Screen Recording permission hint and an Open Settings button; recording/camera/scrolling capture are not yet ported, their entries are hidden, and command invocations return a clear message; `screen_select_frame` now returns `scale` for Retina selection coordinate/size conversion).
- Record 218 plugin addendum: updated `nowqs.newsnow` to 1.0.23 (per-source pop-out rounded clipping now re-applies `SetWindowRgn` about every 100 ms to the full physical window rect and DPI, handling corner resizing, cross-monitor scale changes and restored windows; corner radius is sent as CSS 16px and converted to physical pixels by DPI; shape is re-applied when a pop-out gains focus or becomes visible again; new hidden commands for frameless pop-out dragging/rebuild; article links open with shell semantics via `rundll32.exe` on Windows, `open` on macOS and `xdg-open` on Linux); synced `manifest.json` / `market.json` and regenerated the market index.
- Record 218 addendum (`nowqs.screen` 1.24.1): the macOS panel preflights Screen Recording permission by calling `CGPreflightScreenCaptureAccess` through JXA `bindFunction` (no prompts, never changes system settings) and automatically hides the permission hint and Open Settings button once granted (still shown when not granted or detection fails); `screen_board` adds a `screenPerm` field, the preflight result is cached for 5 s so panel polling does not spawn `osascript` repeatedly, permission state changes are written to `capture-debug.log`, and a failed capture clears the cache to force a fresh preflight; synced `manifest.json` / `market.json` and regenerated the market index.
- Record 218 addendum (`nowqs.newsnow` 1.0.24): added built-in direct fetchers for the 36 sources that previously relied only on the `apiBaseUrl` fallback (Coolapk, MKTNews, 36Kr popularity, Douyin, Hupu, Dongqiudi, AIHOT, Tieba, Toutiao, Sputnik, Cankaoxiaoxi, PCBeta, CLS depth/hot, Xueqiu, Gelonghui, FastBull, Solidot, Product Hunt, Kuaishou, Kaopu, Jin10, Baidu hot search, Nowcoder, SSPAI, Juejin, ifeng, Chongbuluo, Douban movies, Steam, Tencent News, Freebuf, Tencent Video, iQiyi) and switched Zaobao to the official realtime section, so all 52 non-redirect sources now fetch locally; the panel column fetch budget rose from 12s to 15s; a source with neither a fetcher nor a configured fallback now returns a clear error instead of an empty result, and `http.fetchRaw` supports `allowError` and is exported; synced `manifest.json` / `market.json` and regenerated the market index.
- Record 218 addendum (`nowqs.newsnow` 1.0.25): added a "Pop-out force-refresh interval (minutes)" setting (`autoRefreshMinutes`, default `0` = off, accepts 0–1440): when greater than 0, an open source pop-out force-fetches from the network every N minutes and updates its list, bypassing the cache TTL and the minimum fetch interval, silently (no "Refreshing..." banner or toast, no scroll interruption), taking effect on the next load while the pop-out stays open; `0` keeps the previous behavior (check every 2 minutes, fetch only once the cache expires); `nn_ui_source_items` / `nn_ui_state` now return the effective `autoRefreshMinutes`; synced `manifest.json` / `market.json` and regenerated the market index.
- Record 218 addendum (`nowqs.newsnow` 1.0.26): fixed two source pop-out UI defects. (1) Dragging — the frameless pop-out's rounded clipping and dragging shared one command/state file (sidecar RPCs run concurrently), so pressing an unfocused pop-out made "focus → clip" and "pointerdown → drag" overwrite each other; the drag command was lost and its 2.5 s timeout called `stopDragHelper()`, killing the resident helper (the next drag had to recompile `Add-Type`, ~1 s, after the mouse was released), so the window would not move. Clipping and dragging now use separate command/state files, a drag timeout no longer stops the helper, and `Find-Target` falls back from title matching to the foreground 520x640 pop-out (`IsPopupSized`, DPI-scaled) and then to the most recently clipped pop-out, so dragging still works when the host `init` rewrites the sub-window title; drag failures are reported via a toast instead of failing silently. (2) White corners — `CreateRoundRectRgn` takes the corner ellipse diameter for w/h while the code passed the CSS radius 16, clipping the window to an 8 px radius so the `body` background (light `#fafbff`, dark `#0e111a`) showed outside the card's 16 px corner; it now clips with `radius x 2` and the pop-out page background (`#page-source` fixed to the full window) uses the same "source tone + base" gradient as the card and card header, with dark theme reusing the existing `body[data-theme="dark"] .tone-*` variables, so no white edge remains; synced `manifest.json` / `market.json` and regenerated the market index.
- Record 218 addendum (`nowqs.newsnow` 1.0.29): fixed rounded corners of source pop-outs on Linux/macOS — the pop-out page background (`body[data-page="source"]` / `#page-source`) is now transparent and only the 16px-rounded `#source-card` paints the window content, so the four window corners show the desktop instead of a square opaque backdrop (matching the Windows `SetWindowRgn` clipping; dark theme shadow removed for transparent corners); synced `manifest.json` / `market.json` and regenerated the market index.
- Record 218 addendum (`nowqs.newsnow` 1.0.28): fixed source pop-outs not being draggable on Linux/macOS — pressing the card header of a frameless pop-out (`chrome=false`) now immediately sends a `drag` message over the panel bridge, and the host starts a native window drag (Linux GTK `gtk_window_begin_move_drag`, macOS `performWindowDragWithEvent`) instead of relying on the Windows-only Win32 helper; Windows keeps the existing drag/rounded-clipping path, and the "Frameless drag is Windows only" toast no longer appears on other platforms; synced `manifest.json` / `market.json` and regenerated the market index.
- Record 218 addendum (`nowqs.newsnow` 1.0.27): the source pop-out now refreshes on each source's own cadence — pop-out polling (`nn_ui_source_items`) no longer waits for the `cacheMinutes` TTL before fetching, so cached data older than that source's fetch interval (`intervalFor`, still floored by the minimum fetch interval) is treated as stale and fetched from the network; with `autoRefreshMinutes=0` (default) an open pop-out now updates every 2/5/10/30/60 minutes per source instead of waiting up to 30 minutes, while the `autoRefreshMinutes>0` force-refresh path and the panel/CLI `cacheMinutes` TTL semantics stay unchanged; also fixed the silent 2-minute poll rebuilding the card and yanking the list back to the top — unchanged data now only refreshes the "x minutes ago" labels, and rebuilds for changed data keep the previous scroll position; synced `manifest.json` / `market.json` and regenerated the market index.
- Record 229: added the official plugin `nowqs.videofactory` 1.2.1 (Video Factory, Node.js sidecar with panel UI, `network` + `notify` permissions, `keepAlive: true`, `platforms: ["windows","linux","darwin"]`, `minAppVersion: "0.107.0"`, light/dark themes and zh/en UI): cross-platform batch video conversion and quality-safe compression with a native file/folder picker, lossless remux / lossless transcode / visually lossless presets, same-folder or custom output, adaptive concurrency and live progress; hardware acceleration (NVENC / QSV / AMF / VideoToolbox) is on by default with automatic software fallback; `bin/sources.json` records each platform's FFmpeg download source and SHA-256 verification (binaries are not bundled and are downloaded at runtime into the plugin data directory); regenerated the market index, now listing 9 plugins.

## Requirements

- [Node.js](https://nodejs.org) 18+: all plugins in this repository are Node.js sidecars (`entry.command = "node"`) and require `node` on `PATH`.
- Extra dependencies for `nowqs.videofactory`: `ffmpeg` / `ffprobe` (optional; when the setting is blank the plugin checks `PATH` first, then downloads a platform build into the plugin data directory and verifies its SHA-256 — automatic download is supported on Windows/macOS, while on Linux installing via the system package manager or setting `ffmpegPath` manually is recommended); hardware acceleration is auto-detected per platform with no extra dependencies.
- Extra dependencies for `nowqs.screen` (as needed by each feature):
  - Windows: built-in WinForms / `csc`, `ffmpeg` (screen recording), Windows OCR language packs.
  - Linux: `ffmpeg` (X11 capture/recording), `tesseract-ocr` (OCR, optionally `tesseract-ocr-chi-sim`), `xclip` or `wl-clipboard` (clipboard), `zenity` (save dialogs), `xrandr` / `xdotool` (monitor and cursor positioning).
  - macOS: requires main app v0.109.0+ (`nowqs.screen` 1.24.1 `minAppVersion`); built-in `screencapture`, `osascript` (display/cursor queries, Screen Recording permission preflight, PNG clipboard, save dialog, Vision OCR), `pbcopy` and `open`; no third-party tools required. Recording/camera/scrolling capture are not yet ported. On first capture, enable NowQsVRMCompanion in System Settings → Privacy & Security → Screen Recording and restart the app (when not granted, the panel shows the permission hint and an Open Settings button that only opens the settings pane and never changes system settings; once granted, the hint and button are hidden automatically).

## Installation

Main app plugin directories:

| Platform | Plugin directory |
|----------|------------------|
| Windows | `%APPDATA%\NowQsVRMCompanion\plugins\` |
| Linux | `~/.config/NowQsVRMCompanion/plugins/` (respects `XDG_CONFIG_HOME`) |
| macOS | `~/Library/Application Support/NowQsVRMCompanion/plugins/` |

Choose any of the following methods:

1. **Plugin Market**: browse the official source in the main app under **Plugin Manager → Plugin Market** and install with one click; install/update downloads this repository's archive and extracts the matching plugin directory.
2. **Copy directory**: copy the whole plugin directory (e.g. `nowqs.notes`) into the `plugins\` directory above, then restart the app or click Refresh in **Plugin Manager → Installed**.
3. **Install zip**: compress the plugin directory into a zip (with `manifest.json` at the archive root or one directory level down) and choose **Plugin Manager → Installed → Install zip**.
4. **Development/debugging**: edit plugin files directly in this repository, then copy/link them into the plugin directory; `plugin-template` is a good starting point for new plugins.

When upgrading a plugin, replace its program files (`manifest.json`, `plugin.js`, `ui/`, `cs/`, etc.); user data lives under `plugin-data/<plugin ID>/` in the main app config directory and is not overwritten. Uninstalling a plugin keeps its configuration and `plugin-data/<plugin ID>/` data by default.

### Upgrading from the Combined "Notes / Todos / Reminders" Plugin (Record 189)

The original combined `nowqs.notes` (1.x, notes/todos/reminders) has been split into three independent plugins, each installed from its own directory / market `subdir`:

| Plugin ID | Directory | Data file | Migration source (legacy `nowqs.notes/data.json`) |
|-----------|-----------|-----------|--------------------------------------------------|
| `nowqs.notes` | `nowqs.notes/` | `plugin-data/nowqs.notes/notes.json` | `notes` |
| `nowqs.todos` | `nowqs.todos/` | `plugin-data/nowqs.todos/todos.json` | `todos` |
| `nowqs.reminders` | `nowqs.reminders/` | `plugin-data/nowqs.reminders/reminders.json` | `reminders` (including reminder entries from legacy panel preferences) |

- On first launch, if a plugin's own data file does not exist, it automatically reads the corresponding field from the legacy `plugin-data/nowqs.notes/data.json` and writes its own data file; **the legacy `data.json` is left untouched** and is never deleted or rewritten.
- Users with the old combined plugin should first remove/replace the `nowqs.notes/` directory (or update `nowqs.notes` to 2.0.0 via the Plugin Market), then install `nowqs.todos` and `nowqs.reminders`. The legacy `nowqs.notes` 1.x `todo_*` / `remind_*` commands and the `speakReminders` reminder-speech setting have moved to `nowqs.todos` and `nowqs.reminders`.

## Plugin Market Index

[`market/index.json`](market/index.json) in this repository is the main app Plugin Market's official index. It contains each plugin's bilingual name/description, version, platforms, tags, command and permission summary, `ref`, `subdir`, download URL (this repository's archive `https://github.com/quanangel/NowQsVRMCompanionPlugin/archive/main.zip`) and changelog.

- To release or update a plugin: change the plugin's `manifest.json` (version, etc.) and maintain `tags` / `icon` / `changelog` / `minAppVersion` in the plugin directory's `market.json` (optional; `download` can override the default download URL).
- Run `node scripts/build-market-index.js` to regenerate `market/index.json`, then commit it.
- Third-party markets only need an index compatible with `schemaVersion: 1` and can be added via "Manage sources" on the main app's Plugin Market page; the client accepts only `http`/`https` sources, caches each source independently and falls back to cache when offline.
- Each index entry's `download` points to a zip: either a repository archive containing `subdir/manifest.json` (recommended; the main app extracts by `subdir`), or a single-plugin zip with `manifest.json` at the root or one directory level down. Installation still validates manifest ID, `apiVersion`, platform gate, 32 MB limit and zip-slip protection.

## UI Theme and Localization

Plugin UI panels (`ui/index.html`, single-file with inline CSS/JS) follow the host's light/dark themes and zh/en bilingual conventions. `plugin-template/ui/index.html` is a reference implementation to copy:

- **Light theme**: `body` background is transparent (showing the host `.plugin-panel` light glass background), text `#2b3242`, buttons/inputs on white glass `rgba(255,255,255,.85–.9)`, accent colors `#7c5cff` / `#6a7bff`.
- **Dark theme**: `body[data-theme="dark"]` overrides the background to `#0e111a`, text to `#cdd4e6`, buttons/inputs to `rgba(255,255,255,.06–.07)`, accent to `#7cc7ff`; set `color-scheme` consistently on form controls and adapt scrollbars and focus rings as well.
- **Message protocol**: the `init` message carries `theme` (`light`/`dark`) and `language` (`zh`/`en`) for initialization; when the host changes theme/language it also sends `{ vrc: true, type: 'theme', theme }` and `{ vrc: true, type: 'language', language }`, which plugin UIs must listen to and apply live.
- **Text refresh**: keep static text in `applyStatic()`/`applyI18n()` (called from `init` and on `language` messages); render dynamic content (lists, hints, command output, sub-page titles, toolbar button `title`s, etc.) through `m(zh, en)`/`tr(zh, en)` and re-render it in the current language when the language changes, so no stale language remains.
- **Sidecar synchronization**: initialize plugin-process dictionaries from `initialize.params.language` and switch them on the `ui.language-changed` event; command replies, bubbles, reminders and other dynamic text should use the same bilingual helper.
- **Shared control conventions**: `button:disabled` reduces opacity and uses the disabled cursor, `:focus-visible` focus ring, `flex-wrap` in narrow windows, `overflow-wrap: anywhere` for long text, and cross-platform CJK font fallback (`"Segoe UI", "Microsoft YaHei", "Noto Sans CJK SC", "PingFang SC"`).

## Development Documentation

See [`PLUGINS.md`](PLUGINS.md) (English) or [`PLUGINS.zh-CN.md`](PLUGINS.zh-CN.md) (Simplified Chinese) in this repository for the manifest schema, NDJSON JSON-RPC protocol, lifecycle, permissions, UI panel bridge and debugging tips (migrated from the main app repository in record 193 and maintained here as the single plugin development guide in two languages since record 196).

Quick sidecar check:

```bash
echo '{"id":1,"method":"initialize","params":{}}' | node plugin-template/plugin.js
node --check demo.echo/plugin.js
```

## Version and Compatibility

- Plugin `apiVersion` is currently `"1"` and must match the API version supported by the main app.
- Main app line: v0.109 (the plugin host implementation lives in the main app's `internal/plugin`).
- This repository is independent of the main app repository; commit plugin changes here. Main app builds no longer embed these plugins.
- Documentation convention: English docs use `README.md` / `PLUGINS.md`; Simplified Chinese docs use `README.zh-CN.md` / `PLUGINS.zh-CN.md`. When changing one, update the other as well.

## License

This repository is licensed under the [Apache License 2.0](LICENSE). Code in `nowqs.newsnow` adapted from newsnext/newsnow retains its original MIT attribution (see [`nowqs.newsnow/LICENSE-NEWSNOW`](nowqs.newsnow/LICENSE-NEWSNOW) and source-file headers); third-party components inside individual plugins remain under their respective licenses. `nowqs.videofactory` does not bundle FFmpeg binaries; FFmpeg builds downloaded from upstream at runtime remain under their own licenses (e.g. LGPL/GPL).
