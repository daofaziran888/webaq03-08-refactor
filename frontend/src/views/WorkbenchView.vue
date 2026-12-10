<template>
  <section
    class="page"
    :class="{ located: locatedNo !== '' }"
    :data-module="meta.key"
    :data-located="locatedNo || undefined"
  >
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <!-- 续办编号进入：登记与下载共用同一份受理事实（仅记录归档模块展示受理面板） -->
    <section v-if="locatedNo && props.moduleKey === 'archive'" class="locate-banner" data-testid="locate-panel">
      <header class="locate-head">
        <h3>续办受理核对 · 登记编号 {{ locatedNo }}</h3>
        <button class="btn ghost" data-testid="clear-locate" type="button" @click="clearLocate">
          返回完整清单
        </button>
      </header>
      <p class="locate-tip">
        下列签发版来自检测报告模块的已签发材料；登记归档与清单导出共用此处核对结果，
        未保存成功的办理不会进入已确认清单。
      </p>
      <ul class="ledger-list">
        <li
          v-for="item in ledger.versions"
          :key="`${item.reportRowId}-${item.version}`"
          class="ledger-item"
          :class="{ received: item.received }"
          :data-testid="`ledger-version-${item.reportRowId}`"
          :data-version="item.version"
          :data-received="item.received ? 'true' : 'false'"
        >
          <span class="ledger-version">生效版本：{{ item.version }}</span>
          <span class="ledger-date">签发日期：{{ item.issueDate || '—' }}</span>
          <span class="ledger-badge" :class="item.received ? 'badge-ok' : 'badge-pending'">
            {{ item.received ? `已交付收存（档案行 ${item.archiveRowId}）` : '待送档' }}
          </span>
        </li>
        <li v-if="!ledger.versions.length" class="ledger-empty" data-testid="ledger-empty">
          该登记号下暂无已签发的来源材料，不能登记归档
        </li>
      </ul>
      <p class="ledger-targets" data-testid="ledger-targets">
        本号现有档案行：
        <template v-if="ledger.targetRows.length">
          <span
            v-for="row in ledger.targetRows"
            :key="String(row.id)"
            class="target-chip"
            :data-testid="`ledger-target-${row.id}`"
          >
            {{ row['档案编号'] }} · {{ row.status }} · 版本 {{ row['生效版本'] || '—' }}
          </span>
        </template>
        <template v-else>无</template>
      </p>
    </section>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(row, rowIndex) in rows"
          :key="String(row.id)"
          :data-testid="`row-${row.id}`"
          :data-status="String(row.status)"
          :data-row-index="rowIndex"
        >
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <!-- 登记归档（收件）提交前确认：看清本次收哪一版 -->
    <div v-if="pendingArchive" class="modal-backdrop" data-testid="archive-confirm-modal">
      <form class="modal" @submit.prevent="confirmArchive">
        <h3>登记归档确认</h3>
        <p class="confirm-line">
          档案编号：{{ pendingArchive.row['档案编号'] }} ｜ 登记编号：{{ pendingArchive.registerNo }}
        </p>
        <p class="confirm-line">当前状态：{{ pendingArchive.row.status }}（提交成功后才会变为已确认）</p>
        <fieldset class="version-fieldset">
          <legend>本次收存的生效版本（两份签发材料不能共用一次收件）</legend>
          <label
            v-for="item in pendingArchive.versions"
            :key="`${item.reportRowId}-${item.version}`"
            class="version-option"
            :class="{ disabled: item.received }"
          >
            <input
              v-model="selectedVersion"
              type="radio"
              name="archive-version"
              :value="item.version"
              :disabled="item.received"
              :data-testid="`version-option-${item.reportRowId}`"
            />
            <span>版本 {{ item.version }} ｜ 签发日期 {{ item.issueDate || '—' }}</span>
            <span class="ledger-badge" :class="item.received ? 'badge-ok' : 'badge-pending'">
              {{ item.received ? '已交付收存' : '待送档' }}
            </span>
          </label>
          <p v-if="!pendingArchive.versions.length" class="error-text" data-testid="no-source-warning">
            该登记号暂无已签发的来源材料，无法登记归档
          </p>
        </fieldset>
        <div class="page-actions">
          <button class="btn" type="button" data-testid="cancel-archive" @click="pendingArchive = null">取消</button>
          <button
            class="btn primary"
            data-testid="confirm-archive"
            type="submit"
            :disabled="creating || !selectedVersion"
          >
            {{ creating ? '提交中…' : '确认登记归档' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>

    <!-- 跨模块数据流面板：续办定位时让位给单笔受理 -->
    <section v-if="!locatedNo || props.moduleKey !== 'archive'" class="cross-panel" data-testid="cross-panel">
      <header class="cross-panel-head">
        <h3>跨模块数据流分析</h3>
        <div class="cross-actions">
          <button class="btn primary" data-testid="cross-run-all" @click="runAllCrossChecks">
            执行全部检查
          </button>
          <button
            class="btn"
            data-testid="cross-apply-mark"
            :disabled="!crossResult || !crossResult.hasFailed"
            @click="applyCrossMark"
          >
            标记受影响记录
          </button>
          <button class="btn ghost" data-testid="cross-clear" @click="clearCrossResult">
            清除结果
          </button>
        </div>
      </header>

      <div class="cross-check-list">
        <button
          v-for="action in crossActions"
          :key="action.label"
          class="link cross-check-btn"
          data-testid="cross-action-btn"
          @click="runSingleCrossCheck(action)"
        >
          {{ action.label }}
        </button>
      </div>

      <div v-if="crossResult" class="cross-result-area">
        <div class="cross-result-head">
          <span v-if="crossResult.hasFailed" class="cross-status-badge failed">
            异常：{{ crossResult.checks.filter(c => !c.ok).length }} 项
          </span>
          <span v-else class="cross-status-badge ok">全部通过</span>
          <span class="cross-mark-summary" v-if="crossMarkResult.marked > 0">
            已标记 {{ crossMarkResult.marked }} 条受影响的记录
          </span>
        </div>

        <div class="cross-module-grid">
          <article
            v-for="(info, modKey) in crossResult.moduleSummary"
            :key="modKey"
            class="cross-module-card"
            :class="{ 'has-fail': info.failed > 0 }"
          >
            <span class="cross-module-key">{{ modKey }}</span>
            <span class="cross-module-stat">{{ info.failed }}/{{ info.total }} 项异常</span>
          </article>
        </div>

        <div v-if="crossResult.checks.length" class="cross-check-detail-list">
          <article
            v-for="check in crossResult.checks"
            :key="check.id"
            class="cross-check-item"
            :class="{ 'check-fail': !check.ok, 'check-pass': check.ok }"
          >
            <header class="check-item-head">
              <span class="check-type-badge" :class="check.type">{{ check.type }}</span>
              <span class="check-trigger">{{ check.triggerModule }} → {{ check.targetModule }}</span>
              <span class="check-status">{{ check.ok ? '通过' : '异常' }}</span>
            </header>
            <p class="check-summary">{{ check.summary }}</p>
            <p class="check-detail" v-if="!check.ok">{{ check.detail }}</p>
            <p class="check-meta" v-if="check.affectedRowIds.length">
              影响 {{ check.affectedRowIds.length }} 条 {{ check.targetModule }} 记录
            </p>
          </article>
        </div>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import {
  archiveLedger,
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
  type ArchiveLedger,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import {
  type CrossFlowAction,
  type CrossFlowResult,
  applyCrossModuleMark,
  getCrossFlowActions,
  runAllChecks,
} from '@/domain/cross-module'
import { alreadyReceivedMessage, registerNumberOf, versionOf } from '@/domain/archive'

const props = defineProps<{ moduleKey: string }>()
const route = useRoute()
const router = useRouter()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

// 续办编号：路由 query 中的「续办编号」把长列表收拢成单笔可核对受理。
const locatedNo = computed(() => String(route.query['续办编号'] ?? '').trim())
const ledger = ref<ArchiveLedger>({ registerNo: '', versions: [], targetRows: [] })
const pendingArchive = ref<{ row: EntryRow; registerNo: string; versions: ArchiveLedger['versions'] } | null>(null)
const selectedVersion = ref('')

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

// 跨模块数据流
const crossActions = ref<CrossFlowAction[]>(getCrossFlowActions())
const crossResult = ref<CrossFlowResult | null>(null)
const crossMarkResult = ref<{ marked: number; byModule: Record<string, number> }>({ marked: 0, byModule: {} })

function runAllCrossChecks() {
  crossMarkResult.value = { marked: 0, byModule: {} }
  crossResult.value = runAllChecks()
}

function runSingleCrossCheck(action: CrossFlowAction) {
  crossMarkResult.value = { marked: 0, byModule: {} }
  crossResult.value = action.execute()
}

function clearCrossResult() {
  crossResult.value = null
  crossMarkResult.value = { marked: 0, byModule: {} }
}

function applyCrossMark() {
  if (!crossResult.value) return
  crossMarkResult.value = applyCrossModuleMark(crossResult.value)
  void reload()
}

function resetFilters() {
  if (locatedNo.value) {
    // 定位模式下重置仍要保持本号受理范围
    filters.value = { '登记编号': locatedNo.value }
  } else {
    filters.value = {}
  }
  void reload()
}

function clearLocate() {
  void router.push({ path: route.path, query: {} })
}

watch(locatedNo, (no) => {
  if (no) {
    filters.value = { '登记编号': no }
  }
  void reload()
})

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  // 记录归档的登记归档：先弹出版本确认，提交前看清收哪一版。
  if (props.moduleKey === 'archive' && action === '登记归档') {
    // 已实际生效的收件不能重复办理，也不能改收另一版：入口直接拦下，不弹确认窗。
    if (row.status === '已确认') {
      errorMessage.value = alreadyReceivedMessage(row)
      return
    }
    const registerNo = registerNumberOf(row)
    const current = archiveLedger(registerNo)
    const versions = current.versions
    const ownVersion = versionOf(row)
    const preferred = versions.find((item) => item.version === ownVersion && !item.received)
      ?? versions.find((item) => !item.received)
      ?? versions[0]
    selectedVersion.value = preferred ? preferred.version : ''
    pendingArchive.value = { row, registerNo, versions }
    return
  }
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function confirmArchive() {
  if (!pendingArchive.value) return
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await applyAction(
      meta.key,
      Number(pendingArchive.value.row.id),
      '登记归档',
      { version: selectedVersion.value },
    )
    if (!result.ok) throw new Error(result.message)
    pendingArchive.value = null
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  } finally {
    creating.value = false
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const activeFilters = locatedNo.value ? { '登记编号': locatedNo.value } : filters.value
    const payload = await listEntries(meta.key, activeFilters)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (props.moduleKey === 'archive' && locatedNo.value) {
      ledger.value = archiveLedger(locatedNo.value)
    }
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(() => {
  if (locatedNo.value) {
    filters.value = { '登记编号': locatedNo.value }
  }
  void reload()
})
</script>
