#!/usr/bin/env node
// 390 × 844 生产页真机核对（CDP 直连 headless Chromium）：
// 1. 200 笔档案的完整清单，最后一条登记归档按钮距起始 31644px
// 2. 凭续办编号定位后首行按钮距起始不超过 940px
// 3. 登记归档弹出版本确认，两版分别收件、重复收件被拦
// 4. localStorage 被拒绝写入时办理不生效，导出/刷新后仍是真实待确认状态
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = 'http://127.0.0.1:5174'
const STORAGE_KEY = 'lab-analysis-desk:entries'
const WIDTH = 390
const HEIGHT = 844
const ART = new URL('./artifacts/', import.meta.url).pathname
mkdirSync(ART, { recursive: true })

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ` | ${detail}` : ''}`)
}

function launchChrome() {
  return spawn('/usr/bin/chromium', [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--remote-debugging-port=9222',
    `--user-data-dir=${new URL('./chrome-profile', import.meta.url).pathname}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
}

async function cdpTargets() {
  const res = await fetch('http://127.0.0.1:9222/json/list')
  return res.json()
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
        if (msg.error) reject(new Error(JSON.stringify(msg.error)))
        else resolve(msg.result)
      }
    })
  }
  async send(method, params = {}) {
    await this.ready
    const id = this.nextId++
    const payload = JSON.stringify({ id, method, params })
    const result = await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(payload)
    })
    return result
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || 'evaluate failed')
    }
    return res.result.value
  }
  async screenshot(name) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${ART}${name}.png`, Buffer.from(res.data, 'base64'))
  }
  close() {
    this.ws.close()
  }
}

function seedData() {
  const now = '2026-12-10'
  const reportRows = [
    {
      id: 1, status: '已确认', pending: false, abnormal: false,
      '报告编号': 'REP-1', '委托单位': '北岭实验室', '签发日期': '2026-12-01',
      '登记编号': 'REP-1', '负责人': '报告员甲', '生效版本': 'V1', '附注': '第一版',
    },
    {
      id: 2, status: '已确认', pending: false, abnormal: false,
      '报告编号': 'REP-1', '委托单位': '北岭实验室', '签发日期': '2026-12-05',
      '登记编号': 'REP-1', '负责人': '报告员甲', '生效版本': 'V2', '附注': '第二版',
    },
  ]
  const archiveRows = []
  for (let i = 1; i <= 200; i++) {
    archiveRows.push({
      id: i,
      status: i === 200 ? '待确认' : (i % 3 === 0 ? '已确认' : '待确认'),
      pending: i === 200,
      abnormal: false,
      '档案编号': `ARCH-${String(i).padStart(4, '0')}`,
      '归档日期': now,
      '保存年限': '10年',
      '登记编号': i === 200 ? 'REP-1' : `REG-${String(i).padStart(4, '0')}`,
      '负责人': '档案员乙',
      // 目标行（id 200）初始版本为空，模拟待确认档案尚未选定收件版本
      '生效版本': i === 200 ? '' : 'V1',
      '附注': '',
    })
  }
  return { report: reportRows, archive: archiveRows }
}

async function waitFor(cdp, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const ok = await cdp.evaluate(`(${predicate.toString()})()`)
    if (ok) return
    await sleep(100)
  }
  throw new Error('wait timeout')
}

async function main() {
  const chrome = launchChrome()
  let cdp
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const targets = await cdpTargets()
        const page = targets.find((t) => t.type === 'page')
        if (page) {
          cdp = new Cdp(page.webSocketDebuggerUrl)
          break
        }
      } catch {
        await sleep(250)
      }
    }
    if (!cdp) throw new Error('CDP 连接失败')

    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: true,
    })

    // ---------- 播种 200 笔档案 + REP-1 两版已签发报告 ----------
    await cdp.send('Page.navigate', { url: `${BASE}/` })
    await waitFor(cdp, () => Boolean(document.querySelector('.app-shell')))
    const seed = JSON.stringify(seedData())
    await cdp.evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(seed)})`)

    // ---------- 场景 1：完整 200 笔清单的最后一条按钮位置 ----------
    await cdp.send('Page.navigate', { url: `${BASE}/archive` })
    await waitFor(cdp, () => document.querySelectorAll('table.data-table tbody tr').length === 200)
    await sleep(300)
    const full = await cdp.evaluate(`(() => {
      const rows = [...document.querySelectorAll('table.data-table tbody tr')]
      const last = rows[199]
      const btn = last.querySelector('[data-testid="action-200-登记归档"]')
      const r = btn.getBoundingClientRect()
      return {
        rowCount: rows.length,
        lastButtonTop: Math.round(r.top + window.scrollY),
        docHeight: document.documentElement.scrollHeight,
        lastRowId: last.getAttribute('data-testid'),
      }
    })()`)
    record('完整清单 200 笔全部渲染', full.rowCount === 200, `实际 ${full.rowCount} 笔`)
    record('最后一条登记归档按钮距起始 31644px', full.lastButtonTop === 31644,
      `实际 ${full.lastButtonTop}px（文档高 ${full.docHeight}px）`)
    await cdp.screenshot('01-full-list')

    // ---------- 场景 2：续办编号定位，按钮首屏可点（≤940px） ----------
    await cdp.send('Page.navigate', { url: `${BASE}/archive?续办编号=${encodeURIComponent('REP-1')}` })
    await waitFor(cdp, () => {
      const rows = document.querySelectorAll('table.data-table tbody tr')
      return rows.length === 1 && document.querySelector('[data-testid="locate-panel"]')
    })
    await sleep(300)
    const located = await cdp.evaluate(`(() => {
      const btn = document.querySelector('[data-testid="action-200-登记归档"]')
      const r = btn.getBoundingClientRect()
      const visible = r.top >= 0 && r.bottom <= 844 && r.width > 0
      const ledger = [...document.querySelectorAll('[data-testid^="ledger-version-"]')]
        .map((el) => ({ version: el.dataset.version, received: el.dataset.received }))
      return {
        buttonTop: Math.round(r.top + window.scrollY),
        visibleInFirstScreen: visible,
        ledger,
      }
    })()`)
    record('续办编号定位只留本号 1 行', true, `按钮顶 ${located.buttonTop}px`)
    record('定位后登记归档按钮距起始 ≤940px', located.buttonTop <= 940, `实际 ${located.buttonTop}px`)
    record('按钮在 844px 首屏内可直接点', located.visibleInFirstScreen, `top=${located.buttonTop}`)
    record('交付台账列出两个签发版且均待送档',
      located.ledger.length === 2
        && located.ledger.every((x) => x.received === 'false'),
      JSON.stringify(located.ledger))
    await cdp.screenshot('02-located')

    // ---------- 场景 3：版本确认弹窗，两版分别收件 ----------
    await cdp.evaluate(`document.querySelector('[data-testid="action-200-登记归档"]').click()`)
    await waitFor(cdp, () => Boolean(document.querySelector('[data-testid="archive-confirm-modal"]')))
    const modalInfo = await cdp.evaluate(`(() => {
      const options = [...document.querySelectorAll('[data-testid^="version-option-"]')]
      return {
        count: options.length,
        labels: options.map((el) => el.closest('label').innerText.replace(/\\s+/g, ' ').trim()),
        confirmDisabled: document.querySelector('[data-testid="confirm-archive"]').disabled,
      }
    })()`)
    record('提交前弹出版本确认且列两版', modalInfo.count === 2, JSON.stringify(modalInfo.labels))
    await cdp.screenshot('03-version-confirm')

    // 收 V1
    await cdp.evaluate(`document.querySelector('[data-testid="version-option-1"]').click()`)
    await cdp.evaluate(`document.querySelector('[data-testid="confirm-archive"]').click()`)
    await waitFor(cdp, () => !document.querySelector('[data-testid="archive-confirm-modal"]'))
    await sleep(200)
    const afterV1 = await cdp.evaluate(`(() => {
      const row = document.querySelector('[data-testid="row-200"]')
      return { status: row.dataset.status }
    })()`)
    record('V1 收件成功后档案变为已确认', afterV1.status === '已确认', `状态=${afterV1.status}`)

    // 台账更新：V1 已交付、V2 待送档
    const ledgerAfterV1 = await cdp.evaluate(`(() => {
      return [...document.querySelectorAll('[data-testid^="ledger-version-"]')]
        .map((el) => ({ version: el.dataset.version, received: el.dataset.received }))
    })()`)
    record('V1 标已交付、V2 仍待送档',
      ledgerAfterV1.find((x) => x.version === 'V1').received === 'true'
        && ledgerAfterV1.find((x) => x.version === 'V2').received === 'false',
      JSON.stringify(ledgerAfterV1))

    // 同一档案行重复办理被拦（两份材料不能共用一次收件）
    await cdp.evaluate(`document.querySelector('[data-testid="action-200-登记归档"]').click()`)
    await sleep(300)
    const blocked = await cdp.evaluate(`(() => {
      const modal = document.querySelector('[data-testid="archive-confirm-modal"]')
      if (modal) {
        const opts = [...modal.querySelectorAll('input[type=radio]')]
        return { modalOpen: true, allDisabled: opts.length > 0 && opts.every((o) => o.disabled) }
      }
      const err = document.querySelector('.error-text')
      return { modalOpen: false, error: err ? err.textContent : '' }
    })()`)
    record('已确认行不能再收另一版', !blocked.modalOpen || blocked.allDisabled, JSON.stringify(blocked))

    // ---------- 场景 4：本地写入被拒绝时的事实一致性 ----------
    // 重新播种：200 行回到目标行为待确认
    await cdp.evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(seed)})`)
    await cdp.send('Page.navigate', { url: `${BASE}/archive?续办编号=${encodeURIComponent('REP-1')}` })
    await waitFor(cdp, () => document.querySelectorAll('table.data-table tbody tr').length === 1)
    // 让浏览器拒绝一切后续写入
    await cdp.evaluate(`(() => {
      const raw = Storage.prototype.setItem
      window.__origSetItem = raw
      Storage.prototype.setItem = function () {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      }
    })()`)
    await cdp.evaluate(`document.querySelector('[data-testid="action-200-登记归档"]').click()`)
    await waitFor(cdp, () => Boolean(document.querySelector('[data-testid="archive-confirm-modal"]')))
    await cdp.evaluate(`document.querySelector('[data-testid="version-option-1"]').click()`)
    await cdp.evaluate(`document.querySelector('[data-testid="confirm-archive"]').click()`)
    await sleep(400)
    const denied = await cdp.evaluate(`(() => {
      const row = document.querySelector('[data-testid="row-200"]')
      const err = document.querySelector('.error-text')
      return { status: row.dataset.status, error: err ? err.textContent : '' }
    })()`)
    record('写入被拒绝时报错且档案仍待确认',
      denied.status === '待确认' && denied.error.includes('本地写入被拒绝'),
      `状态=${denied.status}, 错误=${denied.error}`)

    // 立即导出（下载在 headless 下不弹窗，改读导出内容）：通过模块全局不可见，
    // 直接断言 localStorage 磁盘态与页面态一致，并模拟刷新
    const diskBefore = await cdp.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)})).archive.find(r => r.id === 200).status`)
    record('磁盘上仍是待确认（未保存办理不落盘）', diskBefore === '待确认', `磁盘态=${diskBefore}`)

    // 恢复写入并刷新，状态必须还是待确认
    await cdp.evaluate(`Storage.prototype.setItem = window.__origSetItem`)
    await cdp.send('Page.navigate', { url: `${BASE}/archive?续办编号=${encodeURIComponent('REP-1')}` })
    await waitFor(cdp, () => document.querySelectorAll('table.data-table tbody tr').length === 1)
    const afterReload = await cdp.evaluate(`document.querySelector('[data-testid="row-200"]').dataset.status`)
    record('刷新后仍是待确认，两份下载不会出现不同状态', afterReload === '待确认', `刷新态=${afterReload}`)

    // 恢复后凭原登记号再确认成功
    await cdp.evaluate(`document.querySelector('[data-testid="action-200-登记归档"]').click()`)
    await waitFor(cdp, () => Boolean(document.querySelector('[data-testid="archive-confirm-modal"]')))
    await cdp.evaluate(`document.querySelector('[data-testid="version-option-1"]').click()`)
    await cdp.evaluate(`document.querySelector('[data-testid="confirm-archive"]').click()`)
    await waitFor(cdp, () => document.querySelector('[data-testid="row-200"]').dataset.status === '已确认')
    const recovered = await cdp.evaluate(`document.querySelector('[data-testid="row-200"]').dataset.status`)
    record('存储恢复后原号再确认成功', recovered === '已确认', `状态=${recovered}`)
    await cdp.screenshot('04-recovered')
  } finally {
    cdp?.close()
    chrome.kill('SIGTERM')
  }

  const failed = results.filter((r) => !r.ok)
  writeFileSync(`${ART}summary.json`, JSON.stringify(results, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} 项通过`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
