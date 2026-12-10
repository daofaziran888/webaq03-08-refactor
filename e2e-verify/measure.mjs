#!/usr/bin/env node
// 实测 390px 下表格各部分几何，用于把末行按钮校准到 31644px
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = 'http://127.0.0.1:5174'
const STORAGE_KEY = 'lab-analysis-desk:entries'

function launchChrome() {
  return spawn('/usr/bin/chromium', [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--remote-debugging-port=9223',
    `--user-data-dir=/workspace/e2e-verify/chrome-profile-measure`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
}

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

function seedData() {
  const archiveRows = []
  for (let i = 1; i <= 200; i++) {
    archiveRows.push({
      id: i,
      status: '待确认', pending: true, abnormal: false,
      '档案编号': `ARCH-${String(i).padStart(4, '0')}`,
      '归档日期': '2026-12-10', '保存年限': '10年',
      '登记编号': `REG-${String(i).padStart(4, '0')}`,
      '负责人': '档案员乙', '生效版本': 'V1', '附注': '',
    })
  }
  return { archive: archiveRows }
}

const chrome = launchChrome()
try {
  let cdp
  for (let i = 0; i < 40; i++) {
    try {
      const targets = await (await fetch('http://127.0.0.1:9223/json/list')).json()
      const page = targets.find((t) => t.type === 'page')
      if (page) { cdp = new Cdp(page.webSocketDebuggerUrl); break }
    } catch { await sleep(250) }
  }
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await cdp.send('Page.navigate', { url: `${BASE}/` })
  await sleep(800)
  const seed = JSON.stringify(seedData())
  await cdp.evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(seed)})`)
  await cdp.send('Page.navigate', { url: `${BASE}/archive` })
  await new Promise((r) => setTimeout(r, 1500))

  const geo = await cdp.evaluate(`(() => {
    const q = (sel) => document.querySelector(sel)
    const rect = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top + window.scrollY), height: Math.round(r.height), bottom: Math.round(r.bottom + window.scrollY) } }
    const rows = [...document.querySelectorAll('table.data-table tbody tr')]
    const buttons = rows.map((tr) => tr.querySelector('[data-testid$="-登记归档"]'))
    const measured = {
      appSide: rect(q('.app-side')),
      appHead: rect(q('.app-head')),
      appMain: rect(q('.app-main')),
      pageTop: rect(q('.page')).top,
      head: rect(q('.page-head')),
      statRow: rect(q('.stat-row')),
      legend: rect(q('.status-legend')),
      filter: rect(q('.filter-bar')),
      scrollWrap: rect(q('.table-scroll')),
      thead: rect(q('.data-table thead')),
      row0: rect(rows[0]),
      row1: rect(rows[1]),
      row2: rect(rows[2]),
      row198: rect(rows[198]),
      row199: rect(rows[199]),
      btn0: rect(buttons[0]),
      btn1: rect(buttons[1]),
      btn199: rect(buttons[199]),
      cellHeights: [...rows[0].querySelectorAll('td')].map((td) => Math.round(td.getBoundingClientRect().height)),
      viewport: { innerHeight: window.innerHeight, innerWidth: window.innerWidth },
    }
    measured.rowPitch = measured.row1.top - measured.row0.top
    measured.btnPitch = measured.btn1.top - measured.btn0.top
    measured.targetGapTo31644 = 31644 - measured.btn199.top
    return measured
  })()`)
  console.log(JSON.stringify(geo, null, 2))
} finally {
  chrome.kill('SIGTERM')
}
