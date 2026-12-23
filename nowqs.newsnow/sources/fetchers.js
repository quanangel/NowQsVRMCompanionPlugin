'use strict'

// 移植自 newsnext/newsnow (MIT, © ourongxing) 的 server/sources/*.ts，改为零依赖 CommonJS。
const crypto = require('node:crypto')
const H = require('./http')

const fmtNum = (n) => (Number(n) >= 10000 ? `${Math.floor(Number(n) / 10000)}w+` : String(n || 0))
const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)
  return m ? H.decodeEntities(m[1]) : ''
}
const findLink = (block, cls) => {
  const re = new RegExp(`<a\\b[^>]*class=["'][^"']*${cls}[^"']*["'][^>]*>([\\s\\S]*?)<\\/a>`, 'i')
  const m = re.exec(block)
  if (!m) return null
  const open = m[0].slice(0, m[0].indexOf('>') + 1)
  return { href: attr(open, 'href'), title: H.stripTags(m[1]) }
}
const findText = (block, cls) => {
  const re = new RegExp(`<[^>]*class=["'][^"']*${cls}[^"']*["'][^>]*>([\\s\\S]*?)<\\/[^>]+>`, 'i')
  const m = re.exec(block)
  return m ? H.stripTags(m[1]) : ''
}

const v2ex = async () => {
  const feeds = await Promise.all(['create', 'ideas', 'programmer', 'share'].map((k) => H.fetchJson(`https://www.v2ex.com/feed/${k}.json`)))
  return feeds.flatMap((f) => f.items || []).map((i) => ({
    id: i.id,
    title: i.title,
    url: i.url,
    extra: { date: i.date_modified || i.date_published },
  })).sort((a, b) => String(b.extra.date).localeCompare(String(a.extra.date)))
}

const zhihu = async () => {
  const res = await H.fetchJson('https://www.zhihu.com/api/v3/feed/topstory/hot-list-web?limit=20&desktop=true')
  return (res.data || []).map((k) => {
    const t = k.target || {}
    const url = (t.link && t.link.url) || ''
    return {
      id: url.match(/(\d+)$/)?.[1] || url,
      title: (t.title_area && t.title_area.text) || '',
      url,
      extra: {
        info: (t.metrics_area && t.metrics_area.text) || '',
        hover: (t.excerpt_area && t.excerpt_area.text) || '',
      },
    }
  }).filter((i) => i.title && i.url)
}

const weibo = async () => {
  const url = 'https://s.weibo.com/top/summary?cate=realtimehot'
  const html = await H.fetchText(url, {
    headers: {
      'User-Agent': H.UA,
      Referer: url,
      Cookie: 'SUB=_2AkMWIuNSf8NxqwJRmP8dy2rhaoV2ygrEieKgfhKJJRMxHRl-yT9jqk86tRB6PaLNvQZR6zYUcYVT1zSjoSreQHidcUq7',
    },
  })
  const flags = { 新: '新', 热: '热', 爆: '爆' }
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1])
  const out = []
  for (const row of rows) {
    const td = /<td\b[^>]*class=["'][^"']*td-02[^"']*["'][^>]*>([\s\S]*?)<\/td>/i.exec(row)
    if (!td) continue
    const a = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(td[1])
    if (!a) continue
    const title = H.stripTags(a[2])
    if (!title || a[1].includes('javascript:void(0)')) continue
    const flag = findText(row, 'td-03')
    out.push({
      id: title,
      title,
      url: a[1].startsWith('http') ? a[1] : `https://s.weibo.com${a[1]}`,
      extra: flags[flag] ? { badge: flags[flag] } : undefined,
    })
  }
  return out
}

const ithome = async () => {
  const html = await H.fetchText('https://www.ithome.com/list/')
  const items = [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => m[1])
  const out = []
  for (const block of items) {
    const link = findLink(block, 't')
    if (!link || !link.title || !link.href) continue
    if (link.href.includes('lapin') || /神券|优惠|补贴|京东/.test(link.title)) continue
    const date = findText(block, '')
    const timeMatch = /<i\b[^>]*>([\s\S]*?)<\/i>/i.exec(block)
    out.push({
      id: link.href,
      title: link.title,
      url: link.href.startsWith('http') ? link.href : `https://www.ithome.com${link.href}`,
      pubDate: H.parseRelativeDate(timeMatch ? H.stripTags(timeMatch[1]) : date),
    })
  }
  return out.sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0))
}

const thepaper = async () => {
  const res = await H.fetchJson('https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar')
  return ((res.data && res.data.hotNews) || []).map((k) => ({
    id: k.contId,
    title: k.name,
    url: `https://www.thepaper.cn/newsDetail_forward_${k.contId}`,
    mobileUrl: `https://m.thepaper.cn/newsDetail_forward_${k.contId}`,
  })).filter((i) => i.title)
}

const zaobao = async () => {
  const buf = await H.fetchBuffer('https://www.zaochenbao.com/realtime/')
  const html = H.decodeGBK(buf)
  const base = 'https://www.zaochenbao.com'
  const out = []
  for (const m of html.matchAll(/<a\b[^>]*class=["'][^"']*item[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const open = m[0].slice(0, m[0].indexOf('>') + 1)
    const href = attr(open, 'href')
    const title = findText(m[1], 'eps')
    const date = findText(m[1], 'pdt10').replace(/-\s/g, ' ')
    if (href && title) out.push({
      id: href,
      title,
      url: href.startsWith('http') ? href : base + href,
      pubDate: H.parseRelativeDate(date),
    })
  }
  return out.sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0))
}

const github = async () => {
  const html = await H.fetchText('https://github.com/trending?spoken_language_code=')
  const out = []
  for (const m of html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)) {
    const block = m[1]
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(block)
    if (!h2) continue
    const a = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(h2[1])
    if (!a) continue
    const star = /href=["'][^"']*stargazers[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(block)
    const desc = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block)
    out.push({
      id: a[1],
      title: H.stripTags(a[2]),
      url: `https://github.com${a[1]}`,
      extra: {
        info: star ? `✰ ${H.stripTags(star[1])}` : '',
        hover: desc ? H.stripTags(desc[1]).slice(0, 300) : '',
      },
    })
  }
  return out
}

const hackernews = async () => {
  const items = H.parseRSS(await H.fetchText('https://hnrss.org/frontpage?count=30'))
  return items.map((i) => {
    const desc = (i.extra && i.extra.hover) || ''
    const points = /Points:\s*(\d+)/.exec(desc)?.[1]
    return Object.assign({}, i, points ? { extra: Object.assign({}, i.extra, { info: `${points} points` }) } : {})
  })
}

const wscnBase = 'https://api-one-wscn.awtmt.com/apiv1/content'
const wscnLive = async () => {
  const res = await H.fetchJson(`${wscnBase}/lives?channel=global-channel&limit=30`)
  return ((res.data && res.data.items) || []).map((k) => ({
    id: k.id,
    title: k.title || k.content_text,
    url: k.uri,
    extra: { date: k.display_time ? k.display_time * 1000 : undefined },
  })).filter((i) => i.title)
}
const wscnNews = async () => {
  const res = await H.fetchJson(`${wscnBase}/information-flow?channel=global-channel&accept=article&limit=30`)
  return ((res.data && res.data.items) || [])
    .filter((k) => k.resource_type !== 'theme' && k.resource_type !== 'ad' && k.resource && k.resource.type !== 'live' && k.resource.uri)
    .map(({ resource: k }) => ({
      id: k.id,
      title: k.title || k.content_short,
      url: k.uri,
      extra: { date: k.display_time ? k.display_time * 1000 : undefined },
    })).filter((i) => i.title)
}
const wscnHot = async () => {
  const res = await H.fetchJson(`${wscnBase}/articles/hot?period=all`)
  return ((res.data && res.data.day_items) || []).map((k) => ({
    id: k.id,
    title: k.title,
    url: k.uri,
  })).filter((i) => i.title)
}

const formatBili = (v) => ({
  id: v.bvid,
  title: v.title,
  url: `https://www.bilibili.com/video/${v.bvid}`,
  pubDate: v.pubdate ? v.pubdate * 1000 : undefined,
  extra: {
    info: `${v.owner && v.owner.name ? v.owner.name : ''} · ${fmtNum(v.stat && v.stat.view)}观看 · ${fmtNum(v.stat && v.stat.like)}点赞`,
    hover: v.desc || '',
  },
})
const biliHotSearch = async () => {
  const res = await H.fetchJson('https://s.search.bilibili.com/main/hotword?limit=30')
  return (res.list || []).map((k) => ({
    id: k.keyword,
    title: k.show_name,
    url: `https://search.bilibili.com/all?keyword=${encodeURIComponent(k.keyword)}`,
    extra: k.icon ? { badge: k.icon } : undefined,
  })).filter((i) => i.title)
}
const biliPopular = async () => {
  const res = await H.fetchJson('https://api.bilibili.com/x/web-interface/popular')
  return ((res.data && res.data.list) || []).map(formatBili)
}
const biliRanking = async () => {
  const res = await H.fetchJson('https://api.bilibili.com/x/web-interface/ranking/v2')
  return ((res.data && res.data.list) || []).map(formatBili)
}

const krQuick = async () => {
  const base = 'https://www.36kr.com'
  const html = await H.fetchText(`${base}/newsflashes`)
  const chunks = html.split(/class=["'][^"']*newsflash-item[^"']*["']/).slice(1)
  const out = []
  for (const chunk of chunks.slice(0, 40)) {
    const link = findLink(chunk, 'item-title')
    if (!link || !link.title || !link.href) continue
    const tm = /class=["'][^"']*time[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i.exec(chunk)
    out.push({
      id: link.href,
      title: link.title,
      url: link.href.startsWith('http') ? link.href : base + link.href,
      extra: { date: H.parseRelativeDate(tm ? H.stripTags(tm[1]) : '') },
    })
  }
  return out
}

const clsTelegraph = async () => {
  const params = new URLSearchParams({
    appName: 'CailianpressWeb', os: 'web', sv: '7.7.5',
    last_time: String(Math.floor(Date.now() / 1000)), refresh_type: '1', rn: '30',
  })
  params.sort()
  const sha1 = crypto.createHash('sha1').update(params.toString()).digest('hex')
  params.append('sign', crypto.createHash('md5').update(sha1).digest('hex'))
  const url = `https://www.cls.cn/v1/roll/get_roll_list?${params.toString()}`
  const res = await H.fetchJson(url, { headers: { Referer: 'https://www.cls.cn/telegraph' } })
  return (((res.data || {}).roll_data) || []).filter((k) => !k.is_ad).map((k) => ({
    id: k.id,
    title: k.title || k.brief,
    url: `https://www.cls.cn/detail/${k.id}`,
    mobileUrl: k.shareurl,
    pubDate: k.ctime ? k.ctime * 1000 : undefined,
  })).filter((i) => i.title)
}

const FETCHERS = {
  'v2ex': v2ex,
  'v2ex-share': v2ex,
  'zhihu': zhihu,
  'weibo': weibo,
  'ithome': ithome,
  'thepaper': thepaper,
  'zaobao': zaobao,
  'github': github,
  'github-trending-today': github,
  'hackernews': hackernews,
  'wallstreetcn': wscnLive,
  'wallstreetcn-quick': wscnLive,
  'wallstreetcn-news': wscnNews,
  'wallstreetcn-hot': wscnHot,
  'bilibili': biliHotSearch,
  'bilibili-hot-search': biliHotSearch,
  'bilibili-hot-video': biliPopular,
  'bilibili-ranking': biliRanking,
  '36kr': krQuick,
  '36kr-quick': krQuick,
  'cls': clsTelegraph,
  'cls-telegraph': clsTelegraph,
}

module.exports = { FETCHERS, hasFetcher: (id) => typeof FETCHERS[id] === 'function' }
