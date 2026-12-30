'use strict'
const fs = require('fs')
const path = require('path')

const VIDEO_EXTS = new Set([
  '.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.ts', '.m4v', '.wmv',
  '.mpg', '.mpeg', '.3gp', '.mts', '.m2ts', '.vob', '.ogv', '.asf', '.rmvb'
])
const MAX_DEPTH = 6
const MAX_FILES = 3000

function isVideo(file) {
  return VIDEO_EXTS.has(path.extname(String(file || '')).toLowerCase())
}

function scanDir(root, opts = {}) {
  const maxDepth = Number(opts.maxDepth) || MAX_DEPTH
  const maxFiles = Number(opts.maxFiles) || MAX_FILES
  const start = path.resolve(root)
  let st
  try { st = fs.statSync(start) } catch {
    throw new Error(require('./local').isEn() ? `Folder not found: ${start}` : `目录不存在：${start}`)
  }
  if (!st.isDirectory()) throw new Error(require('./local').isEn() ? 'Not a folder' : '所选路径不是文件夹')
  const out = []
  const stack = [{ dir: start, depth: 0 }]
  while (stack.length && out.length < maxFiles) {
    const { dir, depth } = stack.pop()
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (out.length >= maxFiles) break
      const full = path.join(dir, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) {
        if (depth < maxDepth) stack.push({ dir: full, depth: depth + 1 })
      } else if (e.isFile() && isVideo(e.name)) {
        try {
          const s = fs.statSync(full)
          out.push({ path: full, name: e.name, size: s.size })
        } catch {}
      }
    }
  }
  return { root: start, files: out, truncated: out.length >= maxFiles }
}

module.exports = { VIDEO_EXTS, MAX_DEPTH, isVideo, scanDir }
