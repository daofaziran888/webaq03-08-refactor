import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import {
  CONFIRMED_STATUS,
  issuedVersions,
  registerNumberOf,
  versionOf,
  evaluateAcceptance,
  type IssuedVersion,
} from '@/domain/archive'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export interface RunActionOptions {
  /** 登记归档（收件）时，档案员在提交前确认的本次收存生效版本。 */
  version?: string
}

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

function saveFailureMessage(entity: string): string {
  return `浏览器本地写入被拒绝，${entity}的本次办理未生效，记录仍保持真实状态；可恢复存储后凭原登记编号重试`
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  try {
    saveRows(key, [...rows, entry])
  } catch {
    // 落盘失败时内存未改动，列表与导出都不会出现这笔未保存的登记。
    return { ok: false, message: saveFailureMessage(meta.entity) }
  }
  return { ok: true, message: `${meta.entity}已登记` }
}

/**
 * 登记归档（收件）的领域核对：必须有同号已签发来源、按登记号+生效版本幂等，
 * 且只允许更新已存在的档案行，不能凭空造出一份此前毫无来源的文件。
 */
function applyArchiveAcceptance(
  rows: EntryRow[],
  index: number,
  options?: RunActionOptions,
): { ok: boolean; message: string; version: string } {
  const row = rows[index]
  const registerNo = registerNumberOf(row)
  const version = (options?.version ?? versionOf(row)).trim()
  const check = evaluateAcceptance(registerNo, version, listRows('report'), rows, Number(row.id))
  if (!check.ok) {
    return { ok: false, message: check.message, version }
  }
  return { ok: true, message: '', version }
}

export function runAction(
  key: string,
  id: number,
  action: string,
  options?: RunActionOptions,
): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }

  // 归档模块的登记归档走专属收件核对，两个入口（行内动作、续办编号定位）共用同一规则。
  let acceptedVersion: string | undefined
  if (key === 'archive' && action === '登记归档') {
    const acceptance = applyArchiveAcceptance(rows, index, options)
    if (!acceptance.ok) {
      return { ok: false, message: acceptance.message }
    }
    acceptedVersion = acceptance.version
  }

  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== CONFIRMED_STATUS,
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  if (acceptedVersion !== undefined) {
    updated['生效版本'] = acceptedVersion
  }
  const next = [...rows]
  next[index] = updated
  try {
    saveRows(key, next)
  } catch {
    // 本地写入被拒绝：内存保持原状态，页面、下载与刷新后的导出是同一份事实。
    return { ok: false, message: saveFailureMessage(meta.entity) }
  }
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export interface ArchiveLedger {
  registerNo: string
  /** 该登记号下每个已签发版本的交付/收存情况，两版分别核对。 */
  versions: IssuedVersion[]
  /** 该登记号下已有的档案行，含尚未收件成功的待确认行。 */
  targetRows: EntryRow[]
}

/** 续办编号进入时的一页核对：来源签发版、已收存版本、待办档案行在同一事实下展示。 */
export function archiveLedger(registerNo: string): ArchiveLedger {
  const no = registerNo.trim()
  const archiveRows = listRows('archive')
  return {
    registerNo: no,
    versions: issuedVersions(listRows('report'), archiveRows, no),
    targetRows: archiveRows.filter((row) => registerNumberOf(row) === no),
  }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  // 清单列名与原有办理行为不变：id + 原字段 + status，只反映已落盘的真实状态。
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
