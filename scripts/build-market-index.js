#!/usr/bin/env node
'use strict'

// 生成插件市场索引 market/index.json（记录 179）。
// 扫描仓库顶层包含 manifest.json 的目录，读取可选 market.json 补充市场元数据。
//
// 用法：
//   node scripts/build-market-index.js
//   node scripts/build-market-index.js --ref main --download-base https://github.com/quanangel/NowQsVRMCompanionPlugin/archive/main.zip
//
// 发布插件时：更新 manifest.json 的 version、补充 market.json（标签/更新日志），
// 运行本脚本并提交 market/index.json。

const fs = require('fs')
const path = require('path')

const repoRoot = path.resolve(__dirname, '..')
const DEFAULT_REF = 'main'
const DEFAULT_DOWNLOAD_BASE = 'https://github.com/quanangel/NowQsVRMCompanionPlugin/archive/main.zip'
const DEFAULT_MIN_APP_VERSION = '0.107.0'

function argValue(name, fallback) {
  const i = process.argv.indexOf(name)
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1]
  const eq = process.argv.find((a) => a.startsWith(name + '='))
  if (eq) return eq.slice(name.length + 1)
  return fallback
}

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function localText(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object') {
    const out = {}
    for (const lang of ['zh', 'en']) {
      if (typeof value[lang] === 'string' && value[lang].trim() !== '') out[lang] = value[lang]
    }
    return Object.keys(out).length > 0 ? out : ''
  }
  return ''
}

function buildEntry(dir, ref, downloadBase) {
  const manifestPath = path.join(repoRoot, dir, 'manifest.json')
  const manifest = readJSON(manifestPath)
  const metaPath = path.join(repoRoot, dir, 'market.json')
  const meta = fs.existsSync(metaPath) ? readJSON(metaPath) : {}

  const contributes = manifest.contributes || {}
  const commands = Array.isArray(contributes.commands)
    ? contributes.commands.map((c) => (typeof c.name === 'string' ? c.name.trim() : '')).filter(Boolean)
    : []
  const permissions = Array.isArray(manifest.permissions)
    ? manifest.permissions.map((p) => String(p).trim()).filter(Boolean)
    : []
  const platforms = Array.isArray(manifest.platforms)
    ? manifest.platforms.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
    : []

  return {
    id: manifest.id,
    name: localText(manifest.name),
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    description: localText(manifest.description),
    author: manifest.author || '',
    platforms,
    tags: Array.isArray(meta.tags) ? meta.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    icon: typeof meta.icon === 'string' ? meta.icon : '',
    ref,
    subdir: dir,
    download: typeof meta.download === 'string' && meta.download.trim() !== '' ? meta.download.trim() : downloadBase,
    changelog: localText(meta.changelog),
    minAppVersion: typeof meta.minAppVersion === 'string' ? meta.minAppVersion : DEFAULT_MIN_APP_VERSION,
    commands,
    permissions,
    hasPanel: !!(contributes.ui && contributes.ui.panel),
  }
}

function main() {
  const ref = argValue('--ref', DEFAULT_REF)
  const downloadBase = argValue('--download-base', DEFAULT_DOWNLOAD_BASE)
  const dirs = fs
    .readdirSync(repoRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => !name.startsWith('.') && name !== 'scripts' && name !== 'market' && name !== 'node_modules')
    .filter((name) => fs.existsSync(path.join(repoRoot, name, 'manifest.json')))
    .sort()

  const plugins = dirs.map((dir) => buildEntry(dir, ref, downloadBase))
  const ids = new Set()
  for (const p of plugins) {
    if (!p.id) throw new Error(`missing id in ${p.subdir}/manifest.json`)
    if (ids.has(p.id)) throw new Error(`duplicate plugin id: ${p.id}`)
    ids.add(p.id)
  }

  const index = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    plugins,
  }
  const outDir = path.join(repoRoot, 'market')
  fs.mkdirSync(outDir, { recursive: true })
  const outFile = path.join(outDir, 'index.json')
  fs.writeFileSync(outFile, JSON.stringify(index, null, 2) + '\n', 'utf8')
  console.log(`wrote ${path.relative(repoRoot, outFile)} with ${plugins.length} plugins`)
  for (const p of plugins) console.log(`  ${p.id}@${p.version} -> ${p.subdir}`)
}

main()
