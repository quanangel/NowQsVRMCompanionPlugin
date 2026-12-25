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
  // 优先使用联合早报官网实时中国版块（当前网络可达），失败时回退旧站 zaochenbao
  try {
    const html = await H.fetchText('https://www.zaobao.com.sg/realtime/china', {
      headers: { 'User-Agent': H.UA, Referer: 'https://www.zaobao.com.sg/' },
    })
    const re = /<a\b[^>]*href=["'](\/news\/[^"']*story[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi
    const out = []
    const seen = new Set()
    let m
    while ((m = re.exec(html))) {
      const href = m[1]
      const title = H.stripTags(m[2])
      if (!title || title.length < 4 || seen.has(href)) continue
      seen.add(href)
      const dm = /story(\d{4})(\d{2})(\d{2})-/.exec(href)
      const ts = dm ? new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), 12).getTime() : undefined
      out.push({
        id: href,
        title,
        url: `https://www.zaobao.com.sg${href}`,
        pubDate: ts,
        extra: ts ? { date: ts } : undefined,
      })
    }
    if (out.length) return out
  } catch {}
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

// ---- 以下为其余数据源的直连抓取器（移植自同一份 newsnow 源定义） ----
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex')
const sha1 = (s) => crypto.createHash('sha1').update(String(s)).digest('hex')

function toTs(v) {
  if (v == null || v === '') return undefined
  if (typeof v === 'number') return v < 1e12 ? Math.round(v * 1000) : Math.round(v)
  const s = String(v).trim()
  if (/^\d+$/.test(s)) { const n = Number(s); return n < 1e12 ? n * 1000 : n }
  let t = Date.parse(s)
  if (!Number.isFinite(t)) t = Date.parse(s.replace(' ', 'T') + '+08:00')
  if (!Number.isFinite(t)) t = Date.parse(s.replace(/-/g, '/'))
  return Number.isFinite(t) ? t : undefined
}

const rssFeed = async (url, opts = {}) => {
  const items = H.parseRSS(await H.fetchText(url, opts, 9000))
  if (!items.length) throw new Error('Empty RSS feed')
  return items
}

async function cookieHeader(url, opts = {}) {
  try {
    const res = await H.fetchRaw(url, opts, 8000)
    const h = res.headers
    let list = []
    if (h && typeof h.getSetCookie === 'function') list = h.getSetCookie()
    if (!list.length && h && h.get) {
      const one = h.get('set-cookie')
      if (one) list = one.split(/,(?=\s*[^;=]+=)/)
    }
    return list.map((c) => String(c).split(';')[0].trim()).filter(Boolean).join('; ')
  } catch {
    return ''
  }
}

const kaopu = () => rssFeed('https://kaopunews.com/feed.xml')
const solidot = () => rssFeed('https://www.solidot.org/index.rss')
const aihot = () => rssFeed('https://aihot.news/feed/all.xml?aihot_actor=8d0ffb92-7f76-45e4-9d1b-8341f0eabf0c')
const producthunt = () => rssFeed('https://www.producthunt.com/feed')
const freebuf = () => rssFeed('https://www.freebuf.com/feed')
const chongbuluoLatest = () => rssFeed('https://www.chongbuluo.com/forum.php?mod=rss&view=newthread')

const juejin = async () => {
  const res = await H.fetchJson('https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot&spider=0')
  return (res.data || []).map((k) => {
    const c = k.content || {}
    return { id: c.content_id, title: c.title, url: `https://juejin.cn/post/${c.content_id}` }
  }).filter((i) => i.title && i.id)
}

const tieba = async () => {
  const res = await H.fetchJson('https://tieba.baidu.com/hottopic/browse/topicList')
  const list = (res.data && res.data.bang_topic && res.data.bang_topic.topic_list) || []
  return list.map((k) => ({ id: k.topic_id, title: k.topic_name, url: k.topic_url })).filter((i) => i.title && i.url)
}

const sspai = async () => {
  const url = `https://sspai.com/api/v1/article/tag/page/get?limit=30&offset=0&created_at=${Date.now()}&tag=${encodeURIComponent('热门文章')}&released=false`
  const res = await H.fetchJson(url)
  return (res.data || []).map((k) => ({ id: k.id, title: k.title, url: `https://sspai.com/post/${k.id}` })).filter((i) => i.title)
}

const toutiao = async () => {
  const res = await H.fetchJson('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc', { headers: { Referer: 'https://www.toutiao.com/' } })
  return (res.data || []).map((k) => ({ id: k.ClusterIdStr, title: k.Title, url: `https://www.toutiao.com/trending/${k.ClusterIdStr}/` })).filter((i) => i.title && i.url)
}

const cankaoxiaoxi = async () => {
  const chans = ['zhongguo', 'guandian', 'gj']
  const res = await Promise.all(chans.map((k) => H.fetchJson(`http://china.cankaoxiaoxi.com/json/channel/${k}/list.json`)))
  return res.flatMap((r) => r.list || []).map((k) => {
    const d = k.data || {}
    const t = toTs(d.publishTime)
    return { id: d.id, title: d.title, url: d.url, pubDate: t, extra: t ? { date: t } : undefined }
  }).filter((i) => i.title && i.url).sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0))
}

const baidu = async () => {
  const html = await H.fetchText('https://top.baidu.com/board?tab=realtime')
  const m = /<!--s-data:([\s\S]*?)-->/.exec(html)
  if (!m) throw new Error('Baidu s-data missing')
  const data = JSON.parse(m[1])
  const content = (((data.data || {}).cards || [])[0] || {}).content || []
  return content.filter((k) => !k.isTop).map((k) => ({
    id: k.rawUrl, title: k.word, url: k.rawUrl,
    extra: k.desc ? { hover: H.stripTags(k.desc) } : undefined,
  })).filter((i) => i.title && i.url)
}

const ifeng = async () => {
  const html = await H.fetchText('https://www.ifeng.com/')
  const m = /var\s+allData\s*=\s*(\{[\s\S]*?\});/.exec(html)
  if (!m) throw new Error('ifeng allData missing')
  const data = JSON.parse(m[1])
  return (data.hotNews1 || []).map((k) => ({
    id: k.url, title: k.title, url: k.url,
    extra: k.newsTime ? { date: toTs(k.newsTime) } : undefined,
  })).filter((i) => i.title && i.url)
}

const douyin = async () => {
  const cookie = await cookieHeader('https://login.douyin.com/')
  const res = await H.fetchJson('https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1', {
    headers: Object.assign({ Referer: 'https://www.douyin.com/' }, cookie ? { Cookie: cookie } : {}),
  })
  const list = (res.data && res.data.word_list) || []
  return list.map((k) => ({ id: k.sentence_id, title: k.word, url: `https://www.douyin.com/hot/${k.sentence_id}` })).filter((i) => i.title)
}

const nowcoder = async () => {
  const url = `https://gw-c.nowcoder.com/api/sparta/hot-search/top-hot-pc?size=20&_=${Date.now()}&t=`
  const res = await H.fetchJson(url)
  return ((res.data && res.data.result) || []).map((k) => {
    let u = ''
    let id = k.id
    if (k.type === 74) { u = `https://www.nowcoder.com/feed/main/detail/${k.uuid}`; id = k.uuid }
    else if (k.type === 0) { u = `https://www.nowcoder.com/discuss/${k.id}` }
    return { id: String(id || k.uuid || ''), title: k.title, url: u }
  }).filter((i) => i.title && i.url)
}

const dongqiudi = async () => {
  const res = await H.fetchJson('https://api.dongqiudi.com/app/tabs/web/1.json')
  return (res.articles || []).map((item) => {
    const d = toTs(item.created_at)
    return {
      id: item.id, title: item.title,
      url: item.share || item.url || `https://www.dongqiudi.com/article/${item.id}`,
      pubDate: d,
      extra: Object.assign({}, item.category ? { info: item.category } : {}, d ? { date: d } : {}),
    }
  }).filter((i) => i.title && i.url).sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0))
}

const xueqiuHotStock = async () => {
  const cookie = await cookieHeader('https://xueqiu.com/hq')
  const res = await H.fetchJson('https://stock.xueqiu.com/v5/stock/hot_stock/list.json?size=30&_type=10&type=10', {
    headers: Object.assign({ Referer: 'https://xueqiu.com/hq' }, cookie ? { Cookie: cookie } : {}),
  })
  const items = (res.data && res.data.items) || []
  return items.filter((k) => !k.ad).map((k) => ({
    id: k.code, title: k.name, url: `https://xueqiu.com/s/${k.code}`,
    extra: { info: `${k.percent}% ${k.exchange}` },
  })).filter((i) => i.title)
}

const sputniknewscn = async () => {
  const html = await H.fetchText('https://sputniknews.cn/services/widget/lenta/')
  const re = /<div[^>]*class=["'][^"']*lenta__item(?:\s|["'])[^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>[\s\S]*?data-unixtime=["'](\d+)["'][\s\S]*?class=["'][^"']*lenta__item-text[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi
  const out = []
  const seen = new Set()
  let m
  while ((m = re.exec(html))) {
    const href = m[1]
    const title = H.stripTags(m[3])
    if (!title || !href || seen.has(href)) continue
    seen.add(href)
    out.push({
      id: href, title,
      url: href.startsWith('http') ? href : `https://sputniknews.cn${href}`,
      extra: { date: Number(m[2]) * 1000 },
    })
  }
  return out
}

const chongbuluoHot = async () => {
  const base = 'https://www.chongbuluo.com/'
  const html = await H.fetchText(`${base}forum.php?mod=guide&view=hot`)
  const chunks = html.split(/class=["'][^"']*bmw[^"']*["']/).slice(1)
  const out = []
  const seen = new Set()
  for (const chunk of chunks) {
    for (const tr of chunk.split(/<tr\b[^>]*>/i).slice(1)) {
      const a = /class=["'][^"']*xst[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(tr)
        || /<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*xst[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(tr)
      if (!a) continue
      const title = H.stripTags(a[2])
      const href = a[1]
      if (!title || !href) continue
      const url = href.startsWith('http') ? href : base + href.replace(/^\.?\//, '')
      if (seen.has(url)) continue
      seen.add(url)
      out.push({ id: url, title, url, extra: { hover: title } })
    }
  }
  return out
}

const hupu = async () => {
  const html = await H.fetchText('https://bbs.hupu.com/topic-daily-hot')
  const re = /<li class="bbs-sl-web-post-body">[\s\S]*?<a href="(\/[^"]+?\.html)"[^>]*?class="p-title"[^>]*>([^<]+)<\/a>/g
  const out = []
  let m
  while ((m = re.exec(html))) {
    const url = `https://bbs.hupu.com${m[1]}`
    const title = H.stripTags(m[2])
    if (title) out.push({ id: m[1], title, url, mobileUrl: url })
  }
  return out
}

const steam = async () => {
  const html = await H.fetchText('https://store.steampowered.com/stats/stats/')
  const rows = html.split(/<tr\b[^>]*class=["'][^"']*player_count_row/i).slice(1)
  const out = []
  for (const row of rows) {
    const seg = row.slice(0, 1600)
    const a = /<a\b[^>]*class=["'][^"']*gameLink[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(seg)
      || /<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*gameLink[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(seg)
    const cur = /class=["'][^"']*currentServers[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(seg)
    if (!a) continue
    const title = H.stripTags(a[2])
    if (!title) continue
    const href = a[1]
    out.push({
      id: href, title,
      url: href.startsWith('http') ? href : `https://store.steampowered.com${href}`,
      pubDate: Date.now(),
      extra: cur ? { info: H.stripTags(cur[1]) } : undefined,
    })
  }
  return out
}

const gelonghui = async () => {
  const base = 'https://www.gelonghui.com'
  const html = await H.fetchText(`${base}/news/`)
  const chunks = html.split('article-content').slice(1)
  const out = []
  const seen = new Set()
  for (const chunk of chunks) {
    const seg = chunk.slice(0, 3000)
    const a = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(seg)
    if (!a) continue
    const href = a[1]
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(seg)
    const title = H.stripTags(h2 ? h2[1] : '')
    if (!title || !href || seen.has(href)) continue
    seen.add(href)
    const spans = [...seg.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)].map((m) => H.stripTags(m[1])).filter(Boolean)
    const info = spans[0] || ''
    const rel = spans.find((s) => /前$/.test(s) || /\d{1,2}:\d{2}/.test(s)) || ''
    const url = href.startsWith('http') ? href : base + href
    out.push({
      id: href, title, url,
      extra: Object.assign({}, info ? { info } : {}, rel ? { date: H.parseRelativeDate(rel) } : {}),
    })
  }
  return out
}

const douban = async () => {
  const res = await H.fetchJson('https://m.douban.com/rexxar/api/v2/subject/recent_hot/movie', {
    headers: { Referer: 'https://movie.douban.com/', Accept: 'application/json, text/plain, */*' },
  })
  return (res.items || []).map((movie) => ({
    id: movie.id, title: movie.title,
    url: `https://movie.douban.com/subject/${movie.id}`,
    extra: { info: String(movie.card_subtitle || '').split(' / ').slice(0, 3).join(' / '), hover: movie.card_subtitle || '' },
  })).filter((i) => i.title)
}

function clsSignedUrl(base, extra = {}) {
  const params = new URLSearchParams(Object.assign({ appName: 'CailianpressWeb', os: 'web', sv: '7.7.5' }, extra))
  params.sort()
  const sign = md5(sha1(params.toString()))
  return `${base}?${params.toString()}&sign=${sign}`
}

const clsDepth = async () => {
  const res = await H.fetchJson(clsSignedUrl('https://www.cls.cn/v3/depth/home/assembled/1000'), { headers: { Referer: 'https://www.cls.cn/' } })
  const list = (res.data && res.data.depth_list) || []
  return list.sort((a, b) => (b.ctime || 0) - (a.ctime || 0)).map((k) => ({
    id: k.id, title: k.title || k.brief, mobileUrl: k.shareurl,
    pubDate: k.ctime ? k.ctime * 1000 : undefined,
    url: `https://www.cls.cn/detail/${k.id}`,
  })).filter((i) => i.title)
}

const clsHot = async () => {
  const res = await H.fetchJson(clsSignedUrl('https://www.cls.cn/v2/article/hot/list'), { headers: { Referer: 'https://www.cls.cn/' } })
  return (res.data || []).map((k) => ({
    id: k.id, title: k.title || k.brief, mobileUrl: k.shareurl,
    url: `https://www.cls.cn/detail/${k.id}`,
  })).filter((i) => i.title)
}

const mktnewsFlash = async () => {
  const res = await H.fetchJson('https://api.mktnews.net/api/flash?type=0&limit=50', {
    headers: { Origin: 'https://mktnews.net', Referer: 'https://mktnews.net/' },
  })
  return (res.data || []).slice().sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime()).map((item) => {
    const d = item.data || {}
    let title = d.title || ''
    if (!title && d.content) title = d.content
    const tm = /^【([^】]*)】(.*)$/.exec(title)
    const finalTitle = tm ? (tm[1] || d.content) : title
    return {
      id: item.id, title: finalTitle,
      url: `https://mktnews.net/flashDetail.html?id=${item.id}`,
      pubDate: toTs(item.time),
      extra: Object.assign({}, item.important === 1 ? { info: 'Important' } : {}, d.content ? { hover: String(d.content).slice(0, 300) } : {}),
    }
  }).filter((i) => i.title)
}

const tencentHot = async () => {
  const res = await H.fetchJson('https://i.news.qq.com/web_backend/v2/getTagInfo?tagId=aEWqxLtdgmQ%3D', {
    headers: { Referer: 'https://news.qq.com/' },
  })
  const tabs = (res.data && res.data.tabs) || []
  const list = ((tabs[0] || {}).articleList) || []
  return list.map((n) => ({
    id: n.id, title: n.title, url: n.link_info && n.link_info.url,
    extra: n.desc ? { hover: String(n.desc).slice(0, 300) } : undefined,
  })).filter((i) => i.title && i.url)
}

const jin10 = async () => {
  const raw = await H.fetchText(`https://www.jin10.com/flash_newest.js?t=${Date.now()}`, { headers: { Referer: 'https://www.jin10.com/' } })
  const jsonStr = raw.replace(/^var\s+newest\s*=\s*/, '').replace(/;*\s*$/, '').trim()
  const data = JSON.parse(jsonStr)
  return data.filter((k) => k.data && (k.data.title || k.data.content) && !(k.channel || []).includes(5)).map((k) => {
    const text = String(k.data.title || k.data.content).replace(/<\/?b>/g, '')
    const mm = /^【([^】]*)】(.*)$/.exec(text) || []
    return {
      id: k.id, title: mm[1] || text,
      url: `https://flash.jin10.com/detail/${k.id}`,
      pubDate: toTs(k.time),
      extra: Object.assign({}, mm[2] ? { hover: mm[2] } : {}, k.important ? { info: '✰' } : {}),
    }
  }).filter((i) => i.title)
}

const iqiyiHot = async () => {
  const url = 'https://mesh.if.iqiyi.com/portal/lw/v7/channel/card/videoTab?channelName=recommend&data_source=v7_rec_sec_hot_rank_list&tempId=85&count=30&block_id=hot_ranklist&device=14a4b5ba98e790dce6dc07482447cf48&from=webapp'
  const resp = await H.fetchJson(url, { headers: { Referer: 'https://www.iqiyi.com' } })
  const data = ((((resp.items || [])[0] || {}).video || [])[0] || {}).data || []
  return data.map((item) => ({
    id: item.entity_id, title: item.title, url: item.page_url,
    pubDate: toTs(item.showDate),
    extra: Object.assign({}, item.desc ? { info: item.desc } : {}, item.description ? { hover: item.description } : {}),
  })).filter((i) => i.title && i.url)
}

const kuaishou = async () => {
  const html = await H.fetchText('https://www.kuaishou.com/?isHome=1')
  const matches = /window\.__APOLLO_STATE__\s*=\s*(\{[\s\S]+?\});/.exec(html)
  if (!matches) throw new Error('kuaishou APOLLO_STATE missing')
  const data = JSON.parse(matches[1])
  const root = data.defaultClient.ROOT_QUERY['visionHotRank({"page":"home"})']
  if (!root) throw new Error('kuaishou hot rank missing')
  const hotRankData = data.defaultClient[root.id] || {}
  return (hotRankData.items || []).filter((item) => {
    const d = data.defaultClient[item.id]
    return d && d.tagType !== '置顶'
  }).map((item) => {
    const hotSearchWord = String(item.id).replace('VisionHotRankItem:', '')
    const hotItem = data.defaultClient[item.id] || {}
    return {
      id: hotSearchWord, title: hotItem.name,
      url: `https://www.kuaishou.com/search/video?searchKey=${encodeURIComponent(hotItem.name || hotSearchWord)}`,
      extra: hotItem.iconUrl ? { icon: hotItem.iconUrl } : undefined,
    }
  }).filter((i) => i.title)
}

const fastbullExpress = async () => {
  const base = 'https://www.fastbull.com'
  const html = await H.fetchText(`${base}/cn/express-news`)
  const chunks = html.split(/class=["'][^"']*content-list[^"']*news-list[^"']*["']/i).slice(1)
  const out = []
  for (const chunk of chunks) {
    const seg = chunk.slice(0, 4000)
    const dateM = /data-date=["'](\d+)["']/i.exec(seg)
    const urlM = /data-href=["']([^"']+)["']/i.exec(seg) || /data-id=["']([^"']+)["']/i.exec(seg)
    const titleM = /class=["'][^"']*title_name[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(seg)
    if (!dateM || !urlM || !titleM) continue
    const titleText = H.stripTags(titleM[1])
    const tm = /【(.+)】/.exec(titleText)
    const title = tm && tm[1].length >= 4 ? tm[1] : titleText
    if (!title) continue
    const rawUrl = urlM[1]
    const pathname = rawUrl.startsWith('/') ? rawUrl : `/cn/fastshort/${rawUrl}`
    out.push({ id: rawUrl, title, url: base + pathname, pubDate: Number(dateM[1]) })
  }
  return out.sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0))
}

const fastbullNews = async () => {
  const base = 'https://www.fastbull.com'
  const html = await H.fetchText(`${base}/cn/news`)
  const re = /<a\b([^>]*class=["'][^"']*trending_type[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi
  const out = []
  let m
  while ((m = re.exec(html))) {
    const open = m[1]
    const hrefM = /href=["']([^"']+)["']/i.exec(open)
    const dateM = /data-date=["'](\d+)["']/i.exec(m[2]) || /data-date=["'](\d+)["']/i.exec(open)
    const titleM = /class=["'][^"']*title[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(m[2])
    if (!hrefM || !dateM || !titleM) continue
    const title = H.stripTags(titleM[1])
    if (!title) continue
    const href = hrefM[1]
    out.push({ id: href, title, url: href.startsWith('http') ? href : base + href, pubDate: Number(dateM[1]) })
  }
  return out.sort((a, b) => (b.pubDate || 0) - (a.pubDate || 0))
}

const qqvideoHot = async () => {
  const payload = {
    page_params: {
      rank_channel_id: '100113', rank_name: 'HotSearch', rank_page_size: '30',
      tab_mvl_sub_mod_id: '792ac_19e77Sub_1b2', tab_name: '热搜榜', tab_type: 'hot_rank',
      tab_vl_data_src: 'f5200deb4596bbf3', page_id: 'scms_shake', page_type: 'scms_shake',
      source_key: '', tag_id: '', tag_type: '', new_mark_label_enabled: '1',
    },
    page_context: { page_index: '1' },
    flip_info: {
      page_strategy_id: '', page_module_id: '792ac_19e77', module_strategy_id: {},
      sub_module_id: '20251106065177',
      flip_params: {
        folding_screen_show_num: '', is_mvl: '1',
        mvl_strategy_info: '{"default_strategy_id":"06755800b45b49238582a6fa1ad0f5c5","default_version":"3836","hit_page_uuid":"b5080d97dc694a5fb50eb9e7c99326ac","hit_tab_info":null,"gray_status_info":null,"bypass_to_un_exp_id":""}',
        mvl_sub_mod_id: '20251106065177', pad_post_show_num: '', pad_pro_post_show_num: '',
        pad_pro_small_hor_pic_display_num: '', pad_small_hor_pic_display_num: '',
        page_id: 'scms_shake', page_num: '0', page_type: 'scms_shake', post_show_num: '',
        shake_size: '', small_hor_pic_display_num: '', source_key: '100113',
        un_policy_id: '06755800b45b49238582a6fa1ad0f5c5', un_strategy_id: '06755800b45b49238582a6fa1ad0f5c5',
      },
      relace_children_key: [],
    },
  }
  const url = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getCard?video_appid=3000010&vversion_platform=2'
  const resp = await H.fetchJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: 'https://v.qq.com/', Origin: 'https://v.qq.com' },
    body: JSON.stringify(payload),
  }, 9000)
  const cards = ((((resp.data || {}).card || {}).children_list || {}).list || {}).cards || []
  return cards.map((item) => ({
    id: item.id, title: item.params && item.params.title,
    url: `https://v.qq.com/x/cover/${item.id}.html`,
    pubDate: toTs(item.params && item.params.publish_date),
    extra: item.params && item.params.sub_title ? { hover: item.params.sub_title } : undefined,
  })).filter((i) => i.title && i.id)
}

const krRenqi = async () => {
  const d = new Date()
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const html = await H.fetchText(`https://36kr.com/hot-list/renqi/${ymd}/1`, { headers: { 'User-Agent': H.UA, Referer: 'https://www.36kr.com/' } })
  const chunks = html.split('article-item-info').slice(1)
  const out = []
  for (const chunk of chunks) {
    const seg = chunk.slice(0, 3000)
    const a = /<a\b[^>]*class=["'][^"']*article-item-title[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(seg)
      || /<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*article-item-title[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(seg)
    if (!a) continue
    const href = a[1]
    const title = H.stripTags(a[2])
    if (!title) continue
    const descM = /class=["'][^"']*article-item-description[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(seg)
    const authorM = /class=["'][^"']*kr-flow-bar-author[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(seg)
    const hotM = /class=["'][^"']*kr-flow-bar-hot[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(seg)
    out.push({
      id: href, title,
      url: href.startsWith('http') ? href : `https://36kr.com${href}`,
      extra: {
        info: `${authorM ? H.stripTags(authorM[1]) : ''}  |  ${hotM ? H.stripTags(hotM[1]) : ''}`,
        hover: descM ? H.stripTags(descM[1]).slice(0, 300) : '',
      },
    })
  }
  return out.length ? out : krQuick()
}

function coolapkHeaders() {
  const r = [10, 6, 6, 6, 14]
  const deviceId = r.map((i) => Math.random().toString(36).substring(2, 2 + i)).join('-')
  const now = Math.round(Date.now() / 1000)
  const hexNow = `0x${now.toString(16)}`
  const s = `token://com.coolapk.market/c67ef5943784d09750dcfbb31020f0ab?${md5(String(now))}$${deviceId}&com.coolapk.market`
  const token = md5(Buffer.from(s).toString('base64')) + deviceId + hexNow
  return {
    'X-Requested-With': 'XMLHttpRequest',
    'X-App-Id': 'com.coolapk.market',
    'X-App-Token': token,
    'X-Sdk-Int': '29',
    'X-Sdk-Locale': 'zh-CN',
    'X-App-Version': '11.0',
    'X-Api-Version': '11',
    'X-App-Code': '2101202',
    'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 10; Redmi K30 5G MIUI/V12.0.3.0.QGICMXM) (#Build; Redmi; Redmi K30 5G; QKQ1.191222.002 test-keys; 10) +CoolMarket/11.0-2101202',
  }
}

const coolapk = async () => {
  const url = 'https://api.coolapk.com/v6/page/dataList?url=%2Ffeed%2FstatList%3FcacheExpires%3D300%26statType%3Dday%26sortField%3Ddetailnum%26title%3D%E4%BB%8A%E6%97%A5%E7%83%AD%E9%97%A8&title=%E4%BB%8A%E6%97%A5%E7%83%AD%E9%97%A8&subTitle=&page=1'
  const r = await H.fetchJson(url, { headers: coolapkHeaders() })
  const list = r.data || []
  if (!list.length) throw new Error('coolapk empty')
  return list.filter((k) => k.id).map((i) => ({
    id: i.id,
    title: i.editor_title || H.stripTags(String(i.message || '').replace(/<br\s*\/?>/gi, '\n')).split('\n')[0],
    url: `https://www.coolapk.com${i.url}`,
    extra: i.targetRow && i.targetRow.subTitle ? { info: i.targetRow.subTitle } : undefined,
  })).filter((i) => i.title && i.url)
}

const fetchPcbetaRSS = async (fid) => {
  const base = 'https://bbs.pcbeta.com'
  const url = `${base}/forum.php?mod=rss&fid=${fid}&auth=0`
  const jar = new Map()
  const save = (h) => {
    if (!h) return
    let list = []
    if (typeof h.getSetCookie === 'function') list = h.getSetCookie()
    if (!list.length && h.get) {
      const one = h.get('set-cookie')
      if (one) list = one.split(/,(?=\s*[^;=]+=)/)
    }
    for (const c of list) {
      const pair = String(c).split(';')[0]
      const i = pair.indexOf('=')
      if (i <= 0) continue
      const k = pair.slice(0, i).trim()
      const v = pair.slice(i + 1).trim()
      if (v) jar.set(k, v)
      else jar.delete(k)
    }
  }
  const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  const get = async () => {
    const res = await H.fetchRaw(url, { headers: cookie() ? { Cookie: cookie() } : undefined, allowError: true }, 9000)
    save(res.headers)
    return res.text()
  }
  const review = async (path, body) => {
    const res = await H.fetchRaw(`${base}${path}`, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, cookie() ? { Cookie: cookie() } : {}),
      body,
      allowError: true,
    }, 9000)
    save(res.headers)
    return res.text()
  }
  let text = await get()
  for (let i = 0; i < 2 && !text.includes('<rss'); i++) {
    if (text.includes('action=environment')) {
      await review('/__access_review', 'action=environment&platform=MacIntel&webdriver=0&headless=0&cdp=0')
    } else if (text.includes('data-challenge')) {
      const challenge = /data-challenge="([^"]+)"/.exec(text)?.[1]
      const distance = /data-distance="([^"]+)"/.exec(text)?.[1]
      if (!challenge || !distance) break
      const body = 'action=slide&distance=' + distance + '&challenge=' + encodeURIComponent(challenge)
        + '&return_to=' + encodeURIComponent(new URL(url).pathname + new URL(url).search)
        + '&client_platform=' + encodeURIComponent('MacIntel')
        + '&screen_resolution=' + encodeURIComponent('1920x1080')
        + '&webgl_vendor=' + encodeURIComponent('blocked_or_unavailable')
        + '&webgl_renderer=' + encodeURIComponent('blocked_or_unavailable')
      await review('/__session_review', body)
    } else break
    await new Promise((r) => setTimeout(r, 600))
    text = await get()
  }
  const items = H.parseRSS(text)
  if (!items.length) throw new Error('pcbeta rss empty')
  return items
}
const pcbetaWin11 = () => fetchPcbetaRSS(563)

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
  '36kr-renqi': krRenqi,
  'cls': clsTelegraph,
  'cls-telegraph': clsTelegraph,
  'cls-depth': clsDepth,
  'cls-hot': clsHot,
  'coolapk': coolapk,
  'mktnews-flash': mktnewsFlash,
  'douyin': douyin,
  'hupu': hupu,
  'dongqiudi': dongqiudi,
  'aihot': aihot,
  'tieba': tieba,
  'toutiao': toutiao,
  'sputniknewscn': sputniknewscn,
  'cankaoxiaoxi': cankaoxiaoxi,
  'pcbeta-windows11': pcbetaWin11,
  'xueqiu-hotstock': xueqiuHotStock,
  'gelonghui': gelonghui,
  'fastbull-express': fastbullExpress,
  'fastbull-news': fastbullNews,
  'solidot': solidot,
  'producthunt': producthunt,
  'kuaishou': kuaishou,
  'kaopu': kaopu,
  'jin10': jin10,
  'baidu': baidu,
  'nowcoder': nowcoder,
  'sspai': sspai,
  'juejin': juejin,
  'ifeng': ifeng,
  'chongbuluo-latest': chongbuluoLatest,
  'chongbuluo-hot': chongbuluoHot,
  'douban': douban,
  'steam': steam,
  'tencent-hot': tencentHot,
  'freebuf': freebuf,
  'qqvideo-tv-hotsearch': qqvideoHot,
  'iqiyi-hot-ranklist': iqiyiHot,
}

module.exports = { FETCHERS, hasFetcher: (id) => typeof FETCHERS[id] === 'function' }
