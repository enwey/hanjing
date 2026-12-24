<script setup lang="ts">
import { hasPermission } from '@/utils/permission'
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { formatShanghaiDateTime, getShanghaiTodayString } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'
import { useMobileClientList } from '@/composables/useMobileClientList'
import MobilePullList from '@/components/MobilePullList.vue'

const { isMobile } = useIsMobile()

/* ---- 提现记录 数据结构 ---- */
interface WithdrawApply {
  id: string;
  no: string;
  name: string;
  level: string;
  phone: string;
  amount: number;
  fee: number;
  actualAmount: number;
  reviewedAt?: string;
  completedAt?: string;
  method: 'wechat' | 'bank' | 'manual';
  account: string;
  bankName?: string;
  time: string;
  status: 'pending' | 'approved' | 'rejected' | 'paid';
  reason?: string;
  wechatPayoutState?: string;
  wechatBillNo?: string;
  wechatReference?: string;
  wechatLastError?: string;
}

const currentPage = ref(1)
const pageSize = ref(30)
const selectedRowKeys = ref<string[]>([])
const activeTab = ref('pending') // 'pending', 'approved', 'rejected', 'all'
const searchKeyword = ref('')
const loading = ref(false)
const records = ref<WithdrawApply[]>([])

async function fetchWithdraws() {
  loading.value = true
  try {
    const res: any = await request.get('/api/admin/distribution/withdraws')
    if (res && res.code === 200) {
      records.value = res.data.map((item: any) => {
        let account: any = {}
        try { account = typeof item.account_info === 'string' ? JSON.parse(item.account_info) : (item.account_info || {}) } catch {}
        return ({
        id: String(item.id),
        no: 'TX' + String(item.id).padStart(8, '0'),
        name: item.nickname || '推广员',
        level: item.level || '普通',
        phone: item.phone || '',
        amount: Number(item.amount) / 100,
        fee: Number(item.fee || 0) / 100,
        actualAmount: Number(item.actual_amount) / 100,
        reviewedAt: item.reviewed_at,
        completedAt: item.completed_at,
        method: account.method === 'bank' ? 'bank' : account.method === 'manual' ? 'manual' : 'wechat',
        bankName: account.bankName || '',
        account: account.accountNo || account.label || account.methodLabel || '',
        time: item.created_at,
        status: item.status,
        wechatPayoutState: item.wechat_payout_state,
        wechatBillNo: item.wechat_out_bill_no,
        wechatReference: item.payout_reference,
        wechatLastError: item.wechat_last_error,
        reason: item.remark
      })})
    }
  } catch (err) {
    console.error('Fetch withdraws error:', err)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  fetchWithdraws()
})

/* ---- Dynamic counts ---- */
const pendingCount = computed(() => {
  return records.value.filter(r => r.status === 'pending').length
})
const todayApproved = computed(() => records.value.filter(r =>
  ['approved', 'paid'].includes(r.status) && formatShanghaiDateTime(r.reviewedAt || '').startsWith(getShanghaiTodayString())).length)
const todayPaid = computed(() => records.value.filter(r =>
  r.status === 'paid' && formatShanghaiDateTime(r.completedAt || '').startsWith(getShanghaiTodayString()))
  .reduce((total, r) => total + r.actualAmount, 0))
const paidVisible = ref(false)
const transferReference = ref('')
const transferAccount = ref<any>(null)
const accountVisible = ref(false)
async function openAccount(record: WithdrawApply) {
  const result = await request.get(`/api/admin/distribution/withdraws/${record.id}/account`)
  transferAccount.value = result.data
  accountVisible.value = true
}
async function openPaid(record: WithdrawApply) {
  try {
    transferAccount.value = null
    if (record.method === 'bank' && hasPermission('withdraw:account')) {
      const result = await request.get(`/api/admin/distribution/withdraws/${record.id}/account`)
      transferAccount.value = result.data
    }
    selectedRecord.value = record
    transferReference.value = ''
    paidVisible.value = true
  } catch {}
}

/* ---- 手动批量提现 ---- */
interface ManualCandidate {
  id: string;
  nickname: string;
  source_type: string;
  phone: string;
  level: string;
  available_commission: number;
  total_commission: number;
  withdrawn_amount: number;
  withdrawYuan: number;
}
const manualVisible = ref(false)
const manualLoading = ref(false)
const manualSubmitting = ref(false)
const manualSearch = ref('')
const manualCandidates = ref<ManualCandidate[]>([])
const manualSelectedIds = ref<string[]>([])
const manualRemark = ref('')
const manualResult = ref<{
  count: number;
  totalYuan: number;
  mode: 'pending' | 'paid';
  remark: string;
  items: Array<{
    id: string;
    nickname: string;
    source_type: string;
    phone: string;
    available_commission: number;
    withdrawYuan: number;
  }>;
} | null>(null)

const filteredManualCandidates = computed(() => {
  const kw = manualSearch.value.trim().toLowerCase()
  if (!kw) return manualCandidates.value
  return manualCandidates.value.filter(item =>
    item.nickname.toLowerCase().includes(kw) ||
    item.phone.toLowerCase().includes(kw) ||
    item.id.includes(kw)
  )
})

const manualSelectedItems = computed(() =>
  manualCandidates.value.filter(item => manualSelectedIds.value.includes(item.id))
)

const manualTotalYuan = computed(() =>
  manualSelectedItems.value.reduce((sum, item) => sum + Math.max(0, Number(item.withdrawYuan || 0)), 0)
)

const isAllManualSelected = computed(() =>
  filteredManualCandidates.value.length > 0 &&
  filteredManualCandidates.value.every(item => manualSelectedIds.value.includes(item.id))
)

function toggleManualSelectAll(e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  const visibleIds = filteredManualCandidates.value.map(item => item.id)
  if (checked) {
    manualSelectedIds.value = Array.from(new Set([...manualSelectedIds.value, ...visibleIds]))
  } else {
    manualSelectedIds.value = manualSelectedIds.value.filter(id => !visibleIds.includes(id))
  }
}

function toggleManualSelect(id: string) {
  if (manualSelectedIds.value.includes(id)) {
    manualSelectedIds.value = manualSelectedIds.value.filter(k => k !== id)
  } else {
    manualSelectedIds.value.push(id)
  }
}

async function openManualWithdraw() {
  manualVisible.value = true
  manualSearch.value = ''
  manualSelectedIds.value = []
  manualRemark.value = ''
  manualResult.value = null
  manualLoading.value = true
  try {
    const res: any = await request.get('/api/admin/distribution/withdraws/manual/candidates')
    if (res?.code === 200 && Array.isArray(res.data)) {
      manualCandidates.value = res.data.map((item: any) => ({
        ...item,
        withdrawYuan: Number((Number(item.available_commission || 0) / 100).toFixed(2))
      }))
    } else {
      manualCandidates.value = []
    }
  } catch (err: any) {
    manualCandidates.value = []
    MessagePlugin.error(err?.response?.data?.message || '获取可提现推广员失败')
  } finally {
    manualLoading.value = false
  }
}

async function exportManualExcel() {
  const result = manualResult.value
  if (!result || result.items.length === 0) {
    MessagePlugin.warning('暂无可导出的提现明细')
    return
  }
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('手动提现明细')
  sheet.columns = [
    { header: '推广员ID', key: 'id', width: 12 },
    { header: '推广员姓名', key: 'nickname', width: 20 },
    { header: '推广员类型', key: 'sourceLabel', width: 16 },
    { header: '手机号', key: 'phone', width: 16 },
    { header: '提现前可提现余额（元）', key: 'availableYuan', width: 22 },
    { header: '本次手动提现金额（元）', key: 'withdrawYuan', width: 22 },
    { header: '处理结果', key: 'modeLabel', width: 18 },
    { header: '备注', key: 'remark', width: 28 },
  ]
  const modeLabel = result.mode === 'paid' ? '直接通过并打款' : '待审核'
  const remarkText = result.remark || `官方手动提现（${modeLabel}）`
  for (const item of result.items) {
    sheet.addRow({
      id: item.id,
      nickname: item.nickname,
      sourceLabel: item.source_type === 'backend' ? '后台推广员' : '小程序推广员',
      phone: item.phone || '—',
      availableYuan: Number((item.available_commission / 100).toFixed(2)),
      withdrawYuan: Number(Number(item.withdrawYuan || 0).toFixed(2)),
      modeLabel,
      remark: remarkText,
    })
  }
  sheet.addRow({
    id: '合计',
    nickname: `共 ${result.count} 人`,
    sourceLabel: '',
    phone: '',
    availableYuan: '',
    withdrawYuan: Number(result.totalYuan.toFixed(2)),
    modeLabel: '',
    remark: '',
  })
  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `官方手动提现明细-${getShanghaiTodayString()}.xlsx`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  MessagePlugin.success('手动提现明细表已导出')
}

async function submitManualWithdraw(mode: 'pending' | 'paid') {
  if (manualSubmitting.value) return
  if (manualSelectedItems.value.length === 0) {
    MessagePlugin.warning('请至少选择一位可提现推广员')
    return
  }
  const items: Array<{ distributorId: number; amount: number }> = []
  const snapshotItems: NonNullable<typeof manualResult.value>['items'] = []
  let totalYuan = 0
  for (const row of manualSelectedItems.value) {
    const cents = Math.round(Number(row.withdrawYuan || 0) * 100)
    if (!Number.isFinite(cents) || cents <= 0) {
      MessagePlugin.warning(`推广员「${row.nickname}」的提现金额必须大于 0`)
      return
    }
    if (cents > row.available_commission) {
      MessagePlugin.warning(`推广员「${row.nickname}」本次提现金额不能超过可提现余额`)
      return
    }
    items.push({ distributorId: Number(row.id), amount: cents })
    snapshotItems.push({
      id: row.id,
      nickname: row.nickname,
      source_type: row.source_type,
      phone: row.phone,
      available_commission: row.available_commission,
      withdrawYuan: Number((cents / 100).toFixed(2)),
    })
    totalYuan += cents / 100
  }
  manualSubmitting.value = true
  try {
    const remark = manualRemark.value.trim()
    const res: any = await request.post('/api/admin/distribution/withdraws/manual', {
      items,
      mode,
      remark,
    })
    MessagePlugin.success(res?.message || '手动提现成功')
    manualResult.value = {
      count: snapshotItems.length,
      totalYuan: Number(totalYuan.toFixed(2)),
      mode,
      remark,
      items: snapshotItems,
    }
    await fetchWithdraws()
  } catch (err: any) {
    MessagePlugin.error(err?.response?.data?.message || '手动提现失败')
  } finally {
    manualSubmitting.value = false
  }
}
async function confirmPaid() {
  if (!selectedRecord.value || !transferReference.value.trim()) return
  try {
    await request.put(`/api/admin/distribution/withdraws/${selectedRecord.value.id}/paid`, { reference: transferReference.value.trim() })
    paidVisible.value = false
    transferAccount.value = null
    MessagePlugin.success('已登记实际银行转账')
    await fetchWithdraws()
  } catch {}
}

/* ---- Filtering ---- */
const filteredRecords = computed(() => {
  let list = records.value

  // 1. Tab filter
  if (activeTab.value === 'pending') {
    list = list.filter(r => r.status === 'pending')
  } else if (activeTab.value === 'approved') {
    list = list.filter(r => r.status === 'approved')
  } else if (activeTab.value === 'rejected') {
    list = list.filter(r => r.status === 'rejected')
  } else if (activeTab.value === 'paid') {
    list = list.filter(r => r.status === 'paid')
  }

  // 2. Keyword filter
  if (searchKeyword.value) {
    const kw = searchKeyword.value.toLowerCase()
    list = list.filter(r =>
      r.name.toLowerCase().includes(kw) ||
      r.no.toLowerCase().includes(kw) ||
      r.phone.toLowerCase().includes(kw)
    )
  }

  return list
})

watch([searchKeyword, activeTab], () => {
  currentPage.value = 1
  selectedRowKeys.value = []
})

const paginatedRecords = computed(() => {
  const filtered = filteredRecords.value
  const start = (currentPage.value - 1) * pageSize.value
  const end = start + pageSize.value
  return filtered.slice(start, end)
})

const {
  displayItems: mobileRecords,
  mobileHasMore,
  handleMobileRefresh,
  handleMobileLoadMore
} = useMobileClientList(
  isMobile,
  filteredRecords,
  paginatedRecords,
  () => [searchKeyword.value, activeTab.value],
  fetchWithdraws
)

function canApprove(record: WithdrawApply) {
  return record.status === 'pending' && (!record.wechatPayoutState || hasPermission('withdraw:paid'))
}

function payoutLabel(record: WithdrawApply) {
  if (record.wechatPayoutState === 'reconcile') return '待核对'
  if (record.wechatPayoutState === 'processing') return '打款中'
  if (record.wechatPayoutState === 'queued') return '等待自动打款'
  if (record.wechatPayoutState === 'FAIL') return '打款失败，已退回'
  if (record.wechatPayoutState === 'CANCELLED') return '打款已关闭，已退回'
  if (record.wechatPayoutState === 'SUCCESS') return '已到账'
  return ''
}

/* ---- Selection logic ---- */
const isAllSelected = computed(() => {
  const visiblePendingIds = paginatedRecords.value
    .filter(canApprove)
    .map(r => r.id)
  if (visiblePendingIds.length === 0) return false
  return visiblePendingIds.every(id => selectedRowKeys.value.includes(id))
})

function toggleSelectAll() {
  const visiblePendingIds = paginatedRecords.value
    .filter(canApprove)
    .map(r => r.id)

  if (isAllSelected.value) {
    // Unselect visible pending
    selectedRowKeys.value = selectedRowKeys.value.filter(id => !visiblePendingIds.includes(id))
  } else {
    // Select visible pending
    const newKeys = [...selectedRowKeys.value]
    visiblePendingIds.forEach(id => {
      if (!newKeys.includes(id)) {
        newKeys.push(id)
      }
    })
    selectedRowKeys.value = newKeys
  }
}

function toggleSelect(id: string) {
  const index = selectedRowKeys.value.indexOf(id)
  if (index > -1) {
    selectedRowKeys.value.splice(index, 1)
  } else {
    selectedRowKeys.value.push(id)
  }
}

/* ---- Approval Actions ---- */
const approveVisible = ref(false)
const rejectVisible = ref(false)
const selectedRecord = ref<WithdrawApply | null>(null)
const rejectReason = ref('')

function openApprove(record: WithdrawApply) {
  selectedRecord.value = record
  approveVisible.value = true
}

async function confirmApprove() {
  if (selectedRecord.value && canApprove(selectedRecord.value)) {
    try {
      await request.put(`/api/admin/distribution/withdraws/${selectedRecord.value.id}/status`, {
        status: 'approved',
        remark: selectedRecord.value.wechatPayoutState ? '审核通过，等待微信零钱自动打款' : '审核通过，等待实际银行转账'
      })
      selectedRecord.value.status = 'approved'
      MessagePlugin.success(`申请单 ${selectedRecord.value.no} 已审核通过，等待实际打款`)
      approveVisible.value = false
      selectedRowKeys.value = selectedRowKeys.value.filter(k => k !== selectedRecord.value?.id)
      fetchWithdraws()
    } catch (err) {
      console.error(err)
    }
  }
}

function openReject(record: WithdrawApply) {
  selectedRecord.value = record
  rejectReason.value = ''
  rejectVisible.value = true
}

async function confirmReject() {
  if (!rejectReason.value.trim()) {
    MessagePlugin.warning('请填写驳回原因')
    return
  }
  if (selectedRecord.value) {
    try {
      await request.put(`/api/admin/distribution/withdraws/${selectedRecord.value.id}/status`, {
        status: 'rejected',
        remark: rejectReason.value
      })
      selectedRecord.value.status = 'rejected'
      selectedRecord.value.reason = rejectReason.value
      MessagePlugin.success(`已驳回单 ${selectedRecord.value.no} 的提现申请`)
      rejectVisible.value = false
      selectedRowKeys.value = selectedRowKeys.value.filter(k => k !== selectedRecord.value?.id)
      fetchWithdraws()
    } catch (err) {
      console.error(err)
    }
  }
}

async function handleBatchApprove() {
  if (selectedRowKeys.value.length === 0) return
  let approvedCount = 0
  for (const key of selectedRowKeys.value) {
    const record = records.value.find(r => r.id === key)
    if (record && canApprove(record)) {
      try {
        await request.put(`/api/admin/distribution/withdraws/${record.id}/status`, {
          status: 'approved',
          remark: record.wechatPayoutState ? '批量审核通过，等待微信零钱自动打款' : '批量审核通过，等待实际银行转账'
        })
        record.status = 'approved'
        approvedCount++
      } catch (err) {
        console.error(err)
      }
    }
  }
  if (approvedCount > 0) {
    MessagePlugin.success(`成功批量审核通过 ${approvedCount} 笔提现申请！`)
    fetchWithdraws()
  } else {
    MessagePlugin.info('选中的申请没有处于待审核状态的记录')
  }
  selectedRowKeys.value = []
}

function handleExport() {
  if (filteredRecords.value.length === 0) {
    MessagePlugin.warning('当前无提现记录数据可供导出')
    return
  }
  const headers = [
    '提现单号',
    '推广员姓名',
    '手机号',
    '提现金额',
    '提现方式',
    '收款账号',
    '申请时间',
    '状态',
    '备注/驳回原因'
  ]

  const escapeCsv = (val: any) => {
    if (val === null || val === undefined) return ''
    const str = String(val).replace(/"/g, '""')
    return `"${str}"`
  }

  const rows = filteredRecords.value.map(row => [
    escapeCsv(row.no),
    escapeCsv(row.name),
    escapeCsv(row.phone),
    escapeCsv(`¥${row.amount.toFixed(2)}`),
    escapeCsv(row.method === 'wechat' ? '微信支付' : row.method === 'manual' ? '官方手动提现' : '银行卡'),
    escapeCsv(row.account),
    escapeCsv(row.time),
    escapeCsv(payoutLabel(row) || (row.status === 'paid' ? '已打款' : row.status === 'approved' ? '待打款' : row.status === 'rejected' ? '已驳回' : '待审核')),
    escapeCsv(row.reason || '—')
  ])

  const csvContent = '\uFEFF' + [headers.join(',')].concat(rows.map(r => r.join(','))).join('\n')
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `提现记录报表-${getShanghaiTodayString()}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  MessagePlugin.success('提现记录已成功导出')
}

function getAvatarBg(level: string) {
  if (level === '钻石') return 'linear-gradient(135deg, #8B5CF6, #6D28D9)'
  if (level === '金牌' || level === '黄金') return 'linear-gradient(135deg, #F59E0B, #D97706)'
  if (level === '银牌' || level === '白银') return 'linear-gradient(135deg, #9CA3AF, #6B7280)'
  return 'linear-gradient(135deg, #3B82F6, #1D4ED8)'
}

function formatTime(timeStr: string) {
  try {
    const shanghaiText = formatShanghaiDateTime(timeStr)
    const parts = shanghaiText.split(' ')
    const dateParts = parts[0].split('-')
    const month = parseInt(dateParts[1])
    const day = parseInt(dateParts[2])
    const time = parts[1].substring(0, 5)
    return `${month}/${day} ${time}`
  } catch (e) {
    return timeStr
  }
}

function formatAccount(row: WithdrawApply) {
  if (row.method === 'wechat') {
    return row.name
  }
  if (row.method === 'manual') {
    return '无需银行卡信息'
  }
  const bank = row.bankName || '银行卡'
  const acc = row.account
  const last4 = acc.substring(acc.length - 4)
  return `${bank} ****${last4}`
}

const operationColumnWidth = computed(() => {
  const needsSpace = paginatedRecords.value.some(row =>
    row.status === 'pending' || row.status === 'approved' || Boolean(payoutLabel(row))
  )
  return needsSpace ? '160px' : '80px'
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
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">提现审核</div>
        <div class="page-title-sub">审核推广员提现申请</div>
      </div>
      <div style="display: flex; gap: 8px; align-items: center;">
        <button v-permission="'withdraw:audit'"
          class="btn btn-primary"
          @click="openManualWithdraw"
        >
          手动提现
        </button>
        <button v-permission="'withdraw:audit'"
          class="btn btn-success"
          @click="handleBatchApprove"
          :disabled="selectedRowKeys.length === 0"
        >
          <AppIcon name="check-circle" />  批量通过
        </button>
        <button v-permission="'withdraw:export'" class="btn btn-outline" @click="handleExport"><AppIcon name="download" />  导出</button>
      </div>
    </div>

    <!-- 统计卡片 -->
    <div class="stat-grid-3">
      <div class="stat-card">
        <div class="stat-card-header">
          <div class="stat-card-icon blue" style="color: #3B6BF5;"><AppIcon name="clock" /></div>
        </div>
        <div class="stat-card-value" style="color: #3B6BF5;">
          {{ pendingCount }}
          <span style="font-size: 14px; font-weight: 500; color: #9CA3AF; margin-left: 2px;">笔</span>
        </div>
        <div class="stat-card-label">待审核申请</div>
      </div>

      <div class="stat-card">
        <div class="stat-card-header">
          <div class="stat-card-icon green"><AppIcon name="check-circle" /> </div>
        </div>
        <div class="stat-card-value" style="color: #16A34A;">
          {{ todayApproved }}
          <span style="font-size: 14px; font-weight: 500; color: #9CA3AF; margin-left: 2px;">笔</span>
        </div>
        <div class="stat-card-label">今日已通过</div>
      </div>

      <div class="stat-card">
        <div class="stat-card-header">
          <div class="stat-card-icon gold"><AppIcon name="money" /> </div>
        </div>
        <div class="stat-card-value" style="color: #F5A623;">
          {{ todayPaid.toFixed(2) }}
          <span style="font-size: 14px; font-weight: 500; color: #9CA3AF; margin-left: 2px;">元</span>
        </div>
        <div class="stat-card-label">今日发放金额</div>
      </div>
    </div>

    <div v-if="isMobile" class="mobile-withdraw-actions">
      <button v-permission="'withdraw:audit'" class="btn btn-primary" @click="openManualWithdraw">
        手动提现
      </button>
      <button
        v-permission="'withdraw:audit'"
        class="btn btn-success"
        :disabled="selectedRowKeys.length === 0"
        @click="handleBatchApprove"
      >
        <AppIcon name="check-circle" /> 批量通过<span v-if="selectedRowKeys.length">({{ selectedRowKeys.length }})</span>
      </button>
      <button v-permission="'withdraw:export'" class="btn btn-outline" @click="handleExport">
        <AppIcon name="download" /> 导出
      </button>
    </div>

    <!-- Data Panel -->
    <div class="panel">
      <!-- Filter Bar -->
      <div class="filter-bar">
        <div class="filter-tabs">
          <div
            class="filter-tab"
            :class="{ active: activeTab === 'pending' }"
            @click="activeTab = 'pending'"
          >
            待审核 <span style="opacity: 0.6; margin-left: 4px;">{{ pendingCount }}</span>
          </div>
          <div
            class="filter-tab"
            :class="{ active: activeTab === 'approved' }"
            @click="activeTab = 'approved'"
          >
            待打款
          </div>
          <div class="filter-tab" :class="{ active: activeTab === 'paid' }" @click="activeTab = 'paid'">已打款</div>
          <div
            class="filter-tab"
            :class="{ active: activeTab === 'rejected' }"
            @click="activeTab = 'rejected'"
          >
            已拒绝
          </div>
          <div
            class="filter-tab"
            :class="{ active: activeTab === 'all' }"
            @click="activeTab = 'all'"
          >
            全部
          </div>
        </div>

        <input
          v-if="!isMobile"
          type="text"
          v-model="searchKeyword"
          class="filter-input"
          placeholder="搜索姓名/手机号/单号"
          style="width: 210px;"
        >
        <div v-else class="mobile-search-filter-row">
          <t-input
            v-model="searchKeyword"
            name="withdraw-search-keyword"
            placeholder="搜索姓名/手机号/单号"
            autocomplete="off"
            clearable
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
        </div>
      </div>

      <!-- Data Table -->
      <div class="panel-body" style="padding: 0;">
        <table v-if="!isMobile" class="data-table" v-resizable>
          <thead>
            <tr>
              <th style="width: 50px; text-align: center;">
                <input
                  type="checkbox"
                  :checked="isAllSelected"
                  @change="toggleSelectAll"
                >
              </th>
              <th>申请单号</th>
              <th>推广员</th>
              <th>提现金额</th>
              <th>手续费</th>
              <th>到账金额</th>
              <th>账户</th>
              <th>申请时间</th>
              <th :style="{ width: operationColumnWidth, minWidth: operationColumnWidth, textAlign: 'right' }">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in paginatedRecords" :key="row.id">
              <td style="text-align: center;">
                <input
                  type="checkbox"
                  :checked="selectedRowKeys.includes(row.id)"
                  @change="toggleSelect(row.id)"
                  :disabled="!canApprove(row)"
                >
              </td>
              <td class="id">{{ row.no }}</td>
              <td>
                <div class="name-cell" style="min-width: 0; overflow: hidden; display: flex; align-items: center; gap: 8px;">
                  <div class="avatar-sm" :style="{ background: getAvatarBg(row.level), flexShrink: 0 }">
                    {{ row.name.substring(0, 1) }}
                  </div>
                  <div style="min-width: 0; overflow: hidden; display: flex; flex-direction: column;">
                    <div style="font-weight: 600; color: #1F2937; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">{{ row.name }}</div>
                    <div style="font-size: 11px; color: #9CA3AF; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">{{ row.phone }}</div>
                  </div>
                </div>
              </td>
              <td style="font-weight: 700;">¥{{ row.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</td>
              <td style="color: #9CA3AF;">¥{{ row.fee.toFixed(2) }}</td>
              <td style="font-weight: 700; color: #16A34A;">¥{{ row.actualAmount.toFixed(2) }}</td>
              <td>
                <div style="font-size: 12px;">
                  <div style="font-weight: 500; color: #374151;">{{ row.method === 'wechat' ? '微信零钱' : row.method === 'manual' ? '官方手动提现' : '银行卡' }}</div>
                  <div style="color: #9CA3AF;">{{ formatAccount(row) }}</div>
                </div>
              </td>
              <td style="font-size: 12px; color: #9CA3AF;">{{ formatTime(row.time) }}</td>
              <td style="text-align: right;">
                <div class="actions" style="justify-content: flex-end;">
                  <template v-if="row.status === 'pending'">
                    <button v-if="canApprove(row)" v-permission="'withdraw:audit'" class="btn btn-xs btn-success" @click="openApprove(row)">通过</button>
                    <button v-permission="'withdraw:audit'" class="btn btn-xs btn-danger" @click="openReject(row)">拒绝</button>
                  </template>
                  <template v-else-if="payoutLabel(row)">
                    <t-tooltip :content="[row.wechatBillNo, row.wechatReference, row.wechatLastError].filter(Boolean).join(' · ')">
                      <span class="status-tag" :class="row.status === 'paid' ? 'green' : row.status === 'rejected' ? 'red' : 'gray'">{{ payoutLabel(row) }}</span>
                    </t-tooltip>
                  </template>
                  <template v-else-if="row.status === 'approved' && (row.method === 'bank' || row.method === 'manual')">
                    <button v-if="row.method === 'bank'" v-permission="'withdraw:account'" class="btn btn-xs btn-outline" @click="openAccount(row)">收款账户</button>
                    <button v-permission="'withdraw:paid'" class="btn btn-xs btn-outline" @click="openPaid(row)">登记打款</button>
                  </template>
                  <template v-else-if="row.status === 'paid'">
                    <span class="status-tag green">已打款</span>
                  </template>
                  <template v-else-if="row.status === 'rejected'">
                    <t-tooltip :content="'驳回原因：' + (row.reason || '无')">
                      <span class="status-tag gray" style="cursor: help;">已拒绝</span>
                    </t-tooltip>
                  </template>
                </div>
              </td>
            </tr>
            <tr v-if="paginatedRecords.length === 0">
              <td colspan="9" style="text-align: center; color: #9CA3AF; padding: 40px 0;">暂无匹配的提现记录数据</td>
            </tr>
          </tbody>
        </table>
        <MobilePullList
          v-else
          :has-more="mobileHasMore"
          :item-count="mobileRecords.length"
          :on-refresh="handleMobileRefresh"
          :on-load-more="handleMobileLoadMore"
        >
          <div class="mobile-card-list">
            <div v-for="row in mobileRecords" :key="row.id" class="mobile-card">
            <div class="mobile-card-head">
              <label style="display: flex; align-items: center; gap: 10px;">
                <input type="checkbox" :checked="selectedRowKeys.includes(row.id)" :disabled="!canApprove(row)" @change="toggleSelect(row.id)">
                <div>
                  <div class="mobile-card-title">{{ row.name }}</div>
                  <div class="mobile-card-sub" style="font-family: monospace;">{{ row.no }} · {{ row.phone }}</div>
                </div>
              </label>
              <span class="status-tag" :class="row.status === 'paid' ? 'green' : row.status === 'rejected' ? 'red' : row.status === 'approved' ? 'blue' : 'amber'">
                {{ payoutLabel(row) || (row.status === 'paid' ? '已打款' : row.status === 'rejected' ? '已拒绝' : row.status === 'approved' ? '待打款' : '待审核') }}
              </span>
            </div>
            <div class="mobile-card-body">
              <div class="mobile-card-row"><span>提现 / 到账</span><strong>¥{{ row.amount.toFixed(2) }} → ¥{{ row.actualAmount.toFixed(2) }}</strong></div>
              <div class="mobile-card-row"><span>收款方式</span><span>{{ row.method === 'wechat' ? '微信零钱' : row.method === 'manual' ? '官方手动提现' : '银行卡' }} · {{ formatAccount(row) }}</span></div>
              <div class="mobile-card-row"><span>申请时间</span><span>{{ formatTime(row.time) }}</span></div>
            </div>
            <div class="mobile-card-actions">
              <template v-if="row.status === 'pending'">
                <button v-if="canApprove(row)" v-permission="'withdraw:audit'" class="btn btn-xs btn-success" @click="openApprove(row)">通过</button>
                <button v-permission="'withdraw:audit'" class="btn btn-xs btn-danger" @click="openReject(row)">拒绝</button>
              </template>
              <template v-else-if="row.status === 'approved' && (row.method === 'bank' || row.method === 'manual')">
                <button v-if="row.method === 'bank'" v-permission="'withdraw:account'" class="btn btn-xs btn-outline" @click="openAccount(row)">收款账户</button>
                <button v-permission="'withdraw:paid'" class="btn btn-xs btn-outline" @click="openPaid(row)">登记打款</button>
              </template>
            </div>
          </div>
            <div v-if="mobileRecords.length === 0" class="mobile-card-empty">暂无匹配的提现记录数据</div>
          </div>
        </MobilePullList>
      </div>

      <!-- Pagination Footer -->
      <div v-if="!isMobile" class="pagination-footer">
        <t-pagination
          v-model:current="currentPage"
          v-model:pageSize="pageSize"
          :total="filteredRecords.length"
          :pageSizeOptions="[30, 60, 100]"
          style="border: none; padding: 0;"
        />
      </div>
    </div>

    <!-- Approve Dialog -->
    <t-dialog
      v-model:visible="approveVisible"
      header="同意提现申请"
      @confirm="confirmApprove"
    >
      <div v-if="selectedRecord" style="padding: 8px 0;">
        <p style="margin-bottom: 12px; font-size: 14px; color: #4B5563;">{{ selectedRecord.wechatPayoutState ? '审核通过后，系统将自动转账至用户已授权的微信零钱。' : '审核通过后等待银行转账，实际打款完成后请登记转账流水号。' }}</p>
        <t-descriptions bordered size="small" :column="1">
          <t-descriptions-item label="单号">{{ selectedRecord.no }}</t-descriptions-item>
          <t-descriptions-item label="推广员">{{ selectedRecord.name }} ({{ selectedRecord.level }})</t-descriptions-item>
          <t-descriptions-item label="提现金额"><strong>¥{{ selectedRecord.amount.toFixed(2) }}</strong></t-descriptions-item>
          <t-descriptions-item label="手续费"><span style="color: #9CA3AF;">¥{{ selectedRecord.fee.toFixed(2) }}</span></t-descriptions-item>
          <t-descriptions-item label="实际到账"><strong style="color: #16A34A;">¥{{ selectedRecord.actualAmount.toFixed(2) }}</strong></t-descriptions-item>
          <t-descriptions-item label="收款账号">{{ formatAccount(selectedRecord) }} ({{ selectedRecord.method === 'wechat' ? '微信' : '银行卡' }})</t-descriptions-item>
        </t-descriptions>
      </div>
    </t-dialog>

    <t-dialog v-model:visible="paidVisible" header="登记实际银行转账" @confirm="confirmPaid" @close="transferAccount = null">
      <div v-if="selectedRecord">
        <p v-if="transferAccount">{{ transferAccount.bankName }} · {{ transferAccount.accountName }}</p>
        <p v-if="transferAccount">{{ transferAccount.accountNo }}</p>
        <p>实际转账金额 ¥{{ selectedRecord.actualAmount.toFixed(2) }}</p>
        <t-input v-model="transferReference" placeholder="银行转账成功流水号" :maxlength="120" />
      </div>
    </t-dialog>

    <t-dialog v-model:visible="accountVisible" header="收款账户" :footer="false">
      <div v-if="transferAccount"><p>{{ transferAccount.bankName }} · {{ transferAccount.accountName }}</p><p>{{ transferAccount.accountNo }}</p></div>
    </t-dialog>
    <!-- Reject Dialog -->
    <t-dialog
      v-model:visible="rejectVisible"
      header="驳回提现申请"
      @confirm="confirmReject"
    >
      <div v-if="selectedRecord" style="padding: 8px 0;">
        <p style="margin-bottom: 12px; font-size: 14px; color: #4B5563;">
          您确定要驳回 <strong>{{ selectedRecord.name }}</strong> 的 <strong>¥{{ selectedRecord.amount.toFixed(2) }}</strong> 提现申请吗？
        </p>
        <t-textarea
          v-model="rejectReason"
          placeholder="请输入驳回原因（必填，用户将在小程序端可见）"
          :autosize="{ minRows: 3, maxRows: 6 }"
        />
      </div>
    </t-dialog>
    <!-- Manual Batch Withdraw Dialog -->
    <t-dialog
      v-model:visible="manualVisible"
      header="官方手动提现"
      width="860px"
      :footer="false"
    >
      <div v-if="manualResult" class="manual-result-body">
        <div class="manual-result-summary">
          <div class="manual-result-title">
            {{ manualResult.mode === 'paid' ? '手动提现已直接通过并打款' : '手动提现已提交为待审核' }}
          </div>
          <div class="manual-summary-bar" style="margin-top: 12px;">
            <div class="manual-summary-stat">
              <span>提现人数</span>
              <strong>{{ manualResult.count }} 人</strong>
            </div>
            <div class="manual-summary-stat manual-summary-stat--highlight">
              <span>本次提现总额</span>
              <strong>¥{{ manualResult.totalYuan.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</strong>
            </div>
          </div>
        </div>
        <div class="manual-footer" style="justify-content: flex-end;">
          <button type="button" class="btn btn-outline" @click="exportManualExcel">
            导出表格 (.xlsx)
          </button>
          <button type="button" class="btn btn-primary" @click="manualVisible = false">
            完成
          </button>
        </div>
      </div>

      <div v-else class="manual-withdraw-body">
        <div class="manual-summary-bar">
          <div class="manual-summary-stat">
            <span>已选推广员</span>
            <strong>{{ manualSelectedItems.length }} 人</strong>
          </div>
          <div class="manual-summary-stat manual-summary-stat--highlight">
            <span>本次提现总额</span>
            <strong>¥{{ manualTotalYuan.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}</strong>
          </div>
        </div>

        <div class="manual-toolbar">
          <t-input
            v-model="manualSearch"
            placeholder="搜索推广员姓名 / 手机号 / ID"
            clearable
            style="width: 260px;"
          />
          <t-input
            v-model="manualRemark"
            placeholder="备注（可选）"
            :maxlength="200"
            style="flex: 1;"
          />
        </div>

        <div class="manual-table-wrap">
          <t-loading :loading="manualLoading">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width: 44px; text-align: center;">
                    <input type="checkbox" :checked="isAllManualSelected" @change="toggleManualSelectAll">
                  </th>
                  <th>推广员</th>
                  <th>类型</th>
                  <th>手机号</th>
                  <th>可提现余额</th>
                  <th style="width: 170px;">本次提现金额（元）</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in filteredManualCandidates" :key="item.id">
                  <td style="text-align: center;">
                    <input
                      type="checkbox"
                      :checked="manualSelectedIds.includes(item.id)"
                      @change="toggleManualSelect(item.id)"
                    >
                  </td>
                  <td>
                    <div style="font-weight: 600; color: #1F2937;">{{ item.nickname }}</div>
                    <div style="font-size: 11px; color: #9CA3AF;">ID: {{ item.id }}</div>
                  </td>
                  <td>
                    <span class="status-tag" :class="item.source_type === 'backend' ? 'blue' : 'gray'">
                      {{ item.source_type === 'backend' ? '后台推广员' : '小程序推广员' }}
                    </span>
                  </td>
                  <td>{{ item.phone || '—' }}</td>
                  <td style="font-weight: 600; color: #16A34A;">¥{{ (item.available_commission / 100).toFixed(2) }}</td>
                  <td>
                    <t-input-number
                      v-model="item.withdrawYuan"
                      size="small"
                      :min="0.01"
                      :max="Number((item.available_commission / 100).toFixed(2))"
                      :decimal-places="2"
                      theme="normal"
                      style="width: 140px;"
                    />
                  </td>
                </tr>
                <tr v-if="!manualLoading && filteredManualCandidates.length === 0">
                  <td colspan="6" style="text-align: center; color: #9CA3AF; padding: 32px 0;">
                    暂无可提现余额大于 0 的推广员
                  </td>
                </tr>
              </tbody>
            </table>
          </t-loading>
        </div>

        <div class="manual-footer" style="justify-content: flex-end;">
          <button type="button" class="btn btn-outline" @click="manualVisible = false">取消</button>
          <button
            type="button"
            class="btn btn-outline"
            :disabled="manualSubmitting || manualSelectedItems.length === 0"
            @click="submitManualWithdraw('pending')"
          >
            {{ manualSubmitting ? '提交中...' : '提交为待审核' }}
          </button>
          <button
            v-if="hasPermission('withdraw:paid')"
            type="button"
            class="btn btn-primary"
            :disabled="manualSubmitting || manualSelectedItems.length === 0"
            @click="submitManualWithdraw('paid')"
          >
            {{ manualSubmitting ? '提交中...' : '直接通过提现' }}
          </button>
        </div>
      </div>
    </t-dialog>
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
.filter-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid #F3F4F6;
  background: #fff;
}

/* Button styles matching mockup global CSS */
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
.btn-primary {
  background: #3B6BF5;
  color: #fff;
}
.btn-primary:hover:not(:disabled) {
  background: #2554DB;
}
.btn-primary:disabled {
  background: #93C5FD;
  color: #fff;
  cursor: not-allowed;
}
.manual-withdraw-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.manual-summary-bar {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  padding: 12px 16px;
  border-radius: 10px;
  background: #F8FAFC;
  border: 1px solid #E2E8F0;
}
.manual-result-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.manual-result-title {
  font-size: 15px;
  font-weight: 600;
  color: #16A34A;
}
.manual-summary-stat {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.manual-summary-stat span {
  font-size: 12px;
  color: #64748B;
}
.manual-summary-stat strong {
  font-size: 20px;
  font-weight: 700;
  color: #0F172A;
}
.manual-summary-stat--highlight strong {
  color: #2563EB;
}
.manual-toolbar {
  display: flex;
  gap: 10px;
  align-items: center;
}
.manual-table-wrap {
  max-height: 360px;
  overflow-y: auto;
  border: 1px solid #E5E7EB;
  border-radius: 8px;
}
.manual-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding-top: 6px;
}
.btn-success {
  background: #16A34A;
  color: #fff;
}
.btn-success:hover {
  background: #15803D;
}
.btn-success:disabled {
  background: #A7F3D0;
  color: #fff;
  cursor: not-allowed;
}
.btn-danger {
  background: #EF4444;
  color: #fff;
}
.btn-danger:hover {
  background: #DC2626;
}
.btn-sm {
  padding: 5px 12px;
  font-size: 12px;
}

/* Filter components */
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
  white-space: nowrap;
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
.status-tag.red {
  background: #fef2f2;
  color: #ef4444;
}
.status-tag.red::before {
  background: #f87171;
}

/* KPI Cards Layout */
.stat-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 16px;
  margin-bottom: 24px;
}
.stat-card {
  background: #fff;
  border-radius: 12px;
  padding: 20px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
}
.stat-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.stat-card-icon {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
}
.stat-card-icon.gold { background: #FFFBEB; }
.stat-card-icon.blue { background: #EEF4FF; }
.stat-card-icon.green { background: #ECFDF5; }

.stat-card-value {
  font-size: 26px;
  font-weight: 800;
  color: #1F2937;
}
.stat-card-label {
  font-size: 12px;
  color: #9CA3AF;
  margin-top: 4px;
}
@media (max-width: 768px) {
  .stat-grid-3 {
    gap: 8px;
    margin-bottom: 0;
  }
  .stat-card {
    padding: 12px 10px;
  }
  .stat-card-header {
    margin-bottom: 8px;
  }
  .stat-card-icon {
    width: 32px;
    height: 32px;
    border-radius: 9px;
    font-size: 16px;
  }
  .stat-card-value {
    font-size: 18px;
    line-height: 1.2;
  }
  .stat-card-label {
    font-size: 11.5px;
    margin-top: 4px;
  }
  .mobile-withdraw-actions {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .mobile-withdraw-actions .btn {
    width: 100%;
    height: 36px;
    padding: 0 8px;
    font-size: 12.5px;
    justify-content: center;
    white-space: nowrap;
    border-radius: 10px;
  }
  .mobile-withdraw-actions .btn:disabled {
    background: #E2E8F0 !important;
    color: #94A3B8 !important;
    border-color: #E2E8F0 !important;
    opacity: 1 !important;
  }
  .panel {
    background: transparent !important;
    border: none !important;
    box-shadow: none !important;
  }
  .mobile-card-empty {
    background: #FFFFFF;
    border: 1px solid #EEF2F7;
    border-radius: 12px;
    padding: 48px 16px;
    text-align: center;
    color: #94A3B8;
    font-size: 13.5px;
  }
  .manual-toolbar {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .manual-toolbar > * {
    width: 100% !important;
  }
  .manual-table-wrap {
    max-width: 100%;
    overflow-x: auto;
  }
}
</style>
