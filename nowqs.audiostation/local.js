'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const crypto = require('crypto')

const AUDIO_EXT = new Set(['.mp3', '.flac', '.wav', '.m4a', '.mp4', '.aac', '.ogg', '.oga', '.opus', '.wma'])
const MIME = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav',
  '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.aac': 'audio/aac',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/opus', '.wma': 'audio/x-ms-wma'
}
const MAX_SONGS = 5000
const MAX_DEPTH = 6
const MAX_COVERS = 160
const MAX_COVER_BYTES = 3 * 1024 * 1024

let dataDir = null
let playlistsPath = null
let customPlaylists = []
let localIndex = new Map() // id -> song (with absolute file path)
let folderRoots = []
let metaCache = new Map() // absPath -> { mtimeMs, size, song }
let coverCache = new Map() // id -> { mime, buffer }
let server = null
let serverPort = 0
let serverToken = ''

function log(msg) { process.stderr.write(`[audiostation:local] ${msg}\n`) }

function ensureDataDir() {
  if (dataDir) return dataDir
  const bases = [
    process.env.APPDATA && path.join(process.env.APPDATA, 'NowQsVRMCompanion', 'plugin-data'),
    process.env.XDG_CONFIG_HOME && path.join(process.env.XDG_CONFIG_HOME, 'NowQsVRMCompanion', 'plugin-data'),
    path.join(os.homedir(), '.config', 'NowQsVRMCompanion', 'plugin-data')
  ].filter(Boolean)
  for (const b of bases) {
    try {
      fs.mkdirSync(b, { recursive: true })
      dataDir = path.join(b, 'nowqs.audiostation')
      fs.mkdirSync(dataDir, { recursive: true })
      playlistsPath = path.join(dataDir, 'playlists.json')
      return dataDir
    } catch (e) {
      log(`data dir ${b} unavailable: ${e.message}`)
    }
  }
  throw new Error('Cannot create plugin data directory')
}

function loadPlaylists() {
  ensureDataDir()
  try {
    const raw = JSON.parse(fs.readFileSync(playlistsPath, 'utf8'))
    customPlaylists = Array.isArray(raw && raw.playlists) ? raw.playlists : []
  } catch {
    customPlaylists = []
  }
  customPlaylists = customPlaylists.filter((p) => p && typeof p.id === 'string' && Array.isArray(p.songs))
}

function savePlaylists() {
  ensureDataDir()
  const tmp = playlistsPath + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, playlists: customPlaylists }, null, 2), 'utf8')
  fs.renameSync(tmp, playlistsPath)
}

function uid(prefix) {
  return prefix + '_' + crypto.randomBytes(6).toString('hex')
}

function fileId(absPath) {
  return 'loc_' + crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 16)
}

function parseFolderConfig(raw) {
  if (!raw || typeof raw !== 'string') return []
  const parts = raw.split(/[;\r\n]+|,/)
  const out = []
  for (const p of parts) {
    let s = p.trim().replace(/^["']|["']$/g, '')
    if (!s) continue
    if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(1))
    try {
      const abs = path.resolve(s)
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) out.push(abs)
      else log(`local folder skipped (not a directory): ${abs}`)
    } catch {
      log(`local folder skipped: ${s}`)
    }
  }
  return [...new Set(out)]
}

function decText(buf, enc) {
  if (!buf || !buf.length) return ''
  let s = ''
  if (enc === 1) {
    // UTF-16 with BOM
    if (buf.length >= 2 && (buf[0] === 0xff || buf[0] === 0xfe)) {
      s = buf.toString('utf16le')
    } else {
      s = buf.toString('utf16be')
    }
  } else if (enc === 2) {
    s = buf.toString('utf16be')
  } else if (enc === 3) {
    s = buf.toString('utf8')
  } else {
    s = buf.toString('latin1')
  }
  return s.replace(/\0+$/, '').trim()
}

function readNullTerm(buf, start, enc) {
  const step = (enc === 1 || enc === 2) ? 2 : 1
  for (let i = start; i + step <= buf.length; i += step) {
    if (buf[i] === 0 && (step === 1 || buf[i + 1] === 0)) {
      return { text: buf.slice(start, i), next: i + step }
    }
  }
  return { text: buf.slice(start), next: buf.length }
}

function parseId3(buf) {
  const out = {}
  if (buf.length < 10 || buf.toString('ascii', 0, 3) !== 'ID3') return out
  const ver = buf[3]
  if (ver < 3 || ver > 4) return out
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)
  const end = Math.min(buf.length, 10 + size)
  let pos = 10
  while (pos + 10 <= end) {
    const id = buf.toString('ascii', pos, pos + 4)
    if (!/^[A-Z0-9]{4}$/.test(id)) break
    const sz = ver === 4
      ? ((buf[pos + 4] & 0x7f) << 21) | ((buf[pos + 5] & 0x7f) << 14) | ((buf[pos + 6] & 0x7f) << 7) | (buf[pos + 7] & 0x7f)
      : buf.readUInt32BE(pos + 4)
    const bodyStart = pos + 10
    const bodyEnd = Math.min(end, bodyStart + sz)
    if (sz <= 0 || bodyEnd <= bodyStart) break
    const body = buf.slice(bodyStart, bodyEnd)
    const enc = body[0]
    if (id === 'TIT2' || id === 'TPE1' || id === 'TALB') {
      const v = decText(body.slice(1), enc)
      if (v) out[id === 'TIT2' ? 'title' : id === 'TPE1' ? 'artist' : 'album'] = v
    } else if (id === 'APIC' && !out.cover) {
      const mimeRes = readNullTerm(body, 1, 0)
      const mime = mimeRes.text.toString('ascii') || 'image/jpeg'
      const descRes = readNullTerm(body, mimeRes.next + 1, enc)
      const img = body.slice(descRes.next)
      if (img.length > 8) out.cover = { mime, buffer: img }
    }
    pos = bodyEnd
  }
  return out
}

function parseFlac(buf) {
  const out = {}
  if (buf.length < 8 || buf.toString('ascii', 0, 4) !== 'fLaC') return out
  let pos = 4
  while (pos + 4 <= buf.length) {
    const header = buf[pos]
    const last = (header & 0x80) !== 0
    const type = header & 0x7f
    const len = (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3]
    const start = pos + 4
    const end = Math.min(buf.length, start + len)
    if (type === 0 && end - start >= 18) {
      // STREAMINFO: sampleRate (20 bits @ 10), totalSamples (36 bits @ 14)
      const b = buf.slice(start, start + 18)
      const sr = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4)
      const total = (b[12] & 0x0f) * 0x100000000 + b.readUInt32BE(14)
      if (sr > 0 && total > 0) out.duration = Math.round(total / sr)
    } else if (type === 4 && end - start >= 8) {
      let p = start
      const vlen = buf.readUInt32LE(p); p += 4 + vlen
      if (p + 4 <= end) {
        const cnt = buf.readUInt32LE(p); p += 4
        for (let i = 0; i < cnt && p + 4 <= end; i++) {
          const ilen = buf.readUInt32LE(p); p += 4
          const line = buf.toString('utf8', p, Math.min(end, p + ilen)); p += ilen
          const eq = line.indexOf('=')
          if (eq > 0) {
            const k = line.slice(0, eq).toUpperCase()
            const v = line.slice(eq + 1).trim()
            if (k === 'TITLE') out.title = v
            else if (k === 'ARTIST') out.artist = v
            else if (k === 'ALBUM') out.album = v
          }
        }
      }
    } else if (type === 6 && !out.cover && end - start >= 32) {
      let p = start + 4 // skip picture_type
      const mime = buf.toString('ascii', p + 4, p + 4 + buf.readUInt32BE(p)); p += 4 + buf.readUInt32BE(p)
      p += 4 + buf.readUInt32BE(p) // description
      p += 16 // width/height/depth/colors
      if (p + 4 <= end) {
        const dlen = buf.readUInt32BE(p); p += 4
        const img = buf.slice(p, Math.min(end, p + dlen))
        if (img.length > 8) out.cover = { mime: mime || 'image/jpeg', buffer: img }
      }
    }
    pos = end
    if (last) break
  }
  return out
}

function findAtom(buf, start, end, name) {
  let p = start
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p)
    const type = buf.toString('ascii', p + 4, p + 8)
    let head = 8
    if (size === 1) {
      if (p + 16 > end) break
      size = Number(buf.readBigUInt64BE(p + 8))
      head = 16
    } else if (size === 0) {
      size = end - p
    }
    if (size < head || p + size > end) break
    if (type === name) return { start: p + head, end: p + size }
    p += size
  }
  return null
}

function parseMp4(buf) {
  const out = {}
  const moov = findAtom(buf, 0, buf.length, 'moov')
  if (!moov) return out
  const mvhd = findAtom(buf, moov.start, moov.end, 'mvhd')
  if (mvhd && mvhd.end - mvhd.start >= 20) {
    const ver = buf[mvhd.start]
    if (ver === 0 && mvhd.end - mvhd.start >= 16) {
      const ts = buf.readUInt32BE(mvhd.start + 12)
      const dur = buf.readUInt32BE(mvhd.start + 16)
      if (ts > 0 && dur > 0) out.duration = Math.round(dur / ts)
    } else if (ver === 1 && mvhd.end - mvhd.start >= 28) {
      const ts = buf.readUInt32BE(mvhd.start + 20)
      const dur = Number(buf.readBigUInt64BE(mvhd.start + 24))
      if (ts > 0 && dur > 0) out.duration = Math.round(dur / ts)
    }
  }
  const meta = findAtom(buf, moov.start, moov.end, 'meta')
  const ilst = meta && findAtom(buf, meta.start + 4, meta.end, 'ilst')
  if (ilst) {
    let p = ilst.start
    while (p + 8 <= ilst.end) {
      let size = buf.readUInt32BE(p)
      const type = buf.toString('ascii', p + 4, p + 8)
      if (size < 8 || p + size > ilst.end) break
      if (type === '\u00a9nam' || type === '\u00a9ART' || type === '\u00a9alb') {
        const d = findAtom(buf, p + 8, p + size, 'data')
        if (d && d.end - d.start >= 8) {
          const v = buf.toString('utf8', d.start + 8, d.end).replace(/\0+$/, '').trim()
          if (v) out[type === '\u00a9nam' ? 'title' : type === '\u00a9ART' ? 'artist' : 'album'] = v
        }
      }
      p += size
    }
  }
  return out
}

function parseFilename(base, parentName) {
  const noExt = base.replace(/\.[^.]+$/, '')
  const m = noExt.match(/^\s*(.+?)\s+-\s+(.+?)\s*$/)
  if (m) return { artist: m[1].trim(), title: m[2].trim(), album: parentName }
  return { title: noExt.trim() || base, artist: '', album: parentName }
}

function readTags(absPath, ext) {
  let buf
  try {
    const st = fs.statSync(absPath)
    const readSize = Math.min(st.size, ext === '.flac' ? 512 * 1024 : 2 * 1024 * 1024)
    const fd = fs.openSync(absPath, 'r')
    try {
      buf = Buffer.alloc(readSize)
      fs.readSync(fd, buf, 0, readSize, 0)
    } finally {
      fs.closeSync(fd)
    }
  } catch (e) {
    log(`read failed ${absPath}: ${e.message}`)
    return {}
  }
  let tags = {}
  if (ext === '.mp3') tags = parseId3(buf)
  else if (ext === '.flac') tags = parseFlac(buf)
  else if (ext === '.m4a' || ext === '.mp4' || ext === '.aac') tags = parseMp4(buf)
  return tags
}

function putCover(id, cover) {
  if (!cover || !cover.buffer || cover.buffer.length > MAX_COVER_BYTES) return
  if (coverCache.has(id)) coverCache.delete(id)
  coverCache.set(id, cover)
  while (coverCache.size > MAX_COVERS) {
    coverCache.delete(coverCache.keys().next().value)
  }
}

function scanFile(absPath) {
  const ext = path.extname(absPath).toLowerCase()
  if (!AUDIO_EXT.has(ext)) return null
  let st
  try {
    st = fs.statSync(absPath)
  } catch {
    return null
  }
  const prev = metaCache.get(absPath)
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return prev.song

  const base = path.basename(absPath)
  const parentName = path.basename(path.dirname(absPath))
  const fb = parseFilename(base, parentName)
  const tags = readTags(absPath, ext)
  const id = fileId(absPath)
  const song = {
    source: 'local',
    id,
    title: tags.title || fb.title,
    artist: tags.artist || fb.artist,
    album: tags.album || fb.album,
    duration: Number(tags.duration) || 0,
    bitrate: 0,
    codec: ext.slice(1).toUpperCase(),
    library: 'local',
    file: absPath
  }
  if (tags.cover) putCover(id, tags.cover)
  metaCache.set(absPath, { mtimeMs: st.mtimeMs, size: st.size, song })
  return song
}

function walkDir(root, out, depth) {
  if (out.size >= MAX_SONGS || depth > MAX_DEPTH) return
  let entries
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch (e) {
    log(`cannot read ${root}: ${e.message}`)
    return
  }
  for (const e of entries) {
    if (out.size >= MAX_SONGS) break
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '$RECYCLE.BIN' || e.name === 'System Volume Information') continue
    const full = path.join(root, e.name)
    if (e.isDirectory()) walkDir(full, out, depth + 1)
    else if (e.isFile()) {
      const s = scanFile(full)
      if (s) out.set(s.id, s)
    }
  }
}

function rescan(rawFolders) {
  folderRoots = parseFolderConfig(rawFolders)
  localIndex = new Map()
  for (const root of folderRoots) walkDir(root, localIndex, 0)
  const live = new Set([...localIndex.values()].map((s) => s.file))
  for (const k of metaCache.keys()) if (!live.has(k)) metaCache.delete(k)
  for (const k of coverCache.keys()) if (!localIndex.has(k)) coverCache.delete(k)
  log(`local scan: ${folderRoots.length} folders, ${localIndex.size} songs`)
  return { count: localIndex.size, folders: folderRoots }
}

function configure(rawFolders) {
  loadPlaylists()
  const r = rescan(rawFolders)
  if (r.count > 0 && !server) startServer()
  return r
}

function localSongs() {
  return [...localIndex.values()].map((s) => Object.assign({}, s))
}

function findLocal(song) {
  if (!song) return null
  if (song.file && localIndex.has(song.id)) {
    const s = localIndex.get(song.id)
    if (s.file === song.file) return s
  }
  return localIndex.get(song.id) || null
}

function startServer() {
  if (server) return
  serverToken = crypto.randomBytes(16).toString('hex')
  server = http.createServer((req, res) => {
    let u
    try {
      u = new URL(req.url, 'http://127.0.0.1')
    } catch {
      res.writeHead(400); res.end(); return
    }
    if (u.searchParams.get('t') !== serverToken) {
      res.writeHead(403); res.end(); return
    }
    const mm = u.pathname.match(/^\/(track|cover)\/([a-zA-Z0-9_]+)$/)
    if (!mm) {
      res.writeHead(404); res.end(); return
    }
    const song = localIndex.get(mm[2])
    if (!song) {
      res.writeHead(404); res.end(); return
    }
    const safe = folderRoots.some((root) => {
      const r = path.resolve(root)
      const f = path.resolve(song.file)
      return f === r || f.startsWith(r + path.sep)
    })
    if (!safe) {
      res.writeHead(403); res.end(); return
    }
    if (mm[1] === 'cover') {
      const c = coverCache.get(song.id)
      if (!c) { res.writeHead(404); res.end(); return }
      res.writeHead(200, {
        'Content-Type': c.mime || 'image/jpeg',
        'Content-Length': c.buffer.length,
        'Cache-Control': 'private, max-age=600'
      })
      res.end(c.buffer)
      return
    }
    let st
    try {
      st = fs.statSync(song.file)
    } catch {
      res.writeHead(404); res.end(); return
    }
    const size = st.size
    const mime = MIME[path.extname(song.file).toLowerCase()] || 'application/octet-stream'
    const headers = {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    }
    const range = req.headers.range
    if (range) {
      const rm = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
      if (!rm) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return
      }
      let start = rm[1] ? Number(rm[1]) : 0
      let end = rm[2] ? Number(rm[2]) : size - 1
      if (!rm[1] && rm[2]) {
        start = Math.max(0, size - Number(rm[2]))
        end = size - 1
      }
      if (start >= size || end >= size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`
      headers['Content-Length'] = end - start + 1
      res.writeHead(206, headers)
      fs.createReadStream(song.file, { start, end }).pipe(res)
    } else {
      headers['Content-Length'] = size
      res.writeHead(200, headers)
      fs.createReadStream(song.file).pipe(res)
    }
  })
  server.on('error', (e) => log(`local http server error: ${e.message}`))
  server.listen(0, '127.0.0.1', () => {
    serverPort = server.address().port
    log(`local stream server on 127.0.0.1:${serverPort}`)
  })
}

function localStreamUrl(song) {
  const s = findLocal(song)
  if (!s) throw new Error('Local song not found')
  if (!server) startServer()
  return `http://127.0.0.1:${serverPort}/track/${encodeURIComponent(s.id)}?t=${serverToken}`
}

function localCoverUrl(song) {
  const s = findLocal(song)
  if (!s || !coverCache.has(s.id)) return ''
  return `http://127.0.0.1:${serverPort}/cover/${encodeURIComponent(s.id)}?t=${serverToken}`
}

function customList() {
  return customPlaylists.map((p) => ({
    id: p.id, name: p.name, source: 'custom', library: 'custom',
    count: (p.songs || []).length, updatedAt: p.updatedAt || 0
  }))
}

function customSongs(id) {
  const p = customPlaylists.find((x) => x.id === id)
  if (!p) return null
  return (p.songs || []).map((s) => Object.assign({ source: s.source || 'nas' }, s))
}

function customCreate(name) {
  const n = String(name || '').trim()
  if (!n) throw new Error('Playlist name is required')
  if (customPlaylists.some((p) => p.name === n)) throw new Error('Playlist already exists')
  const p = { id: uid('pl'), name: n, createdAt: Date.now(), updatedAt: Date.now(), songs: [] }
  customPlaylists.unshift(p)
  savePlaylists()
  return { id: p.id, name: p.name, source: 'custom', library: 'custom', count: 0 }
}

function customRename(id, name) {
  const n = String(name || '').trim()
  if (!n) throw new Error('Playlist name is required')
  const p = customPlaylists.find((x) => x.id === id)
  if (!p) throw new Error('Playlist not found')
  p.name = n
  p.updatedAt = Date.now()
  savePlaylists()
  return { id: p.id, name: p.name }
}

function customDelete(id) {
  const before = customPlaylists.length
  customPlaylists = customPlaylists.filter((x) => x.id !== id)
  if (customPlaylists.length === before) throw new Error('Playlist not found')
  savePlaylists()
  return { ok: true }
}

function cleanSong(s) {
  if (!s || !s.id) throw new Error('Song is required')
  const source = s.source === 'local' ? 'local' : 'nas'
  return {
    source,
    id: String(s.id),
    title: String(s.title || '未知曲目'),
    artist: String(s.artist || ''),
    album: String(s.album || ''),
    duration: Number(s.duration) || 0,
    bitrate: Number(s.bitrate) || 0,
    codec: String(s.codec || ''),
    library: source === 'local' ? 'local' : (s.library === 'personal' ? 'personal' : 'shared')
  }
}

function customAdd(id, songs) {
  const p = customPlaylists.find((x) => x.id === id)
  if (!p) throw new Error('Playlist not found')
  const arr = Array.isArray(songs) ? songs : [songs]
  let added = 0
  for (const raw of arr) {
    const s = cleanSong(raw)
    if (p.songs.some((x) => x.source === s.source && x.id === s.id)) continue
    p.songs.push(s)
    added++
  }
  p.updatedAt = Date.now()
  savePlaylists()
  return { id: p.id, added, count: p.songs.length }
}

function customRemove(id, song) {
  const p = customPlaylists.find((x) => x.id === id)
  if (!p) throw new Error('Playlist not found')
  const before = p.songs.length
  if (song && typeof song.index === 'number') {
    p.songs.splice(song.index, 1)
  } else if (song && song.id) {
    const source = song.source === 'local' ? 'local' : 'nas'
    p.songs = p.songs.filter((x) => !(x.source === source && x.id === String(song.id)))
  } else {
    throw new Error('Song is required')
  }
  p.updatedAt = Date.now()
  savePlaylists()
  return { id: p.id, removed: before - p.songs.length, count: p.songs.length }
}

function shutdown() {
  if (server) {
    try { server.close() } catch {}
    server = null
  }
}

module.exports = {
  configure, rescan, localSongs, findLocal,
  localStreamUrl, localCoverUrl,
  customList, customSongs, customCreate, customRename, customDelete, customAdd, customRemove,
  get folderRoots() { return folderRoots },
  get dataDir() { return ensureDataDir() },
  shutdown
}
