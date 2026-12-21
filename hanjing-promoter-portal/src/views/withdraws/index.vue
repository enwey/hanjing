<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { formatShanghaiDateTime } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'
import { useMobileClientList } from '@/composables/useMobileClientList'
import MobilePullList from '@/components/MobilePullList.vue'

const { isMobile } = useIsMobile()

const status = ref('全部')
const rows = ref<any[]>([])
const summary = ref({
  availableCommission: 0,
  pendingWithdrawAmount: 0,
  withdrawnAmount: 0,
  frozenCommission: 0,
})
const applyVisible = ref(false)
const submitting = ref(false)
const form = ref({amount:0,bankName:'',accountName:'',account:''})

function fillAllAvailable() {
  form.value.amount = Number((Number(summary.value.availableCommission || 0) / 100).toFixed(2))
}
async function submitWithdrawal() {
  if (submitting.value) return
  const amountCents = Math.round(Number(form.value.amount) * 100)
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    MessagePlugin.warning('请输入大于 0 的提现金额')
    return
  }
  if (amountCents > Number(summary.value.availableCommission || 0)) {
    MessagePlugin.warning('提现金额不能超过可提现余额')
    return
  }
  if (!String(form.value.bankName || '').trim() || !String(form.value.accountName || '').trim() || !String(form.value.account || '').trim()) {
    MessagePlugin.warning('请填写完整的收款银行、户名和银行卡号')
    return
  }
  submitting.value = true
  try {
    await request.post('/api/promoter/withdraws', {...form.value, amount: amountCents})
    MessagePlugin.success('提现申请已提交，等待运营审核')
    applyVisible.value = false
    form.value = {amount:0,bankName:'',accountName:'',account:''}
    await loadData()
  } catch (error: any) {
    MessagePlugin.error(error?.response?.data?.message || error?.message || '申请未完成，请检查金额和收款信息')
  }
  finally { submitting.value = false }
}
const statusOptions = [
  { label: '全部状态', value: '全部' },
  { label: '待审核', value: 'pending' },
  { label: '待打款', value: 'approved' },
  { label: '已拒绝', value: 'rejected' },
  { label: '已打款', value: 'paid' }
]

const filteredRows = computed(() => {
  return rows.value.filter((item) => status.value === '全部' || item.status === status.value)
})

function yuan(value: number) {
  return (Number(value || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function statusLabel(value: string) {
  return statusOptions.find((item) => item.value === value)?.label || value || '待审核'
}

async function loadData() {
  try {
    const [withdrawRes, dashboardRes]: any[] = await Promise.all([
      request.get('/api/promoter/withdraws'),
      request.get('/api/promoter/dashboard').catch(() => null),
    ])
    rows.value = withdrawRes.data || []
    if (dashboardRes?.data?.summary) {
      summary.value = {
        availableCommission: Number(dashboardRes.data.summary.availableCommission || 0),
        pendingWithdrawAmount: Number(dashboardRes.data.summary.pendingWithdrawAmount || 0),
        withdrawnAmount: Number(dashboardRes.data.summary.withdrawnAmount || 0),
        frozenCommission: Number(dashboardRes.data.summary.frozenCommission || 0),
      }
    }
  } catch (_error) {
    MessagePlugin.error('加载提现记录失败')
  }
}

onMounted(loadData)

const {
  displayItems: mobileRows,
  mobileHasMore,
  handleMobileRefresh,
  handleMobileLoadMore
} = useMobileClientList(
  isMobile,
  filteredRows,
  filteredRows,
  () => status.value,
  loadData
)
</script>

<template>
  <div class="page-container">
    <t-dialog v-model:visible="applyVisible" header="申请提现" :confirm-btn="{content:'提交申请',loading:submitting}" @confirm="submitWithdrawal">
      <div class="dialog-balance-bar">
        <div>
          <span class="dialog-balance-label">当前可提现金额</span>
          <strong class="dialog-balance-value">¥{{ yuan(summary.availableCommission) }}</strong>
        </div>
        <button
          v-if="summary.availableCommission > 0"
          type="button"
          class="dialog-fill-btn"
          @click="fillAllAvailable"
        >
          全部提现
        </button>
      </div>
      <t-form label-width="90px">
        <t-form-item label="金额（元）"><t-input-number v-model="form.amount" :min="0.01" :decimal-places="2" /></t-form-item>
        <t-form-item label="开户银行"><t-input v-model="form.bankName" :maxlength="100" /></t-form-item>
        <t-form-item label="收款户名"><t-input v-model="form.accountName" :maxlength="100" /></t-form-item>
        <t-form-item label="银行账号"><t-input v-model="form.account" :maxlength="30" /></t-form-item>
      </t-form>
    </t-dialog>
    <div class="page-title-row">
      <div>
        <div class="page-title">我的提现</div>
        <div class="page-title-sub">展示当前推广员本人历史提现记录与处理状态</div>
      </div>
      <t-button @click="applyVisible=true">申请提现</t-button>
    </div>

    <div class="withdraw-stats">
      <div class="withdraw-stat withdraw-stat--highlight">
        <span>可提现金额</span>
        <strong>¥{{ yuan(summary.availableCommission) }}</strong>
      </div>
      <div class="withdraw-stat">
        <span>提现处理中</span>
        <strong>¥{{ yuan(summary.pendingWithdrawAmount) }}</strong>
      </div>
      <div class="withdraw-stat">
        <span>累计已提现</span>
        <strong>¥{{ yuan(summary.withdrawnAmount) }}</strong>
      </div>
      <div class="withdraw-stat">
        <span>冻结佣金</span>
        <strong>¥{{ yuan(summary.frozenCommission) }}</strong>
      </div>
    </div>

    <section class="panel">
      <div class="filter-bar">
        <div class="filter-tabs">
          <button
            v-for="item in statusOptions"
            :key="item.value"
            :class="['filter-tab', status === item.value ? 'active' : '']"
            @click="status = item.value"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <div class="panel-body" style="padding: 0;">
        <table v-if="!isMobile" class="data-table" v-resizable>
          <thead>
            <tr>
              <th>申请时间</th>
              <th>提现金额</th>
              <th>手续费</th>
              <th>实付金额</th>
              <th>提现方式</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in filteredRows" :key="item.id">
              <td>{{ formatShanghaiDateTime(item.createdAt, false) }}</td>
              <td>¥{{ yuan(item.amount) }}</td>
              <td>¥{{ yuan(item.fee) }}</td>
              <td style="font-weight:700;color:#1a9d5c;">{{ item.status === 'paid' ? `¥${yuan(item.actualAmount)}` : '未打款' }}</td>
              <td>{{ item.accountInfo?.method === 'bank' ? '银行卡' : item.accountInfo?.method === 'wechat' ? '微信零钱' : '未记录' }}</td>
              <td>{{ statusLabel(item.status) }}</td>
            </tr>
            <tr v-if="filteredRows.length === 0">
              <td colspan="6" class="empty-cell">暂无提现记录</td>
            </tr>
          </tbody>
        </table>
        <MobilePullList
          v-else
          :has-more="mobileHasMore"
          :item-count="mobileRows.length"
          :on-refresh="handleMobileRefresh"
          :on-load-more="handleMobileLoadMore"
        >
          <div class="mobile-card-list">
            <div v-for="item in mobileRows" :key="item.id" class="mobile-card">
              <div class="mobile-card-head">
                <div>
                  <div class="mobile-card-title">¥{{ yuan(item.amount) }}</div>
                  <div class="mobile-card-sub">{{ formatShanghaiDateTime(item.createdAt, false) }}</div>
                </div>
                <t-tag :theme="item.status === 'paid' ? 'success' : item.status === 'rejected' ? 'danger' : 'warning'" size="small" variant="light">
                  {{ statusLabel(item.status) }}
                </t-tag>
              </div>
              <div class="mobile-card-body">
                <div class="mobile-card-row"><span>实付金额</span><strong style="color:#1a9d5c;">{{ item.status === 'paid' ? `¥${yuan(item.actualAmount)}` : '未打款' }}</strong></div>
                <div class="mobile-card-row"><span>手续费</span><span>¥{{ yuan(item.fee) }}</span></div>
                <div class="mobile-card-row"><span>提现方式</span><span>{{ item.accountInfo?.method === 'bank' ? '银行卡' : item.accountInfo?.method === 'wechat' ? '微信零钱' : '未记录' }}</span></div>
              </div>
            </div>
            <div v-if="mobileRows.length === 0" class="mobile-card-empty">暂无提现记录</div>
          </div>
        </MobilePullList>
      </div>
    </section>
  </div>
</template>

<style scoped>
.withdraw-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}

.withdraw-stat {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #e5e7eb;
  padding: 18px 20px;
  box-shadow: 0 1px 3px rgba(0,0,0,0.05);
}

.withdraw-stat span {
  display: block;
  font-size: 13px;
  color: #64748b;
}

.withdraw-stat strong {
  display: block;
  margin-top: 10px;
  font-size: 24px;
  font-weight: 700;
  color: #111827;
}

.withdraw-stat--highlight strong {
  color: #1d4ed8;
}

.dialog-balance-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  margin-bottom: 16px;
  border-radius: 10px;
  background: #f0f7ff;
  border: 1px solid #dbeafe;
}

.dialog-balance-label {
  font-size: 13px;
  color: #475569;
  margin-right: 8px;
}

.dialog-balance-value {
  font-size: 16px;
  font-weight: 700;
  color: #1d4ed8;
}

.dialog-fill-btn {
  border: 0;
  background: transparent;
  color: #1d4ed8;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  padding: 2px 6px;
}

.dialog-fill-btn:hover {
  text-decoration: underline;
}

.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #e5e7eb;
  overflow: hidden;
  box-shadow: 0 1px 3px rgba(0,0,0,0.05);
}

.page-count {
  font-size: 13px;
  color: #9ca3af;
}

.filter-bar {
  padding: 16px 20px;
  border-bottom: 1px solid #f3f4f6;
}

.filter-tabs {
  display: flex;
  gap: 10px;
}

.filter-tab {
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid #dbe3ef;
  background: #fff;
  color: #64748b;
  cursor: pointer;
  font-size: 13px;
}

.filter-tab.active {
  background: #eef4ff;
  color: #2a52d4;
  border-color: #3b6bf5;
}

.empty-cell {
  text-align: center;
  color: #94a3b8;
  padding: 36px 0;
}

@media (max-width: 768px) {
  .withdraw-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .withdraw-stat {
    padding: 14px;
    border-radius: 16px;
    border: none;
  }

  .withdraw-stat strong {
    font-size: 20px;
    margin-top: 6px;
  }
}
</style>
