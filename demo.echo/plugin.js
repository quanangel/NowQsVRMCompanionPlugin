const readline = require('readline')

const rl = readline.createInterface({ input: process.stdin, terminal: false })

let config = {}
// i18n（中/英）：language 由 initialize 下发，ui.language-changed 事件活刷新
let LANG = 'zh'
const m = (zh, en) => (LANG === 'en' ? en : zh)

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

function log(msg) {
  process.stderr.write(`[demo.echo] ${msg}\n`)
}

rl.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (!msg || typeof msg.id !== 'number') return

  if (msg.method === 'initialize') {
    config = (msg.params && msg.params.config) || {}
    LANG = msg.params && msg.params.language === 'en' ? 'en' : 'zh'
    send({ id: msg.id, result: { ok: true } })
    return
  }

  if (msg.method === 'command.invoke') {
    const name = msg.params && msg.params.name
    const text = (msg.params && msg.params.args && msg.params.args.text) || ''
    const prefix = config.prefix || m('回声', 'Echo')
    const sep = m('：', ': ')
    if (name === 'echo') {
      send({ id: msg.id, result: { text: text ? `${prefix}${sep}${text}` : `${prefix}${sep}${m('你什么都没说', 'You said nothing')}`, speak: false } })
      return
    }
    if (name === 'time') {
      send({ id: msg.id, result: { text: m('现在时间：', 'Current time: ') + new Date().toLocaleString(LANG === 'en' ? 'en-US' : 'zh-CN'), speak: false } })
      return
    }
    send({ id: msg.id, error: m(`未知命令：${name}`, `Unknown command: ${name}`) })
    return
  }

  if (msg.method === 'event') {
    const eventName = msg.params && msg.params.name
    const payload = (msg.params && msg.params.payload) || {}
    if (eventName === 'ui.language-changed') {
      LANG = payload.language === 'en' ? 'en' : 'zh'
      send({ id: msg.id, result: { ok: true } })
      return
    }
    if (eventName === 'chat.before_send' && typeof payload.text === 'string') {
      log(`before_send: ${payload.text}`)
      send({ id: msg.id, result: { text: `${payload.text}${m(' ［插件］', ' [plugin]')}` } })
      return
    }
    log(`event: ${eventName}`)
    send({ id: msg.id, result: { ok: true } })
    return
  }

  send({ id: msg.id, error: m(`未知方法：${msg.method}`, `Unknown method: ${msg.method}`) })
})

process.on('SIGTERM', () => process.exit(0))
process.on('disconnect', () => process.exit(0))