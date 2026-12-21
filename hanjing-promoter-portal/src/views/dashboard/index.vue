<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { brandPromoterQr } from '@/utils/promoterQr'
import { formatShanghaiDateTime } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'

const { isMobile } = useIsMobile()

const promoter = ref({
  nickname: '',
  phone: '',
  levelLabel: '',
  inviteCode: ''
})

const overview = ref({
  referredPatientCount: 0,
  referredAppointmentCount: 0,
  referralNewCount: 0,
  referralExistingCount: 0,
  totalOrders: 0,
  totalSales: 0,
  availableCommission: 0,
  totalCommission: 0,
  withdrawnAmount: 0,
  frozenCommission: 0,
  pendingWithdrawAmount: 0,
  reconciliationRequired: false
})

const commissions = ref<any[]>([])
const loading = ref(true)
const loadError = ref(false)
const qrImage = ref('')
const qrLoading = ref(false)
const qrError = ref('')
const showPhone = ref(false)

function commissionStatusLabel(status: string) {
  if (status === 'settled') return '已结算'
  if (status === 'refunded') return '已退款'
  return '待结算'
}

function commissionStatusClass(status: string) {
  if (status === 'settled') return 'green'
  if (status === 'refunded') return 'red'
  return 'gold'
}

function maskPhone(phone: string) {
  const cleaned = String(phone || '').trim()
  if (!cleaned) return '未绑定手机号'
  return cleaned.length >= 7 ? `${cleaned.slice(0, 3)}****${cleaned.slice(-4)}` : cleaned
}

async function loadQr() {
  if (qrLoading.value) return
  qrLoading.value = true
  qrError.value = ''
  try {
    const res:any = await request.get('/api/promoter/qr')
    if (!res.data?.image) throw new Error('Missing QR image')
    qrImage.value = await brandPromoterQr(res.data.image)
  } catch {
    qrImage.value = ''
    qrError.value = '小程序码暂时无法获取'
  }
  finally { qrLoading.value = false }
}

function downloadQr() {
  if (!qrImage.value) return
  const link = document.createElement('a')
  link.href = qrImage.value
  link.download = `${promoter.value.nickname || '推广员'}-预约推广小程序码.png`
  document.body.appendChild(link)
  link.click()
  link.remove()
  MessagePlugin.success('小程序码已下载')
}

function yuan(value: number) {
  return (Number(value || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

async function loadData() {
  loading.value = true
  loadError.value = false
  try {
    const res: any = await request.get('/api/promoter/dashboard')
    if (!res.data?.promoter || !res.data?.summary) throw new Error('Incomplete dashboard response')
    promoter.value = res.data.promoter
    overview.value = res.data.summary
    commissions.value = res.data.recentCommissions || []
  } catch (_error) {
    loadError.value = true
    MessagePlugin.error('加载推广概览失败')
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  loadData()
  loadQr()
})
</script>

<template>
  <div class="page-container">
    <div v-if="loading" class="page-loading-box"><t-loading size="small" text="加载中..." /></div>
    <t-alert v-else-if="loadError" theme="error" message="推广数据加载失败，当前无法确认余额，请稍后重试。" />
    <template v-else>
    <t-alert v-if="overview.reconciliationRequired" theme="warning" message="佣金账务待核对，提现暂不可用，请联系运营人员。" />
    <div class="hero-card">
      <div class="hero-profile">
        <div class="hero-title-row">
          <div class="hero-title">{{ promoter.nickname || '推广员' }}</div>
          <span class="hero-role-badge">{{ promoter.levelLabel || '推广员' }}</span>
        </div>
        <div class="hero-sub">
          邀请码 {{ promoter.inviteCode || '—' }}
        </div>
        <div class="hero-phone-row">
          <span class="hero-phone-text">{{ showPhone ? promoter.phone : maskPhone(promoter.phone) }}</span>
          <button
            v-if="promoter.phone"
            type="button"
            class="phone-toggle-btn"
            :aria-label="showPhone ? '隐藏手机号' : '查看手机号'"
            :title="showPhone ? '隐藏手机号' : '查看手机号'"
            @click="showPhone = !showPhone"
          >
            <svg v-if="showPhone" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
              <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
              <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/>
              <line x1="1" y1="1" x2="23" y2="23"/>
            </svg>
            <svg v-else viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="hero-qr" aria-label="预约推广小程序码">
        <div class="qr-preview">
          <img v-if="qrImage" :src="qrImage" alt="预约推广小程序码" />
          <t-loading v-else-if="qrLoading" size="small" text="获取中" />
          <div v-else class="qr-error">
            <span>{{ qrError || '暂无小程序码' }}</span>
            <button type="button" @click="loadQr">重新获取</button>
          </div>
        </div>
        <div class="qr-actions">
          <strong>预约推广小程序码</strong>
          <span>患者扫码后进入预约流程</span>
          <t-button class="qr-download-btn" size="small" variant="outline" :disabled="!qrImage" @click="downloadQr">下载小程序码</t-button>
        </div>
      </div>
    </div>

    <div class="stat-grid">
      <div class="stat-card stat-card--highlight">
        <div class="stat-card-label">可提现佣金</div>
        <div class="stat-card-value">¥{{ yuan(overview.availableCommission) }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-card-label">推荐患者数</div>
        <div class="stat-card-value">{{ overview.referredPatientCount }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-card-label">累计推广订单</div>
        <div class="stat-card-value">{{ overview.totalOrders }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-card-label">累计销售额</div>
        <div class="stat-card-value">¥{{ yuan(overview.totalSales) }}</div>
      </div>
      <div class="stat-card">
        <div class="stat-card-label">累计佣金</div>
        <div class="stat-card-value">¥{{ yuan(overview.totalCommission) }}</div>
      </div>
    </div>

    <div class="dashboard-grid">
      <section class="panel">
        <div class="panel-header">
          <div class="panel-title">我的推广数据</div>
        </div>
        <div class="summary-grid">
          <div class="summary-item">
            <span>推荐预约数</span>
            <strong>{{ overview.referredAppointmentCount }}</strong>
          </div>
          <div class="summary-item">
            <span>新客推荐成单</span>
            <strong>{{ overview.referralNewCount }}</strong>
          </div>
          <div class="summary-item">
            <span>老客推荐成单</span>
            <strong>{{ overview.referralExistingCount }}</strong>
          </div>
          <div class="summary-item">
            <span>冻结佣金</span>
            <strong>¥{{ yuan(overview.frozenCommission) }}</strong>
          </div>
          <div class="summary-item">
            <span>累计提现</span>
            <strong>¥{{ yuan(overview.withdrawnAmount) }}</strong>
          </div>
          <div class="summary-item">
            <span>提现处理中</span>
            <strong>¥{{ yuan(overview.pendingWithdrawAmount) }}</strong>
          </div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header commission-header">
          <div class="panel-title">近期佣金动态</div>
          <span class="panel-count">近 {{ Math.min(commissions.length, 8) }} 笔</span>
        </div>
        <div class="panel-body" style="padding: 0;">
          <table v-if="!isMobile" class="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>患者</th>
                <th>订单号</th>
                <th>订单金额</th>
                <th>佣金</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in commissions.slice(0, 8)" :key="item.id">
                <td>{{ formatShanghaiDateTime(item.created_at, false) }}</td>
                <td>{{ item.patient_name || '—' }}</td>
                <td style="font-family: monospace;">{{ item.order_no || '—' }}</td>
                <td>¥{{ yuan(item.order_amount) }}</td>
                <td :style="{ color: item.status === 'refunded' ? '#9ca3af' : '#1a9d5c', fontWeight: 700, textDecoration: item.status === 'refunded' ? 'line-through' : 'none' }">+¥{{ yuan(item.commission_amount) }}</td>
                <td><span class="status-tag" :class="commissionStatusClass(item.status)">{{ commissionStatusLabel(item.status) }}</span></td>
              </tr>
              <tr v-if="commissions.length === 0">
                <td colspan="6" class="empty-cell">暂无佣金流水</td>
              </tr>
            </tbody>
          </table>
          <div v-else class="mobile-inline-list">
            <div v-for="item in commissions.slice(0, 8)" :key="item.id" class="mobile-inline-item">
              <div class="mobile-inline-top">
                <div class="mobile-inline-main">
                  <strong class="mobile-inline-title">{{ item.patient_name || '未记录患者' }}</strong>
                  <span v-if="item.order_no" class="mobile-inline-order">{{ item.order_no }}</span>
                </div>
                <span class="status-tag" :class="commissionStatusClass(item.status)">{{ commissionStatusLabel(item.status) }}</span>
              </div>
              <div class="mobile-inline-bottom">
                <span class="mobile-inline-sub">{{ formatShanghaiDateTime(item.created_at, false) }} · 订单 ¥{{ yuan(item.order_amount) }}</span>
                <strong class="mobile-inline-commission" :class="{ refunded: item.status === 'refunded' }">+¥{{ yuan(item.commission_amount) }}</strong>
              </div>
            </div>
            <div v-if="commissions.length === 0" class="mobile-empty-box">暂无佣金流水</div>
          </div>
        </div>
      </section>
    </div>
    </template>
  </div>
</template>

<style scoped>
.hero-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  background: linear-gradient(135deg, #0f172a, #1d4ed8);
  border-radius: 12px;
  padding: 20px;
  color: #fff;
}

.hero-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.hero-title {
  font-size: 20px;
  font-weight: 700;
}

.hero-role-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 12px;
  font-weight: 500;
}

.hero-profile {
  min-width: 0;
  flex: 1;
}

.hero-sub {
  margin-top: 8px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.78);
}

.hero-phone-row {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.9);
}

.phone-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.8);
  cursor: pointer;
  border-radius: 4px;
}

.phone-toggle-btn:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.12);
}

.qr-download-btn {
  background: #ffffff !important;
  color: #1d4ed8 !important;
  border-color: rgba(255, 255, 255, 0.9) !important;
  font-weight: 600;
}

.qr-download-btn:hover:not(:disabled) {
  background: #eff6ff !important;
  color: #1e40af !important;
}

.qr-download-btn:disabled {
  background: rgba(255, 255, 255, 0.65) !important;
  color: rgba(29, 78, 216, 0.6) !important;
}

.hero-income {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}

.hero-qr {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 14px 10px 10px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.1);
}

.qr-preview {
  width: 104px;
  height: 104px;
  flex: 0 0 104px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 8px;
  background: #fff;
}

.qr-preview img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.qr-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 8px;
  color: #64748b;
  text-align: center;
  font-size: 12px;
}

.qr-error button {
  border: 0;
  padding: 0;
  color: #2563eb;
  background: transparent;
  cursor: pointer;
  font-size: 12px;
}

.qr-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.qr-actions strong {
  font-size: 14px;
}

.qr-actions span {
  color: rgba(255, 255, 255, 0.72);
  font-size: 12px;
  white-space: nowrap;
}

.qr-actions :deep(.t-button--variant-outline) {
  border-color: rgba(255, 255, 255, 0.72);
  color: #fff;
}

.hero-income span {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.74);
}

.hero-income strong {
  font-size: 26px;
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 16px;
}

.stat-card--highlight .stat-card-value {
  color: #1d4ed8;
}

.stat-card {
  background: #fff;
  border-radius: 12px;
  padding: 20px;
  border: 1px solid #e5e7eb;
  box-shadow: 0 1px 3px rgba(0,0,0,0.05);
}

.stat-card-label {
  font-size: 13px;
  color: #94a3b8;
}

.stat-card-value {
  font-size: 28px;
  font-weight: 700;
  color: #111827;
  margin-top: 12px;
}

.dashboard-grid {
  display: grid;
  grid-template-columns: 1fr 1.2fr;
  gap: 16px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  padding: 20px;
}

.summary-item {
  background: #f8fafc;
  border-radius: 8px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.summary-item span {
  font-size: 13px;
  color: #94a3b8;
}

.summary-item strong {
  font-size: 22px;
  color: #111827;
}

.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #e5e7eb;
  overflow: hidden;
  box-shadow: 0 1px 3px rgba(0,0,0,0.05);
}

.panel-header {
  padding: 16px 20px;
  border-bottom: 1px solid #f3f4f6;
}

.panel-title {
  font-size: 16px;
  font-weight: 600;
  color: #1f2937;
}

.empty-cell {
  text-align: center;
  color: #94a3b8;
  padding: 34px 0;
}

@media (max-width: 960px) {
  .hero-card {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .hero-profile {
    flex-basis: calc(100% - 150px);
  }

  .hero-qr {
    order: 3;
    width: 100%;
    box-sizing: border-box;
  }
}

@media (max-width: 560px) {
  .hero-profile {
    flex-basis: 100%;
  }

  .hero-income {
    align-items: flex-start;
  }

  .hero-qr {
    align-items: flex-start;
  }

  .qr-preview {
    width: 88px;
    height: 88px;
    flex-basis: 88px;
  }

  .qr-actions span {
    white-space: normal;
  }
}

@media (max-width: 768px) {
  .hero-card {
    padding: 14px;
    border-radius: 16px;
    gap: 12px;
  }

  .stat-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .stat-card-value {
    font-size: 22px;
    margin-top: 8px;
  }

  .dashboard-grid {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .summary-grid {
    gap: 10px;
    padding: 12px 0 0;
  }

  .empty-cell {
    justify-content: center !important;
    text-align: center !important;
  }

  .mobile-inline-list {
    display: flex;
    flex-direction: column;
  }

  .mobile-inline-item {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 11px 0;
    border-bottom: 1px solid #f1f5f9;
  }

  .mobile-inline-item:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }

  .mobile-inline-top,
  .mobile-inline-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .mobile-inline-main {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    flex-wrap: wrap;
  }

  .mobile-inline-title {
    font-size: 14px;
    font-weight: 600;
    color: #1e293b;
  }

  .mobile-inline-order {
    font-size: 12px;
    color: #94a3b8;
    font-family: monospace;
  }

  .mobile-inline-sub {
    font-size: 12px;
    color: #64748b;
  }

  .mobile-inline-commission {
    font-size: 14px;
    font-weight: 700;
    color: #16a34a;
    flex-shrink: 0;
  }

  .mobile-inline-commission.refunded {
    color: #9ca3af;
    text-decoration: line-through;
  }

  .mobile-empty-box {
    text-align: center;
    color: #94a3b8;
    font-size: 13px;
    padding: 24px 12px;
  }
}

.commission-header {
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: space-between !important;
  gap: 8px;
}

.panel-count {
  font-size: 12px;
  font-weight: 500;
  color: #94a3b8;
  flex-shrink: 0;
}

.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  flex-shrink: 0;
}

.status-tag::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.status-tag.green {
  background: #ecfdf5;
  color: #059669;
}

.status-tag.green::before {
  background: #10b981;
}

.status-tag.gold {
  background: #fffbeb;
  color: #d97706;
}

.status-tag.gold::before {
  background: #f59e0b;
}

.status-tag.red {
  background: #fef2f2;
  color: #dc2626;
}

.status-tag.red::before {
  background: #ef4444;
}
</style>
