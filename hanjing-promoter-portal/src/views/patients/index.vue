<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { formatShanghaiDateOnly } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'
import { useMobileClientList } from '@/composables/useMobileClientList'
import MobilePullList from '@/components/MobilePullList.vue'

const router = useRouter()
const { isMobile } = useIsMobile()
const rows = ref<any[]>([])
const keyword = ref('')
const loading = ref(false)
const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return rows.value.filter(r => !kw || [r.name, r.appointment_no, r.patient_no, r.phone].some(v => String(v || '').toLowerCase().includes(kw)))
})
const statusLabels: Record<string, string> = { bound: '已绑定', pending: '待确认', confirmed: '已确认', checked_in: '已签到', completed: '已完成', cancelled: '已取消', no_show: '未到诊' }

async function loadData() {
  loading.value = true
  try {
    const res: any = await request.get('/api/promoter/patients')
    rows.value = res.data?.list || []
  } catch {
    MessagePlugin.error('加载推荐预约失败')
  } finally {
    loading.value = false
  }
}

function viewDetail(row: any) {
  const targetId = row.patient_id || row.id
  if (targetId) {
    router.push(`/patients/${targetId}`)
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
  filtered,
  filtered,
  () => keyword.value,
  loadData
)
</script>
<template>
  <div class="page-container">
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">我的患者</div>
        <div class="page-title-sub">查看通过本人推广码提交的预约及成单转化情况，可点击查看患者详情</div>
      </div>
      <div>共 {{ filtered.length }} 次预约</div>
    </div>
    <section class="panel">
      <div class="filter-bar">
        <t-input v-model="keyword" placeholder="搜索患者姓名 / 病历号 / 预约编号" clearable>
          <template #prefix-icon>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#94A3B8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.35-4.35" />
            </svg>
          </template>
        </t-input>
      </div>
      <t-loading :loading="loading" size="small" text="加载中..." :class="{ 'is-loading-empty': loading && !rows.length }">
        <div v-if="!isMobile" class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>预约编号 / 病历号</th>
                <th>患者</th>
                <th>手机号</th>
                <th>预约日期</th>
                <th>时段</th>
                <th>预约状态</th>
                <th>成单状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in filtered" :key="row.id">
                <td>{{ row.appointment_no || row.patient_no || '暂未预约' }}</td>
                <td>{{ row.name }}</td>
                <td>{{ row.phone || '未记录' }}</td>
                <td>{{ row.appointment_date ? formatShanghaiDateOnly(row.appointment_date) : '暂未预约' }}</td>
                <td>{{ row.appointment_time || '-' }}</td>
                <td>{{ statusLabels[row.status] || row.status }}</td>
                <td>{{ row.orderCount > 0 ? '已成单' : (row.status === 'bound' ? '待预约' : '未成单') }}</td>
                <td>
                  <button class="btn btn-xs btn-outline" @click="viewDetail(row)">查看详情</button>
                </td>
              </tr>
              <tr v-if="!loading && !filtered.length">
                <td colspan="8" class="empty-cell">暂无推荐预约</td>
              </tr>
            </tbody>
          </table>
        </div>
        <MobilePullList
          v-else
          :has-more="mobileHasMore"
          :item-count="mobileRows.length"
          :on-refresh="handleMobileRefresh"
          :on-load-more="handleMobileLoadMore"
        >
          <div class="mobile-card-list">
            <div v-for="row in mobileRows" :key="row.id" class="mobile-card is-clickable" @click="viewDetail(row)">
              <div class="mobile-card-head">
                <div>
                  <div class="mobile-card-title">{{ row.name || '未记录' }} <span style="font-size: 12px; font-weight: 500; color: #6B7280;">{{ row.phone || '未记录' }}</span></div>
                  <div class="mobile-card-sub" style="font-family: monospace;">{{ row.appointment_no || row.patient_no || '暂未预约' }}</div>
                </div>
                <t-tag :theme="row.orderCount > 0 ? 'success' : (row.status === 'bound' ? 'primary' : 'default')" size="small" variant="light">
                  {{ statusLabels[row.status] || row.status }}
                </t-tag>
              </div>
              <div class="mobile-card-body">
                <div class="mobile-card-row"><span>预约时间</span><strong>{{ row.appointment_date ? `${formatShanghaiDateOnly(row.appointment_date)} ${row.appointment_time || ''}`.trim() : '暂未预约' }}</strong></div>
                <div class="mobile-card-row"><span>成单状态</span><strong>{{ row.orderCount > 0 ? '已成单' : (row.status === 'bound' ? '待预约' : '未成单') }}</strong></div>
              </div>
            </div>
            <div v-if="!loading && !mobileRows.length" class="mobile-card-empty">暂无推荐患者</div>
          </div>
        </MobilePullList>
      </t-loading>
    </section>
  </div>
</template>
<style scoped>
.panel { background:#fff; border:1px solid #e5e7eb; border-radius:12px; overflow:hidden; }
.filter-bar { padding:16px 20px; max-width:400px; }
.table-scroll { overflow-x:auto; }
.data-table { min-width:720px; }
.empty-cell { padding:36px; text-align:center; color:#94a3b8; }
.is-loading-empty { min-height: 160px; }
@media (max-width: 768px) {
  .panel { background: transparent; border: none; border-radius: 0; overflow: visible; }
  .filter-bar { max-width: none; padding: 0 0 12px; }
}
</style>
