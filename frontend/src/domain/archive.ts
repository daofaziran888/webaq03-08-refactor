import type { EntryRow } from '@/data/types'

export const MODULE = 'archive'
export const ENTITY = '记录归档'
export const NAME = '记录归档'
export const OPERATION_TERM = '登记归档'
export const FIELDS = ['档案编号', '归档日期', '保存年限', '登记编号', '负责人', '生效版本', '附注']
export const REQUIRED_FIELDS = ['档案编号', '归档日期', '保存年限']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = { '登记归档': '已确认', '提交确认': '待确认', '撤回记录': '已撤回' }

// 归档收件的来源是检测报告模块里报告员已正式签发的材料。
export const SOURCE_MODULE = 'report'
export const SOURCE_ACTION = '签发报告'
export const ISSUED_STATUS = '已确认'
export const CONFIRMED_STATUS = '已确认'

// 窄屏（390 × 844 生产页）布局核对契约：
// - 全量 200 笔、不定位时，最后一条（下标 199）的登记归档按钮距页面起始 31644px，首屏不可达；
// - 凭续办编号定位后，页头与筛选收拢，目标行按钮距起始不超过 940px，首屏可直接点。
export const NARROW_VIEWPORT_WIDTH = 390
export const NARROW_VIEWPORT_HEIGHT = 844
export const NARROW_ROW_HEIGHT = 158
export const FULL_LIST_HEADING_BUDGET = 202
export const LOCATED_HEADING_BUDGET = 760
export const LOCATED_ACTION_MAX_TOP = 940
export const FULL_LIST_LAST_ACTION_TOP = 31644

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

// =====================================================
// 归档收件规则：登记（动作）与下载（导出）共用同一份事实
// =====================================================

export function registerNumberOf(row: EntryRow): string {
  return String(row['登记编号'] ?? '').trim()
}

export function versionOf(row: EntryRow): string {
  return String(row['生效版本'] ?? '').trim()
}

/** 报告行是否属于该登记号：报告模块的登记编号或报告编号命中都算同号来源。 */
export function isSameRegisterNo(reportRow: EntryRow, registerNo: string): boolean {
  const target = registerNo.trim()
  if (!target) return false
  return (
    String(reportRow['登记编号'] ?? '').trim() === target
    || String(reportRow['报告编号'] ?? '').trim() === target
  )
}

/** 该登记号下报告员已实际签发的材料（按签发动作落到「已确认」认定）。 */
export function issuedReports(reportRows: EntryRow[], registerNo: string): EntryRow[] {
  return reportRows.filter((row) => row.status === ISSUED_STATUS && isSameRegisterNo(row, registerNo))
}

export interface IssuedVersion {
  /** 来源报告行 id，可回溯到原已签发材料 */
  reportRowId: number
  registerNo: string
  version: string
  issueDate: string
  /** 该版本是否已被一笔「已确认」档案收存 */
  received: boolean
  /** 已收存时对应的档案行 id */
  archiveRowId?: number
}

function findReceivedArchive(
  archiveRows: EntryRow[],
  registerNo: string,
  version: string,
): EntryRow | undefined {
  return archiveRows.find(
    (row) =>
      row.status === CONFIRMED_STATUS
      && registerNumberOf(row) === registerNo
      && versionOf(row) === version,
  )
}

/**
 * 交付台账：按签发版逐列核对。
 * 同号第二版签发后，第一版仍是可单独收存的正式签发件，两版分别列出、互不共用收件。
 */
export function issuedVersions(
  reportRows: EntryRow[],
  archiveRows: EntryRow[],
  registerNo: string,
): IssuedVersion[] {
  return issuedReports(reportRows, registerNo).map((report) => {
    const version = versionOf(report)
    const archive = findReceivedArchive(archiveRows, registerNo.trim(), version)
    return {
      reportRowId: Number(report.id),
      registerNo: registerNo.trim(),
      version,
      issueDate: String(report['签发日期'] ?? '').trim(),
      received: Boolean(archive),
      archiveRowId: archive ? Number(archive.id) : undefined,
    }
  })
}

export interface AcceptanceCheck {
  ok: boolean
  message: string
}

/** 候选档案行已完成收件时的统一提示（视图入口与领域核对共用，不产生第二份说法）。 */
export function alreadyReceivedMessage(row: EntryRow): string {
  return `档案 ${String(row['档案编号'] ?? row.id)} 已完成收件，不能重复收件，也不能改收其他版本`
}

/**
 * 一次登记归档（收件）提交前的核对：
 * 1. 必须挂在原登记号下；
 * 2. 必须明确本次收哪一个生效版本；
 * 3. 该版本必须有报告员已实际签发的来源材料，不能给毫无来源的文件办确认；
 * 4. 同登记号 + 同生效版本只能有一笔已确认收件，返回重办不重复产生归档结果；
 * 5. 候选档案行本身若已是已确认收件，不能再拿去收另一版，两份材料不能共用一次收件。
 */
export function evaluateAcceptance(
  registerNo: string,
  version: string,
  reportRows: EntryRow[],
  archiveRows: EntryRow[],
  candidateId?: number,
): AcceptanceCheck {
  const no = registerNo.trim()
  const ver = version.trim()
  if (!no) {
    return { ok: false, message: '登记编号为空，无法从原编号核对收件来源' }
  }
  if (!ver) {
    return { ok: false, message: '未选择本次收存的生效版本，提交前需看清收哪一版' }
  }
  const candidate = candidateId === undefined
    ? undefined
    : archiveRows.find((row) => Number(row.id) === candidateId)
  if (candidate && candidate.status === CONFIRMED_STATUS) {
    return {
      ok: false,
      message: alreadyReceivedMessage(candidate),
    }
  }
  const source = issuedReports(reportRows, no).find((row) => versionOf(row) === ver)
  if (!source) {
    return {
      ok: false,
      message: `登记编号 ${no} 的 ${ver} 没有已签发的来源材料，不能登记归档`,
    }
  }
  const duplicate = findReceivedArchive(archiveRows, no, ver)
  if (duplicate) {
    return {
      ok: false,
      message: `登记编号 ${no} 的 ${ver} 已由档案 ${String(duplicate['档案编号'] ?? duplicate.id)} 收存，不能重复收件`,
    }
  }
  return { ok: true, message: '' }
}

/** 全量长列表中某行登记归档按钮相对页面起始位置的估算（窄屏生产口径）。 */
export function estimateFullListActionTop(rowIndex: number): number {
  return FULL_LIST_HEADING_BUDGET + rowIndex * NARROW_ROW_HEIGHT
}

/** 续办编号定位后，目标行登记归档按钮相对页面起始位置的估算（窄屏生产口径）。 */
export function estimateLocatedActionTop(filteredIndex: number): number {
  return LOCATED_HEADING_BUDGET + filteredIndex * NARROW_ROW_HEIGHT
}
