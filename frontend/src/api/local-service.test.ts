import { beforeEach, describe, expect, it, vi } from 'vitest'

import { storageKey } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

function makeReport(overrides: Partial<EntryRow> & Record<string, unknown>): EntryRow {
  return {
    id: overrides.id ?? 1,
    status: overrides.status ?? '已确认',
    pending: false,
    abnormal: false,
    '报告编号': `REP-${overrides.id ?? 1}`,
    '委托单位': '某委托单位',
    '签发日期': '2026-12-01',
    '登记编号': 'REP-1',
    '负责人': '报告员甲',
    '生效版本': 'V1',
    '附注': '',
    ...overrides,
  } as EntryRow
}

function makeArchive(overrides: Partial<EntryRow> & Record<string, unknown>): EntryRow {
  return {
    id: overrides.id ?? 1,
    status: overrides.status ?? '待确认',
    pending: true,
    abnormal: false,
    '档案编号': `ARCH-${overrides.id ?? 1}`,
    '归档日期': '2026-12-02',
    '保存年限': '10年',
    '登记编号': 'REP-1',
    '负责人': '档案员乙',
    '生效版本': 'V1',
    '附注': '',
    ...overrides,
  } as EntryRow
}

async function freshModules() {
  vi.resetModules()
  const store = await import('@/data/local-store')
  const service = await import('@/api/local-service')
  return { store, service }
}

describe('本地写入被拒绝时的归档事实一致性', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it('登记归档落盘失败：动作报错，内存与磁盘都保持待确认（不会当场变已确认）', async () => {
    const { store, service } = await freshModules()
    store.saveRows('report', [makeReport({ id: 1 })])
    store.saveRows('archive', [makeArchive({ id: 1, status: '待确认' })])

    const deny = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError')
    })

    const result = service.runAction('archive', 1, '登记归档', { version: 'V1' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('本地写入被拒绝')

    // 内存未被污染：仍是待确认
    const memoryRow = service.listEntries('archive').items.find((row) => row.id === 1)!
    expect(memoryRow.status).toBe('待确认')

    // 磁盘上也没有这次办理
    const raw = window.localStorage.getItem(storageKey())!
    const onDisk = JSON.parse(raw) as Record<string, EntryRow[]>
    expect(onDisk.archive.find((row) => row.id === 1)!.status).toBe('待确认')
    deny.mockRestore()
  })

  it('失败后立即导出与「刷新」后再导出是同一份待确认状态', async () => {
    const { store, service } = await freshModules()
    store.saveRows('report', [makeReport({ id: 1 })])
    store.saveRows('archive', [makeArchive({ id: 1, status: '待确认' })])

    const deny = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError')
    })
    const failed = service.runAction('archive', 1, '登记归档', { version: 'V1' })
    expect(failed.ok).toBe(false)

    const before = service.exportEntries('archive').content
    expect(before).toContain('"待确认"')
    expect(before).not.toContain('"已确认"')
    deny.mockRestore()

    // 模拟刷新：清掉模块内存缓存，重新从 localStorage 装载
    const reloaded = await freshModules()
    const after = reloaded.service.exportEntries('archive').content
    expect(after).toBe(before)
    const reloadedRow = reloaded.service.listEntries('archive').items.find((row) => row.id === 1)!
    expect(reloadedRow.status).toBe('待确认')
  })

  it('存储恢复后凭原登记号再确认成功，且只更新原档案行，不凭空新增文件', async () => {
    const { store, service } = await freshModules()
    store.saveRows('report', [makeReport({ id: 1 })])
    store.saveRows('archive', [makeArchive({ id: 1, status: '待确认' })])

    const deny = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError')
    })
    expect(service.runAction('archive', 1, '登记归档', { version: 'V1' }).ok).toBe(false)
    deny.mockRestore()

    const beforeCount = service.listEntries('archive').total
    const retry = service.runAction('archive', 1, '登记归档', { version: 'V1' })
    expect(retry.ok).toBe(true)
    const rows = service.listEntries('archive').items
    expect(rows).toHaveLength(beforeCount)
    const target = rows.find((row) => row.id === 1)!
    expect(target.status).toBe('已确认')
    expect(target.pending).toBe(false)
    expect(String(target['生效版本'])).toBe('V1')
  })

  it('未保存成功的办理不会出现在已确认清单里，也不进交付台账的已收存列', async () => {
    const { store, service } = await freshModules()
    store.saveRows('report', [makeReport({ id: 1 })])
    store.saveRows('archive', [makeArchive({ id: 1, status: '待确认' })])

    const deny = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError')
    })
    expect(service.runAction('archive', 1, '登记归档', { version: 'V1' }).ok).toBe(false)
    deny.mockRestore()

    const confirmed = service
      .listEntries('archive', { '登记编号': 'REP-1' })
      .items.filter((row) => row.status === '已确认')
    expect(confirmed).toHaveLength(0)

    const ledger = service.archiveLedger('REP-1')
    expect(ledger.versions).toHaveLength(1)
    expect(ledger.versions[0].received).toBe(false)
  })

  it('创建登记落盘失败同样不污染列表', async () => {
    const { service } = await freshModules()
    const before = service.listEntries('archive').total
    const deny = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError')
    })
    const result = service.createEntry('archive', {
      '档案编号': 'ARCH-X',
      '归档日期': '2026-12-10',
      '保存年限': '10年',
    })
    deny.mockRestore()
    expect(result.ok).toBe(false)
    expect(service.listEntries('archive').total).toBe(before)
  })
})

describe('归档收件来源与幂等（service 编排）', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it('没有同号已签发报告时，登记归档被拒绝，档案行保持原状态', async () => {
    const { store, service } = await freshModules()
    store.saveRows('report', [makeReport({ id: 1, status: '待确认', pending: true })])
    store.saveRows('archive', [makeArchive({ id: 1, status: '待确认' })])

    const result = service.runAction('archive', 1, '登记归档', { version: 'V1' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('没有已签发的来源材料')
    expect(service.listEntries('archive').items[0].status).toBe('待确认')
  })

  it('同号两个签发版分别收件，不能共用一次收件', async () => {
    const { store, service } = await freshModules()
    store.saveRows('report', [
      makeReport({ id: 1, '生效版本': 'V1' }),
      makeReport({ id: 2, '生效版本': 'V2', '签发日期': '2026-12-05' }),
    ])
    store.saveRows('archive', [
      makeArchive({ id: 1, status: '待确认', '生效版本': 'V1' }),
      makeArchive({ id: 2, status: '待确认', '生效版本': 'V2', '档案编号': 'ARCH-2' }),
    ])

    expect(service.runAction('archive', 1, '登记归档', { version: 'V1' }).ok).toBe(true)
    // 第一笔档案不能再去收 V2
    const reuse = service.runAction('archive', 1, '登记归档', { version: 'V2' })
    expect(reuse.ok).toBe(false)
    expect(reuse.message).toContain('不能重复收件')
    // 第二笔档案收 V2
    expect(service.runAction('archive', 2, '登记归档', { version: 'V2' }).ok).toBe(true)

    const ledger = service.archiveLedger('REP-1')
    expect(ledger.versions.map((item) => [item.version, item.received])).toEqual([
      ['V1', true],
      ['V2', true],
    ])
  })

  it('已接收的档案在页面关闭（模块重载）后仍可用原登记号找到，且重复办理被拦', async () => {
    const first = await freshModules()
    first.store.saveRows('report', [makeReport({ id: 1 })])
    first.store.saveRows('archive', [makeArchive({ id: 1, status: '待确认' })])
    expect(first.service.runAction('archive', 1, '登记归档', { version: 'V1' }).ok).toBe(true)

    const reloaded = await freshModules()
    const found = reloaded.service.listEntries('archive', { '登记编号': 'REP-1' })
    expect(found.total).toBe(1)
    expect(found.items[0].status).toBe('已确认')

    const duplicate = reloaded.service.runAction('archive', 1, '登记归档', { version: 'V1' })
    expect(duplicate.ok).toBe(false)
    expect(duplicate.message).toContain('不能重复收件')
  })

  it('再下载时按原字段核对实际收件状态与已签发资料版本', async () => {
    const { store, service } = await freshModules()
    store.saveRows('report', [
      makeReport({ id: 1, '生效版本': 'V1' }),
      makeReport({ id: 2, '生效版本': 'V2', '签发日期': '2026-12-05' }),
    ])
    store.saveRows('archive', [
      makeArchive({ id: 1, status: '已确认', pending: false, '生效版本': 'V1' }),
      makeArchive({ id: 2, status: '待确认', '生效版本': 'V2', '档案编号': 'ARCH-2' }),
    ])

    const csv = service.exportEntries('archive', { '登记编号': 'REP-1' }).content
    const lines = csv.replace('\uFEFF', '').split('\n')
    // 列名保持原口径
    expect(lines[0]).toBe('"id","档案编号","归档日期","保存年限","登记编号","负责人","生效版本","附注","status"')
    // 两行分别带真实版本与真实状态
    const row1 = lines.find((line) => line.includes('"ARCH-1"'))!
    const row2 = lines.find((line) => line.includes('"ARCH-2"'))!
    expect(row1).toContain('"V1"')
    expect(row1).toContain('"已确认"')
    expect(row2).toContain('"V2"')
    expect(row2).toContain('"待确认"')
    // 两次下载内容一致
    expect(service.exportEntries('archive', { '登记编号': 'REP-1' }).content).toBe(csv)
  })

  it('其他模块的原有办理行为与动作流转保持不变', async () => {
    const { service } = await freshModules()
    const rows = service.listEntries('sample')
    const target = rows.items[0]
    const result = service.runAction('sample', Number(target.id), '提交确认')
    expect(result.ok).toBe(true)
    expect(service.listEntries('sample').items.find((row) => row.id === target.id)!.status).toBe('待确认')
  })
})
