<script setup lang="ts">
import { hasPermission } from '@/utils/permission'
import { computed, ref, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import * as echarts from 'echarts'
import { navigateToParent } from '@/utils/routeNavigation'
import request from '@/utils/request'
import { useIsMobile } from '@/composables/useIsMobile'

const { isMobile } = useIsMobile()

const route = useRoute()
const router = useRouter()
const storeId = ref(route.params.id as string || '')
const doctorId = computed(() => typeof route.query.doctor_id === 'string' ? route.query.doctor_id : '')
const storeName = ref('门店')
const selectedYear = ref(new Date().getFullYear())
const yearOptions = computed(() => {
  const curr = new Date().getFullYear()
  return [curr - 2, curr - 1, curr, curr + 1]
})
const selectedMonth = ref(`${new Date().getMonth() + 1}月`)
const selectedMonthNumber = computed(() => Number(selectedMonth.value.replace('月', '')) || new Date().getMonth() + 1)
const reportTitle = computed(() => doctorId.value ? `${doctorName.value || '医生'} · 数据报表` : `${storeName.value} · 数据报表`)
const reportSubtitle = computed(() => `${selectedYear.value}年${selectedMonth.value}`)
const monthOptions = Array.from({ length: 12 }, (_, index) => `${index + 1}月`)
const doctorName = ref('')
const report = ref<any>(null)
const reportLoaded = ref(false)
const reportError = ref('')
const monthReport = computed(() => report.value?.months?.[selectedMonthNumber.value - 1])
const kpis = computed(() => {
  const row = monthReport.value
  return [
    { label: '本月预约', value: row ? String(row.appointments) : '--', icon: 'calendar', color: 'var(--primary-100)', iconColor: 'var(--primary-500)' },
    { label: '本月净收款', value: row ? '¥' + (row.net / 100).toFixed(2) : '--', icon: 'money', color: 'var(--success-100)', iconColor: 'var(--success-500)' },
    { label: '到诊率', value: row?.appointments ? Math.round(row.visits / row.appointments * 100) + '%' : '暂无', icon: 'team', color: '#FFF9E6', iconColor: '#F5A623' },
    { label: '患者评分', value: row?.rating == null ? '暂无' : row.rating.toFixed(1), icon: 'smile', color: 'var(--error-100)', iconColor: 'var(--error-500)' }
  ]
})
const doctorRankings = computed(() => (monthReport.value?.doctors || []).map((row: any) => ({
  ...row, revenue: '¥' + (row.net / 100).toFixed(2), rate: row.rate == null ? '暂无' : row.rate.toFixed(1) + '%'
})))

/* ---- Chart Reference ---- */
const revenueTrendChartRef = ref<HTMLDivElement | null>(null)
let trendChart: echarts.ECharts | null = null

function renderTrendChart() {
  if (!revenueTrendChartRef.value) return
  if (!trendChart) trendChart = echarts.init(revenueTrendChartRef.value)
  const monthlyRevenue = (report.value?.months || []).map((row: any) => Number((row.net / 100).toFixed(2)))
  trendChart.setOption({
      animation: false,
      tooltip: {
        trigger: 'axis',
        formatter: '{b}: ¥{c}'
      },
      grid: {
        left: '4%',
        right: '4%',
        top: '18%',
        bottom: '8%',
        containLabel: true
      },
      xAxis: {
        type: 'category',
        data: ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
        axisLine: { lineStyle: { color: '#E5E7EB' } },
        axisLabel: { color: '#6B7280' }
      },
      yAxis: {
        type: 'value',
        name: '净收款 (元)',
        axisLabel: { formatter: '¥{value}' },
        splitLine: { lineStyle: { color: '#F3F4F6' } }
      },
      series: [
        {
          name: '月度净收款',
          type: 'bar',
          data: monthlyRevenue,
          itemStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: '#3B6BF5' },
              { offset: 1, color: '#8EAFFF' }
            ]),
            borderRadius: [4, 4, 0, 0]
          },
          barWidth: '45%'
        }
      ]
    })
}

let reportRequest = 0
async function fetchReportData() {
  const requestId = ++reportRequest
  reportLoaded.value = false
  reportError.value = ''
  report.value = null
  renderTrendChart()
  try {
    const params = new URLSearchParams({ year: String(selectedYear.value) })
    if (storeId.value && !doctorId.value) params.set('store_id', storeId.value)
    if (doctorId.value) params.set('doctor_id', doctorId.value)
    const [res, nameRes]: any[] = await Promise.all([
      request.get('/api/admin/reports/store?' + params),
      doctorId.value ? (hasPermission('doctor:view') ? request.get('/api/admin/doctors').then(res => ({data:(res.data || []).find((doctor:any)=>String(doctor.id)===doctorId.value)})) : Promise.resolve({ data: { name: '医生' } })) : request.get('/api/admin/stores/' + storeId.value)
    ])
    if (requestId !== reportRequest) return
    if (res.code !== 200 || !res.data) throw new Error('报表不可用')
    report.value = res.data
    if (doctorId.value) doctorName.value = nameRes.data?.name || ''
    else storeName.value = nameRes.data?.name || '门店'
    reportLoaded.value = true
    renderTrendChart()
  } catch {
    if (requestId !== reportRequest) return
    reportError.value = '报表加载失败，当前未显示有效统计'
    MessagePlugin.error(reportError.value)
  }
}

function resizeChart() {
  trendChart?.resize()
}

onMounted(() => {
  fetchReportData()
  window.addEventListener('resize', resizeChart)
})

onUnmounted(() => {
  reportRequest++
  window.removeEventListener('resize', resizeChart)
  trendChart?.dispose()
  trendChart = null
})

watch([selectedMonth, report], () => renderTrendChart())
watch(selectedYear, () => {
  fetchReportData()
})

function handleBack() {
  navigateToParent(router, route, doctorId.value ? '/doctor' : '/store')
}

function handleExport() {
  if (!reportLoaded.value) return
  const rows: unknown[][] = [
    ['统计维度', reportTitle.value],
    ['统计月份', reportSubtitle.value],
    ['本月预约', kpis.value[0].value],
    ['本月净收款', kpis.value[1].value],
    ['到诊率', kpis.value[2].value],
    ['患者评分', kpis.value[3].value],
    [],
    ['医生', '接诊数', '净收款', '好评率'],
    ...doctorRankings.value.map((row: { name: string; visits: number; revenue: string; rate: string }) => [row.name, row.visits, row.revenue, row.rate])
  ]
  const csv = rows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${reportTitle.value}-${selectedMonth.value}.csv`
  link.click()
  URL.revokeObjectURL(url)
  MessagePlugin.success('报表已导出')
}
</script>

<template>
  <div class="page-container">


    <!-- Page Title Row -->
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">{{ reportTitle }}</div>
        <div class="page-title-sub">{{ reportSubtitle }}</div>
      </div>
      <div class="action-buttons">
        <button v-permission="'store:export'" class="btn btn-outline" style="margin-right: 8px;" @click="handleExport" :disabled="!reportLoaded"><AppIcon name="download" />  导出报表</button>
        <t-select v-model="selectedYear" style="width: 110px; margin-right: 8px;">
          <t-option v-for="yr in yearOptions" :key="yr" :label="`${yr}年`" :value="yr" />
        </t-select>
        <t-select v-model="selectedMonth" style="width: 92px;">
          <t-option v-for="month in monthOptions" :key="month" :label="month" :value="month" />
        </t-select>
      </div>
    </div>

    <div v-if="isMobile" class="mobile-report-toolbar">
      <div class="mobile-report-filters">
        <t-select v-model="selectedYear" size="small" style="flex: 1;">
          <t-option v-for="yr in yearOptions" :key="yr" :label="`${yr}年`" :value="yr" />
        </t-select>
        <t-select v-model="selectedMonth" size="small" style="flex: 1;">
          <t-option v-for="month in monthOptions" :key="month" :label="month" :value="month" />
        </t-select>
      </div>
      <div v-if="monthReport" class="mobile-report-summary">
        实收 ¥{{ (monthReport.receipts / 100).toFixed(2) }} · 已确认退款 ¥{{ (monthReport.refunds / 100).toFixed(2) }}
      </div>
    </div>

    <div v-if="reportError" role="alert">{{ reportError }}</div>
    <div v-if="!isMobile && monthReport" class="report-summary-line" style="margin-bottom: 12px; color: #6B7280;">
      实收 ¥{{ (monthReport.receipts / 100).toFixed(2) }} · 已确认退款 ¥{{ (monthReport.refunds / 100).toFixed(2) }}
    </div>
    <!-- KPI mini-stats cards -->
    <div class="card-grid-4">
      <div class="mini-stat" v-for="(kpi, index) in kpis" :key="index">
        <div class="mini-stat-icon" :style="{ background: kpi.color, color: kpi.iconColor }">
          <AppIcon :name="kpi.icon" size="22" />
        </div>
        <div>
          <div class="mini-stat-value">{{ kpi.value }}</div>
          <div class="mini-stat-label">{{ kpi.label }}</div>
        </div>
      </div>
    </div>

    <!-- Double panels layout -->
    <div class="card-grid-2 report-grid" style="margin-top: 16px;">
      <!-- Revenue Trend Chart -->
      <div class="panel chart-panel" style="margin: 0;">
        <div class="panel-header"><div class="panel-title">净收款趋势</div></div>
        <div class="panel-body">
          <div ref="revenueTrendChartRef" style="width: 100%; height: 260px;"></div>
        </div>
      </div>

      <!-- Doctor Rankings Table -->
      <div class="panel ranking-panel" style="margin: 0;">
        <div class="panel-header"><div class="panel-title">医生接诊排名</div></div>
        <table v-if="!isMobile" class="data-table">
          <thead>
            <tr>
              <th>医生</th>
              <th>接诊数 (人次)</th>
              <th>净收款</th>
              <th>好评率</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(dr, idx) in doctorRankings" :key="idx">
              <td data-label="医生" style="font-weight: 600; color: #1F2937;">{{ dr.name }}</td>
              <td data-label="接诊数 (人次)">{{ dr.visits }}</td>
              <td data-label="净收款" style="font-weight: 600; color: var(--primary-500);">{{ dr.revenue }}</td>
              <td data-label="好评率">{{ dr.rate }}</td>
            </tr>
            <tr v-if="doctorRankings.length === 0">
              <td colspan="4" style="text-align: center; color: #9CA3AF;">暂无已完成接诊数据</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="mobile-ranking-list">
          <div v-for="(dr, idx) in doctorRankings" :key="idx" class="mobile-ranking-card">
            <div class="mobile-ranking-row">
              <div class="mobile-ranking-doctor">
                <span class="mobile-rank-badge" :class="{ top: idx < 3 }">{{ idx + 1 }}</span>
                <span class="mobile-ranking-name">{{ dr.name }}</span>
              </div>
              <span class="mobile-ranking-rate">好评率 {{ dr.rate }}</span>
            </div>
            <div class="mobile-ranking-row mobile-ranking-metrics">
              <span class="mobile-ranking-visits">接诊数 <strong>{{ dr.visits }}</strong> 人次</span>
              <span class="mobile-ranking-rev">净收款 <strong>{{ dr.revenue }}</strong></span>
            </div>
          </div>
          <div v-if="doctorRankings.length === 0" class="mobile-ranking-empty">暂无已完成接诊数据</div>
        </div>
      </div>
    </div>
    <div v-if="isMobile" class="mobile-detail-actions">
      <button v-permission="'store:export'" class="btn btn-primary" @click="handleExport" :disabled="!reportLoaded"><AppIcon name="download" /> 导出门店报表</button>
    </div>
  </div>
</template>

<style scoped>


/* Breadcrumb */
.breadcrumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #9CA3AF;
  margin-bottom: 16px;
}
.breadcrumb .current {
  color: #1F2937;
  font-weight: 600;
}
.breadcrumb .sep {
  color: #D1D5DB;
}

/* Screen Label */
.screen-label {
  font-size: 14px;
  font-weight: 700;
  color: var(--primary-500);
  margin-bottom: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.screen-label::before {
  content: '';
  width: 3px;
  height: 16px;
  background: var(--primary-500);
  border-radius: 2px;
}
.screen-sublabel {
  font-size: 12px;
  color: #9CA3AF;
  margin-left: 8px;
  font-weight: 400;
}

/* Page Title Row */
.page-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20px;
}
.page-title {
  font-size: 22px;
  font-weight: 700;
  color: #111827;
}
.page-title-sub {
  font-size: 13px;
  color: #9CA3AF;
  margin-top: 4px;
}

/* Action Buttons */
.action-buttons {
  display: flex;
  gap: 8px;
}

/* Panels */
.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
}
.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid #F3F4F6;
}
.panel-title {
  font-size: 15px;
  font-weight: 700;
  color: #111827;
}
.panel-body {
  padding: 20px;
}

/* Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 9px 18px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: none;
  transition: all 150ms;
}
.btn-outline {
  background: #fff;
  color: #374151;
  border: 1px solid #E5E7EB;
}
.btn-outline:hover {
  border-color: #BCCFFF;
  color: var(--primary-500);
}

/* Grids */
.card-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.card-grid-4 {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
}
.mini-stat {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
}
.mini-stat-icon {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
}
.mini-stat-value {
  font-size: 18px;
  font-weight: 800;
  color: #111827;
}
.mini-stat-label {
  font-size: 11px;
  color: #9CA3AF;
}

/* Form Styles */
.form-control {
  padding: 6px 12px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  font-size: 13px;
  color: #1F2937;
  outline: none;
}
select.form-control {
  appearance: auto;
}

/* Data Table */
.data-table {
  width: 100%;
  border-collapse: collapse;
}
.data-table th {
  text-align: left;
  padding: 10px 14px;
  font-size: 12px;
  font-weight: 600;
  color: #9CA3AF;
  background: #F9FAFB;
  border-bottom: 1px solid #E5E7EB;
}
.data-table td {
  padding: 12px 14px;
  font-size: 13px;
  color: #4B5563;
  border-bottom: 1px solid #F3F4F6;
  vertical-align: middle;
}
.data-table tr:hover td {
  background: #F9FAFB;
}
.page-container {
  min-width: 0;
}
@media (max-width: 768px) {
  .action-buttons .btn,
  .action-buttons .form-control {
    margin-right: 0 !important;
  }
  .action-buttons .form-control {
    width: auto !important;
    min-height: 32px !important;
    height: 32px !important;
    flex: 0 0 auto;
    border-radius: 9999px !important;
    padding: 0 12px !important;
    font-size: 12px !important;
    background: #FFFFFF !important;
  }
  .report-summary-line {
    margin-bottom: 0 !important;
    font-size: 13px;
  }
  .card-grid-4 {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 10px !important;
  }
  .mini-stat {
    min-width: 0;
    padding: 12px;
  }
  .report-grid {
    margin-top: 0 !important;
    gap: 12px !important;
  }
  .panel {
    min-width: 0;
  }
  .chart-panel {
    padding: 14px;
  }
  .chart-panel .panel-header {
    padding: 0 0 12px;
  }
  .chart-panel .panel-body {
    padding: 12px 0 0 !important;
    overflow-x: hidden;
  }
  .panel:has(table.data-table) .panel-header,
  .ranking-panel .panel-header {
    padding: 4px 2px 8px;
    border-bottom: none;
  }
  .ranking-panel {
    background: transparent !important;
    border: none !important;
    box-shadow: none !important;
  }
  .mobile-report-toolbar {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .mobile-report-filters {
    display: flex;
    gap: 8px;
  }
  .mobile-report-summary {
    font-size: 12.5px;
    color: #64748B;
    padding: 0 2px;
  }
  .mobile-ranking-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .mobile-ranking-card {
    background: #FFFFFF;
    border: 1px solid #EEF2F7;
    border-radius: 12px;
    padding: 12px 14px;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .mobile-ranking-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .mobile-ranking-doctor {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .mobile-rank-badge {
    width: 20px;
    height: 20px;
    border-radius: 6px;
    background: #F1F5F9;
    color: #64748B;
    font-size: 11px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .mobile-rank-badge.top {
    background: #EFF6FF;
    color: #3B6BF5;
  }
  .mobile-ranking-name {
    font-size: 14.5px;
    font-weight: 700;
    color: #0F172A;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mobile-ranking-rate {
    font-size: 12px;
    color: #64748B;
    background: #F8FAFC;
    border: 1px solid #EEF2F7;
    padding: 2px 8px;
    border-radius: 999px;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .mobile-ranking-metrics {
    padding-top: 8px;
    border-top: 1px solid #F1F5F9;
    font-size: 12.5px;
    color: #64748B;
  }
  .mobile-ranking-visits strong {
    color: #0F172A;
  }
  .mobile-ranking-rev strong {
    color: var(--primary-500);
    font-size: 14px;
  }
  .mobile-ranking-empty {
    text-align: center;
    padding: 24px 12px;
    color: #94A3B8;
    font-size: 13px;
    background: #FFFFFF;
    border-radius: 12px;
  }
}
</style>
