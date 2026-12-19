# NowQsVRMCompanionPlugin

[NowQsVRMCompanion](http://git.nowqs.top/NowQs/vrm-companion) 的官方示例与配套插件仓库。

> 从 v0.107 起，插件源码独立于主程序仓库维护；主程序首次运行不再自动播种示例插件，需按下方说明手动安装。

## 插件列表

| 目录 | 插件 ID | 版本 | 平台 | 说明 |
|------|---------|------|------|------|
| [`nowqs.screen`](nowqs.screen/) | `nowqs.screen` | 1.23.3 | Windows / Linux | 截屏、贴图、离线 OCR、屏幕翻译、录屏 + 编辑器（Linux 已移植核心链路；摄像头/光标击键提示/滚动截屏待移植） |
| [`nowqs.notes`](nowqs.notes/) | `nowqs.notes` | 1.2.0 | 全平台 | Markdown 便签、待办清单、定时提醒 + 完整面板 UI |
| [`demo.echo`](demo.echo/) | `demo.echo` | 0.5.0 | 全平台 | 最小回声演示：命令、工具栏、配置、事件、工具、UI 面板 |
| [`plugin-template`](plugin-template/) | `com.example.template` | 1.0.0 | 全平台 | 新插件脚手架：双语清单、RPC 示例与 i18n UI 面板 |

每个顶层目录都是一个可直接安装的插件（`manifest.json` + `plugin.js` + 可选 `ui/`）。`plugin-template` 是开发起点，复制并修改后使用。

## 环境要求

- [Node.js](https://nodejs.org) 18+：本仓库所有插件均为 Node.js sidecar（`entry.command = "node"`），需在 PATH 中可用。
- `nowqs.screen` 额外依赖（按功能需要）：
  - Windows：系统自带 WinForms / `csc`，`ffmpeg`（录屏），Windows OCR 语言包。
  - Linux：`ffmpeg`（X11 抓屏/录屏）、`tesseract-ocr`（OCR，可加 `tesseract-ocr-chi-sim`）、`xclip` 或 `wl-clipboard`（剪贴板）、`zenity`（另存对话框）、`xrandr` / `xdotool`（显示器与光标定位）。
  - macOS：`nowqs.screen` 通过清单 `platforms` 门禁不启用。

## 安装

主程序插件目录：

| 平台 | 插件目录 |
|------|----------|
| Windows | `%APPDATA%\NowQsVRMCompanion\plugins\` |
| Linux | `~/.config/NowQsVRMCompanion/plugins/`（遵循 `XDG_CONFIG_HOME`） |
| macOS | `~/Library/Application Support/NowQsVRMCompanion/plugins/` |

任选一种方式安装：

1. **复制目录**：把插件目录（如 `nowqs.notes`）整个复制到上述 `plugins\` 目录，然后重启应用或在 **设置 → 插件** 点击刷新。
2. **zip 安装**：将插件目录压缩为 zip（`manifest.json` 位于压缩包根目录或单层子目录），在 **设置 → 插件 → 安装 zip** 中选择安装包。
3. **开发调试**：直接编辑仓库中的插件文件，再复制/链接到插件目录；`plugin-template` 可作为新插件起点。

升级插件时，请替换插件目录中的 `manifest.json`、`plugin.js`、`ui/`、`cs/` 等程序文件；用户数据保存在主程序配置目录下的 `plugin-data/<插件 ID>/`，不会被覆盖。

## 开发文档

插件清单 schema、NDJSON JSON-RPC 协议、生命周期、权限、UI 面板桥与调试技巧见主程序仓库的 [`PLUGINS.md`](http://git.nowqs.top/NowQs/vrm-companion/src/branch/main/PLUGINS.md)。

快速验证 sidecar：

```bash
echo '{"id":1,"method":"initialize","params":{}}' | node plugin-template/plugin.js
node --check demo.echo/plugin.js
```

## 版本与兼容性

- 插件 `apiVersion` 当前为 `"1"`，需与主程序支持的 API 版本一致。
- 主程序版本线：v0.107（插件宿主实现位于主程序 `internal/plugin`）。
- 本仓库独立于主程序仓库；修改插件后请在本仓库提交，主程序构建不再嵌入这些插件。
