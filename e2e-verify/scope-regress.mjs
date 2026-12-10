#!/usr/bin/env node
// 回归：非归档模块在 390px 下不应用归档生产页的 158px 行高收拢
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const chrome = spawn('/usr/bin/chromium', [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=9224',
  '--user-data-dir=/workspace/e2e-verify/chrome-profile-regress',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.ready = new Promise((resolve) => this.ws.addEventListener('open', () => resolve()))
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
      }
    })
  }
  async send(method, params = {}) {
    await this.ready
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', { expression, returnByValue: true })
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description)
    return res.result.value
  }
  close() { this.ws.close() }
}

try {
  let cdp
  for (let i = 0; i < 40; i++) {
    try {
      const targets = await (await fetch('http://127.0.0.1:9224/json/list')).json()
      const page = targets.find((t) => t.type === 'page')
      if (page) { cdp = new Cdp(page.webSocketDebuggerUrl); break }
    } catch { await sleep(250) }
  }
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })

  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:5174/sample' })
  await new Promise((r) => setTimeout(r, 1200))
  const sample = await cdp.evaluate(`(() => {
    const tds = [...document.querySelectorAll('table.data-table tbody tr')].slice(0, 3)
      .flatMap((tr) => [...tr.querySelectorAll('td')])
    // 归档收拢规则若泄漏，单元格会被强制成 158px；全局自然布局下高度由内容决定
    const forced158 = tds.some((td) => Math.round(td.getBoundingClientRect().height) === 158)
    const stat = getComputedStyle(document.querySelector('.stat-row')).display
    const appHead = getComputedStyle(document.querySelector('.app-head')).display
    const shellRoute = document.querySelector('.app-shell').dataset.route
    return {
      route: shellRoute,
      forced158,
      statRowDisplay: stat,
      appHeadDisplay: appHead,
    }
  })()`)
  console.log('sample 模块窄屏:', JSON.stringify(sample))

  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:5174/archive' })
  await new Promise((r) => setTimeout(r, 1200))
  const archive = await cdp.evaluate(`(() => {
    const rows = [...document.querySelectorAll('table.data-table tbody tr')]
    const cellHeights = rows.slice(0, 3).map((tr) => Math.round(tr.querySelector('td').getBoundingClientRect().height))
    // 行间距是几何口径的真正来源
    const pitch = Math.round(rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top)
    const stat = getComputedStyle(document.querySelector('.stat-row')).display
    const appHead = getComputedStyle(document.querySelector('.app-head')).display
    const shellRoute = document.querySelector('.app-shell').dataset.route
    return {
      route: shellRoute,
      cellHeights,
      rowPitch: pitch,
      statRowDisplay: stat,
      appHeadDisplay: appHead,
    }
  })()`)
  console.log('archive 模块窄屏:', JSON.stringify(archive))

  const pass = sample.route === 'sample'
    && sample.forced158 === false
    && sample.statRowDisplay !== 'none'
    && sample.appHeadDisplay !== 'none'
    && archive.route === 'archive'
    && Math.abs(archive.rowPitch - 158) <= 1
    && archive.statRowDisplay === 'none'
    && archive.appHeadDisplay === 'none'
  console.log(pass ? 'PASS | 收拢规则只作用于归档模块' : 'FAIL | 样式作用域泄漏')
  process.exit(pass ? 0 : 1)
} finally {
  chrome.kill('SIGTERM')
}
