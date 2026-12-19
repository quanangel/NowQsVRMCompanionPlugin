const readline = require('readline')
const rl = readline.createInterface({ input: process.stdin, terminal: false })

let config = {}

// === 多语言范式 ===
// LANG 由 initialize.params.language 下发（zh/en），ui.language-changed 事件活刷新。
// m(zh, en) 取当前语言文案；开发日志（log）用英文，不随界面语言。
let LANG = 'zh'
const m = (zh, en) => (LANG === 'en' ? en : zh)

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

function log(msg) {
  process.stderr.write(`[template] ${msg}\n`)
}

rl.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (!msg || typeof msg.id !== 'number') return

  // 握手：保存配置与界面语言，返回成功
  if (msg.method === 'initialize') {
    config = (msg.params && msg.params.config) || {}
    LANG = (msg.params && msg.params.language) === 'en' ? 'en' : 'zh'
    log(`initialized, greeting=${config.greeting}, lang=${LANG}`)
    send({ id: msg.id, result: { ok: true } })
    return
  }

  // 命令调用
  if (msg.method === 'command.invoke') {
    const name = msg.params && msg.params.name
    const text = (msg.params && msg.params.args && msg.params.args.text) || ''
    const greeting = config.greeting || m('你好', 'Hello')
    const speak = config.autoSpeak === 'true'

    if (name === 'greet') {
      send({
        id: msg.id,
        result: { text: text ? `${greeting}, ${text}!` : m(`${greeting}，世界！`, `${greeting}, world!`), speak }
      })
      return
    }

    send({ id: msg.id, error: m(`未知命令：${name}`, `Unknown command: ${name}`) })
    return
  }

  // 事件
  if (msg.method === 'event') {
    const eventName = msg.params && msg.params.name
    const payload = (msg.params && msg.params.payload) || {}

    // 语言切换广播（不受 events 订阅限制）：更新 LANG，后续输出即跟随
    if (eventName === 'ui.language-changed') {
      LANG = payload.language === 'en' ? 'en' : 'zh'
      log(`language changed: ${LANG}`)
      send({ id: msg.id, result: { ok: true } })
      return
    }

    if (eventName === 'chat.before_send' && typeof payload.text === 'string') {
      // 示例：在消息前加标记（删除此段即可原样透传）
      log(`before_send: ${payload.text}`)
      send({ id: msg.id, result: { text: payload.text } })
      return
    }

    if (eventName === 'chat.reply') {
      log(`reply: ${payload.text ? payload.text.slice(0, 50) : ''}`)
    }

    if (eventName === 'app.startup') {
      log('app started')
    }

    send({ id: msg.id, result: { ok: true } })
    return
  }

  send({ id: msg.id, error: m(`未知方法：${msg.method}`, `Unknown method: ${msg.method}`) })
})

process.on('SIGTERM', () => process.exit(0))
process.on('disconnect', () => process.exit(0))
