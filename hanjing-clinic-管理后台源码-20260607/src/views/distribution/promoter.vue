<script setup lang="ts">
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import BackendPromoterActions from './BackendPromoterActions.vue'
import { getShanghaiTodayString } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'
import { useMobileClientList } from '@/composables/useMobileClientList'
import MobilePullList from '@/components/MobilePullList.vue'

const router = useRouter()
const { isMobile } = useIsMobile()
const searchKeyword = ref('')
const sourceFilter = ref('全部来源')
const sourceOptions = [
  { label: '全部来源', value: '全部来源' },
  { label: '后台创建', value: '后台创建' },
  { label: '小程序', value: '小程序' },
]
const activeLevelTab = ref('全部')
const detailVisible = ref(false)
const selectedDistributor = ref<any>(null)

interface Commission {
  date: string; orderNo: string; patient: string; product: string; amount: number; rate: string; commission: number
}
interface Distributor {
  id: string; name: string; avatar: string; avatarFailed: boolean; phone: string; level: string;
  firstLevelDownline: number; secondLevelDownline: number;
  totalOrders: number; totalAmount: number; totalCommission: number; withdrawableCommission: number | null
  joinDate: string; source: string; status: string; loginName: string; code?: string;
  commissions: Commission[]
}

const currentPage = ref(1)
const pageSize = ref(30)

const distributors = ref<Distributor[]>([])

const levelTabs = ['全部', '银牌', '金牌', '钻石']

const filteredDistributors = computed(() => {
  let list = distributors.value
  if(sourceFilter.value!=='全部来源')list=list.filter(d=>d.source===sourceFilter.value)
  
  // Tab level filter
  if (activeLevelTab.value !== '全部') {
    list = list.filter(d => d.level === activeLevelTab.value)
  }

  // Keyword search
  if (searchKeyword.value) {
    const kw = searchKeyword.value.toLowerCase()
    list = list.filter(d => d.name.includes(kw) || d.phone.includes(kw) || (d.code && d.code.toLowerCase().includes(kw)))
  }

  return list
})

watch([searchKeyword, activeLevelTab, sourceFilter], () => {
  currentPage.value = 1
})

const paginatedDistributors = computed(() => {
  const filtered = filteredDistributors.value
  const start = (currentPage.value - 1) * pageSize.value
  const end = start + pageSize.value
  return filtered.slice(start, end)
})

const {
  displayItems: mobileDistributors,
  mobileHasMore,
  handleMobileRefresh,
  handleMobileLoadMore
} = useMobileClientList(
  isMobile,
  filteredDistributors,
  paginatedDistributors,
  () => [searchKeyword.value, activeLevelTab.value, sourceFilter.value],
  fetchDistributors
)

async function openDetail(d: Distributor) {
  selectedDistributor.value = d
  detailVisible.value = true
  try {
    const res: any = await request.get(`/api/admin/distribution/promoters/${d.id}/commissions`)
    if (res.code === 200 && res.data) {
      d.commissions = (res.data || []).map((row: any) => ({
        date: formatDate(row.created_at),
        orderNo: row.order_no || '—',
        patient: row.patient_name || '—',
        product: row.product_names || '—',
        amount: `¥${(row.order_amount / 100).toFixed(2)}`,
        rate: `${row.commission_rate || 0}%`,
        commission: `¥${(row.commission_amount / 100).toFixed(2)}`
      }))
    }
  } catch (error) {
    console.error(error)
  }
}

function handleExport() {
  if (filteredDistributors.value.length === 0) {
    MessagePlugin.warning('当前无推广员数据可供导出')
    return
  }
  const headers = [
    '推广员姓名',
    '手机号',
    '推广等级',
    '下属一级分销员人数',
    '下属二级分销员人数',
    '产生推广订单数',
    '累计推广佣金',
    '可提现佣金',
    '加入时间',
    '状态'
  ]

  const escapeCsv = (val: any) => {
    if (val === null || val === undefined) return ''
    const str = String(val).replace(/"/g, '""')
    return `"${str}"`
  }

  const rows = filteredDistributors.value.map(row => [
    escapeCsv(row.name),
    escapeCsv(row.phone),
    escapeCsv(row.level),
    escapeCsv(row.firstLevelDownline),
    escapeCsv(row.secondLevelDownline),
    escapeCsv(row.totalOrders),
    escapeCsv(`¥${row.totalCommission.toFixed(2)}`),
    escapeCsv(row.withdrawableCommission === null ? '—' : `¥${row.withdrawableCommission.toFixed(2)}`),
    escapeCsv(row.joinDate),
    escapeCsv(row.status === 'active' ? '正常' : '已禁用')
  ])

  const csvContent = '\uFEFF' + [headers.join(',')].concat(rows.map(r => r.join(','))).join('\n')
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `推广员列表报表-${getShanghaiTodayString()}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  MessagePlugin.success('推广员列表已成功导出')
}

function levelLabel(level: string) {
  if (level === 'diamond') return '钻石'
  if (level === 'gold') return '金牌'
  if (level === 'silver') return '银牌'
  return '青铜'
}

function formatDate(value: string) {
  if (!value) return '—'
  return value.slice(0, 10)
}

function yuan(value: number) {
  return Number(value || 0) / 100
}

async function fetchDistributors() {
  try {
    const res: any = await request.get('/api/admin/distribution/promoters')
    distributors.value = (res.data || []).map((row: any) => ({
      id: String(row.id),
      name: row.nickname || '推广员',
      avatar: row.avatar_url || '',
      avatarFailed: false,
      phone: row.user_phone || '',
      level: levelLabel(row.level),
      firstLevelDownline: Number(row.invitees_l1_count || 0),
      secondLevelDownline: Number(row.invitees_l2_count || 0),
      totalOrders: Number(row.total_orders || 0),
      totalAmount: 0,
      totalCommission: yuan(row.total_commission),
      withdrawableCommission: row.available_commission == null ? null : yuan(row.available_commission),
      joinDate: formatDate(row.created_at),
      source: row.source_type==='backend'?'后台创建':'小程序',
      loginName: row.login_name || '',
      code: row.invite_code || '',
      status: row.status || 'active',
      commissions: []
    }))
  } catch (error) {
    MessagePlugin.error('加载推广员列表失败')
  }
}

function getAvatarBg(level: string) {
  if (level === '钻石') return 'linear-gradient(135deg, #8B5CF6, #6D28D9)'
  if (level === '金牌') return 'linear-gradient(135deg, #F59E0B, #D97706)'
  if (level === '银牌') return 'linear-gradient(135deg, #9CA3AF, #6B7280)'
  return 'linear-gradient(135deg, #3B82F6, #1D4ED8)'
}

function handleAvatarError(row: Distributor) {
  row.avatarFailed = true
}

function avatarInitial(name: string) {
  return String(name || '推广员').trim().substring(0, 1) || '推'
}

function getLevelStyle(level: string) {
  if (level === '钻石') return { fontSize: '12px', padding: '3px 10px', borderRadius: '9999px', background: 'linear-gradient(135deg, #8B5CF6, #6D28D9)', color: '#fff', fontWeight: '600' }
  if (level === '金牌') return { fontSize: '12px', padding: '3px 10px', borderRadius: '9999px', background: 'linear-gradient(135deg, #F59E0B, #D97706)', color: '#fff', fontWeight: '600' }
  if (level === '银牌') return { fontSize: '12px', padding: '3px 10px', borderRadius: '9999px', background: '#E5E7EB', color: '#4B5563', fontWeight: '600' }
  return { fontSize: '12px', padding: '3px 10px', borderRadius: '9999px', background: '#FFF7ED', color: '#C2410C', fontWeight: '600' }
}

function getLevelEmoji(level: string) {
  if (level === '钻石') return 'gem'
  if (level === '金牌') return 'medal-gold'
  if (level === '银牌') return 'medal-silver'
  return 'medal-bronze'
}

onMounted(fetchDistributors)

const mobileFiltersOpen = ref(false)
const activeMobileFilterCount = computed(() => (sourceFilter.value && sourceFilter.value !== 'all' ? 1 : 0))

const operationColumnWidth = computed(() => {
  if (paginatedDistributors.value.length === 0) return '80px'
  if (paginatedDistributors.value.some(row => row.source === '后台创建')) return '400px'
  return '140px'
})

watch(operationColumnWidth, () => {
  nextTick(() => {
    window.dispatchEvent(new Event('resize'))
  })
})
</script>

<template>
  <div class="page-container">
    <!-- Header -->
    <div class="page-title-row">
      <div>
        <div class="page-title">推广员管理</div>
        <div class="page-title-sub">管理分销推广渠道与推广人员</div>
      </div>
      <div style="display: flex; gap: 8px; align-items: center;">
        <BackendPromoterActions @saved="fetchDistributors" />
        <button v-if="!isMobile" v-permission="'promoter:export'" class="btn btn-outline" @click="handleExport"><AppIcon name="download" />  导出报表</button>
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
          <span>筛选推广员</span>
          <button type="button" class="mobile-sheet-close" aria-label="关闭" @click="mobileFiltersOpen = false">×</button>
        </div>
        <div class="mobile-sheet-body">
          <div>
            <div class="mobile-sheet-section-title">推广员来源</div>
            <div class="mobile-sheet-chips cols-3">
              <button
                v-for="opt in sourceOptions"
                :key="opt.value"
                type="button"
                class="mobile-sheet-chip"
                :class="{ active: sourceFilter === opt.value }"
                @click="sourceFilter = opt.value"
              >{{ opt.label }}</button>
            </div>
          </div>
        </div>
        <div class="mobile-sheet-footer">
          <button type="button" class="mobile-sheet-btn reset" @click="sourceFilter = 'all'">重置</button>
          <button type="button" class="mobile-sheet-btn confirm" @click="mobileFiltersOpen = false">确定</button>
        </div>
      </div>
    </t-drawer>

    <!-- 推广员列表 -->
    <div class="panel">
      <!-- 筛选栏 -->
      <div class="filter-bar">
        <div class="filter-controls">
          <div class="filter-tabs">
            <div
              v-for="tab in levelTabs"
              :key="tab"
              :class="['filter-tab', activeLevelTab === tab ? 'active' : '']"
              @click="activeLevelTab = tab"
            >
              {{ tab }}
            </div>
          </div>
          <t-select v-if="!isMobile" v-model="sourceFilter" :options="sourceOptions" style="width: 120px" />
        </div>

        <input 
          v-if="!isMobile"
          type="text" 
          v-model="searchKeyword" 
          class="filter-input" 
          placeholder="搜索姓名/手机号" 
          style="width: 180px;"
        >
        <div v-else class="mobile-search-filter-row">
          <t-input
            v-model="searchKeyword"
            name="promoter-search-keyword"
            placeholder="搜索姓名/手机号"
            autocomplete="off"
            clearable
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
          <button
            type="button"
            class="mobile-filter-toggle-btn"
            :class="{ active: mobileFiltersOpen || activeMobileFilterCount > 0 }"
            @click="mobileFiltersOpen = !mobileFiltersOpen"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
            </svg>
            <span>来源</span>
            <span v-if="activeMobileFilterCount > 0" class="mobile-filter-badge">{{ activeMobileFilterCount }}</span>
          </button>
          <button
            v-permission="'promoter:export'"
            type="button"
            class="mobile-filter-toggle-btn icon-only"
            aria-label="导出"
            @click="handleExport"
          >
            <AppIcon name="download" />
          </button>
        </div>
      </div>

      <!-- 表格 -->
      <div class="panel-body" style="padding: 0;">
        <table v-if="!isMobile" class="data-table" v-resizable>
          <thead>
            <tr>
              <th>推广员</th>
              <th>等级</th>
              <th>一级下线</th>
              <th>二级下线</th>
              <th>推广订单</th>
              <th>累计佣金</th>
              <th>可提现</th>
              <th>状态</th>
              <th :style="{ width: operationColumnWidth, minWidth: operationColumnWidth, textAlign: 'right' }">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in paginatedDistributors" :key="row.id">
              <td>
                <div class="name-cell" style="min-width: 0; overflow: hidden; display: flex; align-items: center; gap: 8px;">
                  <div class="avatar-sm" :style="{ background: getAvatarBg(row.level), flexShrink: 0 }">
                    <img v-if="row.avatar && !row.avatarFailed" :src="row.avatar" alt="" class="avatar-image" @error="handleAvatarError(row)">
                    <template v-else>{{ avatarInitial(row.name) }}</template>
                  </div>
                  <div class="promoter-info">
                    <div class="promoter-name">{{ row.name }}</div>
                    <div class="promoter-phone">{{ row.phone || '未填写联系电话' }}</div>
                    <div class="promoter-source">
                      {{ row.source }}<span v-if="row.loginName"> · {{ row.loginName }}</span>
                      <span v-if="row.code" style="color: #6B7280; font-family: monospace; margin-left: 4px;">({{ row.code }})</span>
                    </div>
                  </div>
                </div>
              </td>
              <td>
                <span :style="getLevelStyle(row.level)">
                  <AppIcon :name="getLevelEmoji(row.level)" /> {{ row.level }}
                </span>
              </td>
              <td style="font-weight:600;">{{ row.firstLevelDownline }}</td>
              <td style="font-weight:600;">{{ row.secondLevelDownline }}</td>
              <td style="font-weight:600;">{{ row.totalOrders }}</td>
              <td style="font-weight:700;color:#F5A623;">¥{{ row.totalCommission.toLocaleString() }}</td>
              <td style="font-weight:600;color:#22C55E;">{{ row.withdrawableCommission === null ? '—' : `¥${row.withdrawableCommission.toLocaleString()}` }}</td>
              <td>
                <span :class="['status-tag', row.status === 'active' ? 'green' : 'gray']">
                  {{ row.status === 'active' ? '正常' : row.status === 'pending' ? '待激活' : '已停用' }}
                </span>
              </td>
              <td style="text-align: right;">
                <div class="actions" style="justify-content: flex-end;">
                  <button class="btn btn-xs btn-outline" @click="router.push('/promoter/detail/' + row.id)">详情</button>
                  <button class="btn btn-xs btn-outline" @click="openDetail(row)">明细</button>
                  <BackendPromoterActions v-if="row.source==='后台创建'" :promoter-id="row.id" :status="row.status" :login-name="row.loginName" @saved="fetchDistributors" />
                </div>
              </td>
            </tr>
            <tr v-if="paginatedDistributors.length === 0">
              <td colspan="9" style="text-align:center;color:#9CA3AF;padding:40px 0;">暂无匹配的推广员数据</td>
            </tr>
          </tbody>
        </table>
        <MobilePullList
          v-else
          :has-more="mobileHasMore"
          :item-count="mobileDistributors.length"
          :on-refresh="handleMobileRefresh"
          :on-load-more="handleMobileLoadMore"
        >
          <div class="mobile-card-list">
            <div v-for="row in mobileDistributors" :key="row.id" class="mobile-card is-clickable" @click="router.push('/promoter/detail/' + row.id)">
            <div class="mobile-card-head">
              <div>
                <div class="mobile-card-title">{{ row.name }}</div>
                <div class="mobile-card-sub">{{ row.phone || '未填写联系电话' }} · {{ row.source }}<template v-if="row.loginName"> · {{ row.loginName }}</template></div>
              </div>
              <span :class="['status-tag', row.status === 'active' ? 'green' : 'gray']">
                {{ row.status === 'active' ? '正常' : row.status === 'pending' ? '待激活' : '已停用' }}
              </span>
            </div>
            <div class="mobile-card-body">
              <div class="mobile-card-row"><span>下线 / 订单</span><span>一级 {{ row.firstLevelDownline }} · 二级 {{ row.secondLevelDownline }} · {{ row.totalOrders }}单</span></div>
              <div class="mobile-card-row"><span>累计佣金</span><strong style="color:#F5A623;">¥{{ row.totalCommission.toLocaleString() }}</strong></div>
              <div class="mobile-card-row"><span>可提现</span><strong style="color:#22C55E;">{{ row.withdrawableCommission === null ? '—' : `¥${row.withdrawableCommission.toLocaleString()}` }}</strong></div>
            </div>
            <div class="mobile-card-actions" @click.stop>
              <button class="btn btn-xs btn-outline" @click="openDetail(row)">明细</button>
              <BackendPromoterActions v-if="row.source==='后台创建'" :promoter-id="row.id" :status="row.status" :login-name="row.loginName" @saved="fetchDistributors" />
            </div>
          </div>
            <div v-if="mobileDistributors.length === 0" class="mobile-card-empty">暂无匹配的推广员数据</div>
          </div>
        </MobilePullList>
      </div>

      <!-- 分页 footer -->
      <div class="pagination-footer">
        <t-pagination
          v-model:current="currentPage"
          v-model:pageSize="pageSize"
          :total="filteredDistributors.length"
          :pageSizeOptions="[30, 60, 100]"
          style="width: 100%; border: none; padding: 0; display: flex; justify-content: flex-end;"
        />
      </div>
    </div>

    <!-- 佣金明细抽屉 -->
    <t-drawer
      v-model:visible="detailVisible"
      :header="selectedDistributor?.name + ' - 佣金明细'"
      size="560px"
      :footer="false"
    >
      <div v-if="selectedDistributor">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:20px">
          <div class="drawer-kpi" style="background:#F3F0FF">
            <div style="font-size:22px;font-weight:700;color:#8B5CF6">¥{{ selectedDistributor.totalCommission.toLocaleString() }}</div>
            <div style="font-size:12px;color:#6B7280">累计佣金</div>
          </div>
          <div class="drawer-kpi" style="background:#ECFDF5">
            <div style="font-size:22px;font-weight:700;color:#22C55E">{{ selectedDistributor.withdrawableCommission === null ? '—' : `¥${selectedDistributor.withdrawableCommission.toLocaleString()}` }}</div>
            <div style="font-size:12px;color:#6B7280">可提现</div>
          </div>
        </div>

        <div style="font-size: 14px; font-weight: 600; color: #1F2937; margin-bottom: 12px;">近期佣金记录</div>
        <t-table
          v-if="selectedDistributor.commissions.length"
          :data="selectedDistributor.commissions"
          :columns="[
            { colKey: 'date', title: '日期', width: 90 },
            { colKey: 'orderNo', title: '订单号', width: 140 },
            { colKey: 'patient', title: '患者', width: 70 },
            { colKey: 'product', title: '商品' },
            { colKey: 'amount', title: '交易额', width: 80 },
            { colKey: 'rate', title: '比例', width: 60 },
            { colKey: 'commission', title: '佣金', width: 80 },
          ]"
          size="small" hover
        />
        <div v-else style="text-align:center;color:#9CA3AF;padding:40px">暂无佣金记录</div>
      </div>
    </t-drawer>
  </div>
</template>

<style scoped>
/* Panels */
.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
  margin-bottom: 0;
}
.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid #F3F4F6;
  background: #fff;
}
.panel-title {
  font-size: 16px;
  font-weight: 600;
  color: #1F2937;
}

/* Button styles matching mockup global CSS rules */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 9px 18px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: none;
  transition: all 150ms ease;
  font-family: inherit;
}
.btn-outline {
  background: #fff;
  color: #374151;
  border: 1px solid #E5E7EB;
}
.btn-outline:hover {
  border-color: #BCCFFF;
  color: #3B6BF5;
}
.btn-sm {
  padding: 5px 12px;
  font-size: 12px;
}

/* Filter components */
.filter-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.filter-tabs {
  display: flex;
  gap: 0;
}
.filter-tab {
  padding: 7px 16px;
  font-size: 13px;
  font-weight: 500;
  color: #6B7280;
  cursor: pointer;
  border: 1px solid #E5E7EB;
  background: #fff;
  transition: all 150ms;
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

.filter-input {
  padding: 6px 12px;
  border: 1px solid #E5E7EB;
  border-radius: 6px;
  font-size: 13px;
  color: #374151;
  background: #fff;
  outline: none;
  transition: border-color 150ms;
}
.filter-input:focus {
  border-color: #3B6BF5;
}

.avatar-image {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}

/* Table styles matching mockup */
.data-table {
  width: 100%;
  border-collapse: collapse;
}
.data-table th {
  text-align: left;
  padding: 12px 16px;
  font-size: 12px;
  font-weight: 600;
  color: #9CA3AF;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  background: #F9FAFB;
  border-bottom: 1px solid #F3F4F6;
}
.data-table td {
  padding: 14px 16px;
  font-size: 13px;
  color: #374151;
  border-bottom: 1px solid #F9FAFB;
  vertical-align: middle;
}
.data-table tr:hover td {
  background-color: #F9FAFB;
}

.name-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}
.avatar-sm {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: bold;
  color: #fff;
  flex-shrink: 0;
  overflow: hidden;
}
.promoter-info {
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.promoter-name,
.promoter-phone,
.promoter-source {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.promoter-name {
  color: #1F2937;
  font-weight: 600;
}
.promoter-phone {
  color: #9CA3AF;
  font-size: 11px;
}
.promoter-source {
  color: #64748B;
  font-size: 12px;
}
.actions {
  display: flex;
  gap: 8px;
  align-items: center;
}
.pagination-footer {
  padding: 16px 20px;
  border-top: 1px solid #F3F4F6;
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

/* Rounded Status tags with indicator dots */
.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}
.status-tag::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  display: inline-block;
}
.status-tag.green {
  background: #ecfdf5;
  color: #16a34a;
}
.status-tag.green::before {
  background: #10b981;
}
.status-tag.gray {
  background: #f3f4f6;
  color: #6b7280;
}
.status-tag.gray::before {
  background: #9ca3af;
}

.drawer-kpi {
  padding: 16px;
  border-radius: 8px;
}
</style>
