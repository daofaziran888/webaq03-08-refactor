import { describe, expect, it } from 'vitest'

import type { EntryRow } from '@/data/types'
import {
  ACTION_RULES,
  FIELDS,
  FULL_LIST_LAST_ACTION_TOP,
  LOCATED_ACTION_MAX_TOP,
  NARROW_ROW_HEIGHT,
  STATUS_ORDER,
  estimateFullListActionTop,
  estimateLocatedActionTop,
  evaluateAcceptance,
  issuedReports,
  issuedVersions,
  registerNumberOf,
  versionOf,
} from './archive'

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

describe('归档领域常量保持原有清单与办理口径', () => {
  it('清单列名、状态顺序与登记归档动作目标不变', () => {
    expect(FIELDS).toEqual(['档案编号', '归档日期', '保存年限', '登记编号', '负责人', '生效版本', '附注'])
    expect(STATUS_ORDER).toEqual(['草稿', '待确认', '已确认', '已撤回'])
    expect(ACTION_RULES['登记归档']).toBe('已确认')
  })
})

describe('evaluateAcceptance 归档收件核对', () => {
  it('同号已签发材料可收存（REP-1 原已签发验收）', () => {
    const reports = [makeReport({ id: 1 })]
    const archives = [makeArchive({ id: 1, status: '待确认' })]
    const result = evaluateAcceptance('REP-1', 'V1', reports, archives)
    expect(result.ok).toBe(true)
  })

  it('报告编号与登记编号任一命中都认定为同号来源', () => {
    const reports = [makeReport({ id: 7, '登记编号': 'OTHER-9', '报告编号': 'REP-1' })]
    const result = evaluateAcceptance('REP-1', 'V1', reports, [])
    expect(result.ok).toBe(true)
  })

  it('没有已签发来源时拒绝，不能给毫无来源的文件办确认', () => {
    const reports = [makeReport({ id: 1, status: '待确认' })]
    const result = evaluateAcceptance('REP-1', 'V1', reports, [])
    expect(result.ok).toBe(false)
    expect(result.message).toContain('没有已签发的来源材料')
  })

  it('登记编号为空时拒绝', () => {
    const result = evaluateAcceptance('', 'V1', [makeReport({})], [])
    expect(result.ok).toBe(false)
  })

  it('未明确收哪一版时拒绝，提交前必须看清版本', () => {
    const result = evaluateAcceptance('REP-1', '   ', [makeReport({})], [])
    expect(result.ok).toBe(false)
    expect(result.message).toContain('生效版本')
  })

  it('同登记号+同版本已收存后，返回重办不重复产生归档结果', () => {
    const reports = [makeReport({ id: 1 })]
    const archives = [makeArchive({ id: 1, status: '已确认', pending: false })]
    const result = evaluateAcceptance('REP-1', 'V1', reports, archives)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('不能重复收件')
  })

  it('同号第二版签发后，第一版仍是可单独收存的正式签发件', () => {
    const reports = [
      makeReport({ id: 1, '生效版本': 'V1' }),
      makeReport({ id: 2, '生效版本': 'V2', '签发日期': '2026-12-05' }),
    ]
    // V1 已收存、V2 未收存
    const archives = [makeArchive({ id: 1, status: '已确认', pending: false, '生效版本': 'V1' })]
    expect(evaluateAcceptance('REP-1', 'V1', reports, archives).ok).toBe(false)
    const v2 = evaluateAcceptance('REP-1', 'V2', reports, archives)
    expect(v2.ok).toBe(true)
  })

  it('两份材料不能共用一次收件：版本不匹配即拒绝', () => {
    const reports = [makeReport({ id: 1, '生效版本': 'V1' })]
    const result = evaluateAcceptance('REP-1', 'V2', reports, [])
    expect(result.ok).toBe(false)
    expect(result.message).toContain('没有已签发的来源材料')
  })

  it('候选档案行已确认后不能再改收另一版（两份材料不能共用一次收件）', () => {
    const reports = [
      makeReport({ id: 1, '生效版本': 'V1' }),
      makeReport({ id: 2, '生效版本': 'V2', '签发日期': '2026-12-05' }),
    ]
    const archives = [makeArchive({ id: 1, status: '已确认', pending: false, '生效版本': 'V1' })]
    const result = evaluateAcceptance('REP-1', 'V2', reports, archives, 1)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('不能重复收件')
  })
})

describe('issuedReports / issuedVersions 交付台账', () => {
  const reports = [
    makeReport({ id: 1, '生效版本': 'V1' }),
    makeReport({ id: 2, '生效版本': 'V2', '签发日期': '2026-12-05' }),
    makeReport({ id: 3, status: '草稿', '生效版本': 'V3', '登记编号': 'REP-1' }),
  ]

  it('只统计已实际签发的版本', () => {
    const issued = issuedReports(reports, 'REP-1')
    expect(issued.map((row) => versionOf(row))).toEqual(['V1', 'V2'])
  })

  it('两版分别标记交付状态，报告员可逐版判断是否已送档', () => {
    const archives = [makeArchive({ id: 1, status: '已确认', pending: false, '生效版本': 'V1' })]
    const ledger = issuedVersions(reports, archives, 'REP-1')
    expect(ledger).toHaveLength(2)
    const v1 = ledger.find((item) => item.version === 'V1')!
    const v2 = ledger.find((item) => item.version === 'V2')!
    expect(v1.received).toBe(true)
    expect(v1.archiveRowId).toBe(1)
    expect(v2.received).toBe(false)
    expect(v2.archiveRowId).toBeUndefined()
    // 台账每项都能回溯到具体来源报告行
    expect(v1.reportRowId).toBe(1)
    expect(v2.reportRowId).toBe(2)
  })

  it('登记号与版本读取会去掉空白', () => {
    const row = makeArchive({ '登记编号': ' REP-1 ', '生效版本': ' V1 ' })
    expect(registerNumberOf(row)).toBe('REP-1')
    expect(versionOf(row)).toBe('V1')
  })
})

describe('窄屏（390 × 844）布局核对契约', () => {
  it('行高口径固定 158px', () => {
    expect(NARROW_ROW_HEIGHT).toBe(158)
  })

  it('完整 200 笔清单最后一条（下标 199）的按钮距起始 31644px', () => {
    expect(estimateFullListActionTop(199)).toBe(FULL_LIST_LAST_ACTION_TOP)
    expect(FULL_LIST_LAST_ACTION_TOP).toBe(31644)
  })

  it('续办编号定位后首行按钮距起始不超过 940px，首屏可直接点', () => {
    expect(estimateLocatedActionTop(0)).toBeLessThanOrEqual(LOCATED_ACTION_MAX_TOP)
    expect(LOCATED_ACTION_MAX_TOP).toBe(940)
  })
})
