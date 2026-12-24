<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { buildRouteNavigationQuery } from '@/utils/routeNavigation'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { hasPermission } from '@/utils/permission'
import { formatShanghaiDateTime } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'
import MobilePullList from '@/components/MobilePullList.vue'

const router = useRouter()
const route = useRoute()
const { isMobile } = useIsMobile()
const mobileLoadingMore = ref(false)
const mobileFiltersOpen = ref(false)

interface FollowupPatient {
  id: number
  name: string
  patient_no: string
  gender: string
  age: number | null
  phone: string
  user_nickname?: string
  follower_id: number | null
  follower_name: string | null
  crm_stage: string | null
  last_follow_content: string | null
  last_follow_at: string | null
  pending_task_count: number
}

const activeTab = ref<'assigned' | 'unassigned'>('assigned')
const keyword = ref('')
const followerFilter = ref('')
const onlyMine = ref(false)
const loading = ref(false)
const page = ref(1)
const pageSize = ref(20)
const total = ref(0)
const list = ref<FollowupPatient[]>([])
const stats = ref({
  assignedCount: 0,
  unassignedCount: 0,
  myAssignedCount: 0,
})
const followers = ref<Array<{ id: number; name: string }>>([])
const selectedIds = ref<number[]>([])

// Assign modal
const assignVisible = ref(false)
const assignTargetIds = ref<number[]>([])
const assignTargetLabel = ref('')
const assignFollowerId = ref('')
const assignRemark = ref('')
const assignSubmitting = ref(false)

// Quick CRM follow-up modal
const crmVisible = ref(false)
const crmTarget = ref<FollowupPatient | null>(null)
const crmFollowerId = ref('')
const crmStage = ref('方案跟进')
const crmContent = ref('')
const crmSubmitting = ref(false)

const currentUserId = computed(() => {
  try {
    const raw = localStorage.getItem('user_info')
    return raw ? Number(JSON.parse(raw)?.id || 0) : 0
  } catch {
    return 0
  }
})

const isAllSelected = computed(() =>
  list.value.length > 0 && list.value.every(item => selectedIds.value.includes(item.id))
)

function toggleSelectAll(e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  selectedIds.value = checked ? list.value.map(item => item.id) : []
}

function toggleSelect(id: number) {
  if (selectedIds.value.includes(id)) {
    selectedIds.value = selectedIds.value.filter(item => item !== id)
  } else {
    selectedIds.value.push(id)
  }
}

async function loadFollowers() {
  try {
    const res: any = await request.get('/api/admin/patients/options/followers')
    if (res?.code === 200) {
      followers.value = res.data || []
    }
  } catch {
    // Ignore non-critical option failure
  }
}

async function fetchBoard(append = false) {
  if (append) {
    mobileLoadingMore.value = true
  } else {
    loading.value = true
  }
  try {
    const params: Record<string, any> = {
      tab: activeTab.value,
      page: page.value,
      pageSize: pageSize.value,
    }
    if (keyword.value.trim()) params.keyword = keyword.value.trim()
    if (activeTab.value === 'assigned') {
      if (onlyMine.value) {
        params.only_mine = '1'
      } else if (followerFilter.value) {
        params.follower_id = followerFilter.value
      }
    }
    const res: any = await request.get('/api/admin/patients/follow-up-board', { params })
    if (res?.code === 200 && res.data) {
      const incoming = res.data.list || []
      if (append) {
        const ids = new Set(list.value.map(item => item.id))
        list.value = [...list.value, ...incoming.filter((item: any) => !ids.has(item.id))]
      } else {
        list.value = incoming
      }
      total.value = Number(res.data.pagination?.total || 0)
      if (res.data.stats) {
        stats.value = res.data.stats
      }
    }
  } catch (err: any) {
    MessagePlugin.error(err?.response?.data?.message || '加载患者跟进列表失败')
  } finally {
    loading.value = false
    mobileLoadingMore.value = false
  }
}

async function handleMobileRefresh() {
  page.value = 1
  await fetchBoard(false)
}

async function handleMobileLoadMore() {
  if (loading.value || mobileLoadingMore.value || list.value.length >= total.value) return
  page.value += 1
  await fetchBoard(true)
}

function switchTab(tab: 'assigned' | 'unassigned') {
  activeTab.value = tab
  selectedIds.value = []
  page.value = 1
  if (tab === 'unassigned') {
    onlyMine.value = false
    followerFilter.value = ''
  }
  fetchBoard()
}

function showMineOnly() {
  activeTab.value = 'assigned'
  onlyMine.value = true
  followerFilter.value = ''
  selectedIds.value = []
  page.value = 1
  fetchBoard()
}

function handleSearch() {
  page.value = 1
  selectedIds.value = []
  fetchBoard()
}

watch([followerFilter, onlyMine], () => {
  if (activeTab.value === 'assigned') {
    page.value = 1
    fetchBoard()
  }
})

function openAssignModal(ids: number[], label: string, defaultFollowerId?: number | null) {
  assignTargetIds.value = ids
  assignTargetLabel.value = label
  assignFollowerId.value = defaultFollowerId
    ? String(defaultFollowerId)
    : (currentUserId.value && followers.value.some(f => f.id === currentUserId.value)
        ? String(currentUserId.value)
        : (followers.value[0] ? String(followers.value[0].id) : ''))
  assignRemark.value = ''
  assignVisible.value = true
}

function openBatchAssign() {
  if (!selectedIds.value.length) return
  openAssignModal([...selectedIds.value], `已选 ${selectedIds.value.length} 位患者`)
}

async function confirmAssign() {
  if (assignSubmitting.value) return
  if (!assignFollowerId.value) {
    MessagePlugin.warning('请选择跟进人')
    return
  }
  assignSubmitting.value = true
  try {
    const res: any = await request.post('/api/admin/patients/follow-up-assign', {
      patientIds: assignTargetIds.value,
      follower_id: Number(assignFollowerId.value),
      content: assignRemark.value.trim() || undefined,
    })
    MessagePlugin.success(res?.message || '分配成功')
    assignVisible.value = false
    selectedIds.value = []
    await fetchBoard()
  } catch (err: any) {
    MessagePlugin.error(err?.response?.data?.message || '分配失败')
  } finally {
    assignSubmitting.value = false
  }
}

function openCrmModal(row: FollowupPatient) {
  crmTarget.value = row
  crmFollowerId.value = row.follower_id
    ? String(row.follower_id)
    : (currentUserId.value && followers.value.some(f => f.id === currentUserId.value) ? String(currentUserId.value) : '')
  crmStage.value = row.crm_stage && row.crm_stage !== '已分配跟进' ? row.crm_stage : '方案跟进'
  crmContent.value = ''
  crmVisible.value = true
}

async function confirmCrm() {
  if (crmSubmitting.value || !crmTarget.value) return
  if (!crmFollowerId.value || !crmContent.value.trim()) {
    MessagePlugin.warning('请选择跟进人并填写跟进内容')
    return
  }
  crmSubmitting.value = true
  try {
    await request.post(`/api/admin/patients/${crmTarget.value.id}/crm-records`, {
      follower_id: Number(crmFollowerId.value),
      stage: crmStage.value,
      content: crmContent.value.trim(),
    })
    MessagePlugin.success('跟进记录已保存')
    crmVisible.value = false
    await fetchBoard()
  } catch (err: any) {
    MessagePlugin.error(err?.response?.data?.message || '保存跟进记录失败')
  } finally {
    crmSubmitting.value = false
  }
}

function goDetail(id: number) {
  router.push({ path: `/patient/detail/${id}`, query: buildRouteNavigationQuery(route) })
}

onMounted(() => {
  loadFollowers()
  fetchBoard()
})
</script>

<template>
  <div class="page-container">
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">患者跟进</div>
        <div class="page-title-sub">集中处理已分配运营人的患者，并可在此直接分配待跟进患者</div>
      </div>
      <div style="display: flex; gap: 8px; align-items: center;">
        <button
          v-permission="'patient_followup:assign'"
          class="btn btn-primary"
          :disabled="selectedIds.length === 0"
          @click="openBatchAssign"
        >
          批量分配跟进人<span v-if="selectedIds.length"> ({{ selectedIds.length }})</span>
        </button>
      </div>
    </div>

    <div class="stat-grid-3">
      <div class="stat-card clickable" @click="switchTab('assigned'); onlyMine = false">
        <div class="stat-card-value" style="color: #3B6BF5;">{{ stats.assignedCount }}</div>
        <div class="stat-card-label">已分配跟进患者</div>
      </div>
      <div class="stat-card clickable" @click="showMineOnly">
        <div class="stat-card-value" style="color: #16A34A;">{{ stats.myAssignedCount }}</div>
        <div class="stat-card-label">我负责跟进的患者</div>
      </div>
      <div class="stat-card clickable" @click="switchTab('unassigned')">
        <div class="stat-card-value" style="color: #F59E0B;">{{ stats.unassignedCount }}</div>
        <div class="stat-card-label">待分配跟进患者</div>
      </div>
    </div>

    <div class="panel">
      <div class="filter-bar">
        <div class="filter-tabs">
          <button
            class="filter-tab"
            :class="{ active: activeTab === 'assigned' }"
            @click="switchTab('assigned')"
          >
            已分配跟进 ({{ stats.assignedCount }})
          </button>
          <button
            class="filter-tab"
            :class="{ active: activeTab === 'unassigned' }"
            @click="switchTab('unassigned')"
          >
            待分配患者 ({{ stats.unassignedCount }})
          </button>
        </div>

        <div v-if="!isMobile" class="filter-controls">
          <t-checkbox v-if="activeTab === 'assigned'" v-model="onlyMine">
            只看我跟进的
          </t-checkbox>
          <t-select
            v-if="activeTab === 'assigned' && !onlyMine"
            v-model="followerFilter"
            clearable
            placeholder="按跟进人筛选"
            style="width: 160px;"
          >
            <t-option v-for="f in followers" :key="f.id" :label="f.name" :value="String(f.id)" />
          </t-select>
          <t-input
            v-model="keyword"
            placeholder="搜索患者姓名 / 编号 / 手机号"
            clearable
            style="width: 240px;"
            @enter="handleSearch"
            @clear="handleSearch"
          />
          <button class="btn btn-outline" @click="handleSearch">查询</button>
        </div>
        <div v-else class="mobile-search-filter-row">
          <t-input
            v-model="keyword"
            name="followup-search-keyword"
            placeholder="搜索患者姓名 / 编号 / 手机号"
            autocomplete="off"
            clearable
            @enter="handleSearch"
            @clear="handleSearch"
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
          <button
            v-if="activeTab === 'assigned'"
            type="button"
            class="mobile-filter-toggle-btn"
            :class="{ active: mobileFiltersOpen || onlyMine || !!followerFilter }"
            @click="mobileFiltersOpen = !mobileFiltersOpen"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
            </svg>
            <span>筛选</span>
            <span v-if="onlyMine || followerFilter" class="mobile-filter-badge">{{ (onlyMine ? 1 : 0) + (!onlyMine && followerFilter ? 1 : 0) }}</span>
          </button>
          <button
            v-if="hasPermission('patient_followup:assign') && (activeTab === 'unassigned' || selectedIds.length > 0)"
            type="button"
            class="mobile-assign-btn"
            :disabled="selectedIds.length === 0"
            @click="openBatchAssign"
          >
            批量分配<span v-if="selectedIds.length"> ({{ selectedIds.length }})</span>
          </button>
        </div>
      </div>

      <t-drawer
        v-if="isMobile"
        v-model:visible="mobileFiltersOpen"
        placement="bottom"
        size="auto"
        :header="false"
        :footer="false"
        class="mobile-sheet-drawer"
      >
        <div class="mobile-filter-sheet">
          <div class="mobile-sheet-handle"></div>
          <div class="mobile-sheet-header">
            <span>筛选跟进患者</span>
            <button type="button" class="mobile-sheet-close" aria-label="关闭" @click="mobileFiltersOpen = false">×</button>
          </div>
          <div class="mobile-sheet-body">
            <div>
              <div class="mobile-sheet-section-title">归属范围</div>
              <div class="mobile-sheet-chips">
                <button type="button" class="mobile-sheet-chip" :class="{ active: !onlyMine }" @click="onlyMine = false">全部已分配</button>
                <button type="button" class="mobile-sheet-chip" :class="{ active: onlyMine }" @click="onlyMine = true">只看我跟进</button>
              </div>
            </div>
            <div v-if="!onlyMine">
              <div class="mobile-sheet-section-title">指定跟进人</div>
              <div class="mobile-sheet-chips">
                <button type="button" class="mobile-sheet-chip" :class="{ active: !followerFilter }" @click="followerFilter = ''">全部跟进人</button>
                <button
                  v-for="f in followers"
                  :key="f.id"
                  type="button"
                  class="mobile-sheet-chip"
                  :class="{ active: followerFilter === String(f.id) }"
                  @click="followerFilter = String(f.id)"
                >{{ f.name }}</button>
              </div>
            </div>
          </div>
          <div class="mobile-sheet-footer">
            <button type="button" class="mobile-sheet-btn reset" @click="onlyMine = false; followerFilter = ''">重置</button>
            <button type="button" class="mobile-sheet-btn confirm" @click="mobileFiltersOpen = false; handleSearch()">确定</button>
          </div>
        </div>
      </t-drawer>

      <div class="table-scroll">
        <t-loading :loading="loading">
          <table v-if="!isMobile" class="data-table">
            <thead>
              <tr>
                <th style="width: 44px; text-align: center;">
                  <input type="checkbox" :checked="isAllSelected" @change="toggleSelectAll">
                </th>
                <th>患者</th>
                <th>手机号</th>
                <template v-if="activeTab === 'assigned'">
                  <th>当前跟进人</th>
                  <th>跟进阶段</th>
                  <th>最近跟进记录</th>
                  <th>待办任务</th>
                </template>
                <template v-else>
                  <th>建档时间</th>
                </template>
                <th style="text-align: right; width: 220px;">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in list" :key="row.id">
                <td style="text-align: center;">
                  <input
                    type="checkbox"
                    :checked="selectedIds.includes(row.id)"
                    @change="toggleSelect(row.id)"
                  >
                </td>
                <td>
                  <div style="font-weight: 600; color: #1F2937;">{{ row.name }}</div>
                  <div style="font-size: 11px; color: #9CA3AF;">{{ row.patient_no || `ID:${row.id}` }}</div>
                </td>
                <td>{{ row.phone || '—' }}</td>
                <template v-if="activeTab === 'assigned'">
                  <td>
                    <span class="status-tag blue">{{ row.follower_name || '已分配' }}</span>
                  </td>
                  <td>{{ row.crm_stage || '—' }}</td>
                  <td>
                    <div class="crm-preview">{{ row.last_follow_content || '—' }}</div>
                    <div v-if="row.last_follow_at" style="font-size: 11px; color: #9CA3AF;">
                      {{ formatShanghaiDateTime(row.last_follow_at, false) }}
                    </div>
                  </td>
                  <td>
                    <span v-if="row.pending_task_count > 0" class="status-tag amber">{{ row.pending_task_count }} 项待办</span>
                    <span v-else style="color: #9CA3AF;">无</span>
                  </td>
                </template>
                <template v-else>
                  <td style="font-size: 12px; color: #6B7280;">—</td>
                </template>
                <td style="text-align: right;">
                  <div class="actions" style="justify-content: flex-end;">
                    <button
                      v-if="activeTab === 'assigned' && hasPermission('patient_followup:crm')"
                      class="btn btn-xs btn-primary"
                      @click="openCrmModal(row)"
                    >
                      写跟进
                    </button>
                    <button
                      v-if="activeTab === 'unassigned' && hasPermission('patient_followup:assign')"
                      class="btn btn-xs btn-primary"
                      @click="openAssignModal([row.id], row.name)"
                    >
                      分配跟进人
                    </button>
                    <button
                      v-if="activeTab === 'assigned' && hasPermission('patient_followup:assign')"
                      class="btn btn-xs btn-outline"
                      @click="openAssignModal([row.id], row.name, row.follower_id)"
                    >
                      改派
                    </button>
                    <button v-if="hasPermission('patient:view')" class="btn btn-xs btn-outline" @click="goDetail(row.id)">详情</button>
                  </div>
                </td>
              </tr>
              <tr v-if="!loading && list.length === 0">
                <td :colspan="activeTab === 'assigned' ? 8 : 5" style="text-align: center; color: #9CA3AF; padding: 40px 0;">
                  {{ activeTab === 'assigned' ? '暂无已分配跟进人的患者' : '暂无待分配跟进人的患者' }}
                </td>
              </tr>
            </tbody>
          </table>
          <MobilePullList
            v-else
            :has-more="list.length < total"
            :loading-more="mobileLoadingMore"
            :item-count="list.length"
            :on-refresh="handleMobileRefresh"
            :on-load-more="handleMobileLoadMore"
          >
            <div class="mobile-card-list">
              <div v-for="row in list" :key="row.id" class="mobile-card is-clickable" @click="goDetail(row.id)">
                <div class="mobile-card-head" :class="{ 'is-unassigned-head': activeTab === 'unassigned' }">
                  <label class="mobile-check-label" @click.stop>
                    <input type="checkbox" :checked="selectedIds.includes(row.id)" @change="toggleSelect(row.id)">
                    <div class="mobile-check-info">
                      <div class="mobile-card-title">{{ row.name }}</div>
                      <div class="mobile-card-sub">{{ row.patient_no || `ID:${row.id}` }} · {{ row.phone || '—' }}</div>
                    </div>
                  </label>
                  <span v-if="activeTab === 'assigned'" class="status-tag blue">{{ row.follower_name || '已分配' }}</span>
                  <button
                    v-else-if="hasPermission('patient_followup:assign')"
                    class="btn btn-xs btn-primary"
                    style="flex-shrink: 0; white-space: nowrap;"
                    @click.stop="openAssignModal([row.id], row.name)"
                  >分配跟进人</button>
                </div>
                <div v-if="activeTab === 'assigned'" class="mobile-card-body">
                  <div class="mobile-card-row"><span>跟进阶段</span><strong>{{ row.crm_stage || '—' }}</strong></div>
                  <div class="mobile-card-row"><span>最近记录</span><span class="mobile-card-ellipsis">{{ row.last_follow_content || '—' }}</span></div>
                  <div class="mobile-card-row">
                    <span>待办任务</span>
                    <span v-if="row.pending_task_count > 0" class="status-tag amber">{{ row.pending_task_count }} 项待办</span>
                    <span v-else style="color: #9CA3AF;">无</span>
                  </div>
                </div>
                <div v-if="activeTab === 'assigned'" class="mobile-card-actions" @click.stop>
                  <button
                    v-if="hasPermission('patient_followup:crm')"
                    class="btn btn-xs btn-primary"
                    @click="openCrmModal(row)"
                  >写跟进</button>
                  <button
                    v-if="hasPermission('patient_followup:assign')"
                    class="btn btn-xs btn-outline"
                    @click="openAssignModal([row.id], row.name, row.follower_id)"
                  >改派</button>
                </div>
              </div>
              <div v-if="!loading && list.length === 0" class="mobile-card-empty">
                {{ activeTab === 'assigned' ? '暂无已分配跟进人的患者' : '暂无待分配跟进人的患者' }}
              </div>
            </div>
          </MobilePullList>
        </t-loading>
      </div>

      <div v-if="!isMobile" class="pagination-footer">
        <t-pagination
          v-model:current="page"
          v-model:pageSize="pageSize"
          :total="total"
          :pageSizeOptions="[20, 50, 100]"
          @change="fetchBoard"
        />
      </div>
    </div>

    <!-- 分配/改派跟进人弹窗 -->
    <t-dialog
      v-model:visible="assignVisible"
      header="分配跟进人"
      :confirm-btn="{ content: '确认分配', loading: assignSubmitting }"
      @confirm="confirmAssign"
    >
      <div style="display: flex; flex-direction: column; gap: 14px; padding: 6px 0;">
        <div style="font-size: 13px; color: #4B5563;">
          分配对象：<strong>{{ assignTargetLabel }}</strong>
        </div>
        <div>
          <div style="font-size: 13px; color: #374151; margin-bottom: 6px;">选择跟进运营人</div>
          <t-select v-model="assignFollowerId" placeholder="请选择跟进人">
            <t-option v-for="f in followers" :key="f.id" :label="f.name" :value="String(f.id)" />
          </t-select>
        </div>
        <div>
          <div style="font-size: 13px; color: #374151; margin-bottom: 6px;">备注说明（可选）</div>
          <t-textarea
            v-model="assignRemark"
            placeholder="例如：请优先联系安排首次到店"
            :autosize="{ minRows: 2, maxRows: 4 }"
          />
        </div>
      </div>
    </t-dialog>

    <!-- 写跟进弹窗 -->
    <t-dialog
      v-model:visible="crmVisible"
      header="添加跟进记录"
      :confirm-btn="{ content: '保存记录', loading: crmSubmitting }"
      @confirm="confirmCrm"
    >
      <div v-if="crmTarget" class="dialog-two-col-grid">
        <div class="dialog-col-full" style="font-size: 13px; color: #4B5563;">
          患者：<strong>{{ crmTarget.name }}</strong>（{{ crmTarget.phone || '无手机号' }}）
        </div>
        <div class="form-group">
          <div style="font-size: 13px; color: #374151; font-weight: 600;">跟进人</div>
          <t-select v-model="crmFollowerId" placeholder="请选择跟进人">
            <t-option v-for="f in followers" :key="f.id" :label="f.name" :value="String(f.id)" />
          </t-select>
        </div>
        <div class="form-group">
          <div style="font-size: 13px; color: #374151; font-weight: 600;">跟进阶段</div>
          <t-select v-model="crmStage">
            <t-option label="初诊沟通" value="初诊沟通" />
            <t-option label="方案跟进" value="方案跟进" />
            <t-option label="到店引导" value="到店引导" />
            <t-option label="试戴回访" value="试戴回访" />
            <t-option label="复查提醒" value="复查提醒" />
          </t-select>
        </div>
        <div class="form-group dialog-col-full">
          <div style="font-size: 13px; color: #374151; font-weight: 600;">跟进内容</div>
          <t-textarea
            v-model="crmContent"
            placeholder="请输入本次联系沟通情况..."
            :autosize="{ minRows: 3, maxRows: 5 }"
          />
        </div>
      </div>
    </t-dialog>
  </div>
</template>

<style scoped>
.stat-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.stat-card {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  padding: 18px 20px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
}
.stat-card.clickable {
  cursor: pointer;
  transition: border-color 150ms ease;
}
.stat-card.clickable:hover {
  border-color: #BFDBFE;
}
.stat-card-value {
  font-size: 26px;
  font-weight: 700;
}
.stat-card-label {
  margin-top: 6px;
  font-size: 13px;
  color: #6B7280;
}
.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
}
.filter-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid #F3F4F6;
}
.filter-tabs {
  display: flex;
}
.filter-tab {
  padding: 7px 16px;
  font-size: 13px;
  font-weight: 500;
  color: #6B7280;
  cursor: pointer;
  border: 1px solid #E5E7EB;
  background: #fff;
}
.filter-tab:first-child {
  border-radius: 6px 0 0 6px;
}
.filter-tab:last-child {
  border-radius: 0 6px 6px 0;
}
.filter-tab + .filter-tab {
  border-left: none;
}
.filter-tab.active {
  background: #3B6BF5;
  color: #fff;
  border-color: #3B6BF5;
}
.filter-controls {
  display: flex;
  align-items: center;
  gap: 10px;
}
.table-scroll {
  overflow-x: auto;
}
.crm-preview {
  max-width: 260px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #374151;
}
.pagination-footer {
  display: flex;
  justify-content: flex-end;
  padding: 14px 20px;
  border-top: 1px solid #F3F4F6;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 8px 16px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: none;
}
.btn-primary {
  background: #3B6BF5;
  color: #fff;
}
.btn-primary:disabled {
  background: #93C5FD;
  cursor: not-allowed;
}
.btn-outline {
  background: #fff;
  color: #374151;
  border: 1px solid #E5E7EB;
}
.btn-xs {
  padding: 4px 10px;
  font-size: 12px;
}
.status-tag.blue {
  background: #EFF6FF;
  color: #2563EB;
}
.status-tag.amber {
  background: #FFFBEB;
  color: #D97706;
}
.mobile-assign-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  border: none;
  background: #3B6BF5;
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}
.mobile-assign-btn:disabled {
  background: #93C5FD;
  cursor: not-allowed;
}
@media (max-width: 768px) {
  .stat-grid-3 {
    gap: 8px;
  }
  .stat-card {
    padding: 12px 10px;
  }
  .stat-card-value {
    font-size: 20px;
    line-height: 1.2;
  }
  .stat-card-label {
    margin-top: 4px;
    font-size: 11.5px;
    line-height: 1.3;
  }
  .mobile-search-filter-row {
    gap: 8px !important;
  }
  .mobile-check-label {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
  }
  .mobile-check-info {
    flex: 1;
    min-width: 0;
  }
  .mobile-card-head.is-unassigned-head {
    border-bottom: none !important;
    padding-bottom: 0 !important;
    margin-bottom: 0 !important;
  }
  .mobile-card-ellipsis {
    max-width: 62%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
  }
}
</style>
