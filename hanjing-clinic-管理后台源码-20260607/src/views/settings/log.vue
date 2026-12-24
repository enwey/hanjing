<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { formatShanghaiDateTime } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'
import MobilePullList from '@/components/MobilePullList.vue'

interface LogEntry {
  id: string;
  time: string;
  operator: string;
  role: string;
  module: string;
  action: string;
  detail: string;
  ip: string;
  status: 'success' | 'fail';
}

const logs = ref<LogEntry[]>([])
const totalLogs = ref(0)

/* ---- 筛选与搜索 ---- */
const searchKeyword = ref('')
const filterModule = ref('')
const filterAction = ref('')

const currentPage = ref(1)
const pageSize = ref(30)
const loadingMore = ref(false)
const { isMobile } = useIsMobile()
const mobileFiltersOpen = ref(false)
const activeMobileFilterCount = computed(() => (filterModule.value ? 1 : 0) + (filterAction.value ? 1 : 0))
const resetMobileFilters = () => {
  filterModule.value = ''
  filterAction.value = ''
}
const mobileHasMore = computed(() => logs.value.length < totalLogs.value)

// Reset to page 1 on filter changes
watch([searchKeyword, filterModule, filterAction], () => {
  currentPage.value = 1
  fetchLogs(false)
})

// Fetch logs on page changes (PC pagination only)
watch([currentPage, pageSize], () => {
  if (!isMobile.value) {
    fetchLogs(false)
  }
})

const moduleOptions = [
  { label: '全部模块', value: '' },
  { label: '系统设置', value: 'admin,role,system' },
  { label: '患者管理', value: 'patient,medical_record,follow_up_task,device_adjustment' },
  { label: '分销管理', value: 'withdraw,promoter,product' },
  { label: '医生管理', value: 'doctor' },
  { label: '内容管理', value: 'content_banner,community_post,article_category' },
  { label: '门店管理', value: 'store' },
  { label: '订单管理', value: 'order' },
  { label: '预约管理', value: 'appointment' },
]

const actionOptions = [
  { label: '全部行为', value: '' },
  { label: '系统登录', value: 'login' },
  { label: '新建角色', value: 'create_role' },
  { label: '修改角色', value: 'update_role' },
  { label: '提现审批', value: 'approve_withdraw' },
  { label: '提现驳回', value: 'reject_withdraw' },
  { label: '退款审批', value: 'approve_refund' },
  { label: '退款驳回', value: 'reject_refund' },
  { label: '到店通知', value: 'notify_order_arrival' },
  { label: '完成订单', value: 'complete_order' },
  { label: '完成接诊', value: 'complete_consultation' },
  { label: '新建账号', value: 'create_admin' },
  { label: '更新账号', value: 'update_admin' },
  { label: '新建医生', value: 'create_doctor' },
  { label: '更新医生', value: 'update_doctor' },
  { label: '创建门店', value: 'create_store' },
  { label: '更新门店', value: 'update_store' },
  { label: '订单发货', value: 'ship_order' },
  { label: '患者建档', value: 'create_patient' },
  { label: '查看完整手机号', value: 'decrypt_phone' },
  { label: '分配跟进人', value: 'assign_patient_follower' },
  { label: '跟进记录', value: 'create_crm_record' }
]

const actionLabels: Record<string, string> = {
  login: '系统登录',
  decrypt_phone: '查看完整手机号',
  assign_patient_follower: '分配跟进人',
  update_patient_medical_history: '更新患者病史',
  waive_appointment_refund: '免除预约退款',
  confirm_appointment_refund: '确认预约退款',
  update_after_sales_ticket: '更新售后工单',
  sync_refund: '同步退款状态',
  delete_product: '删除商品',
  view_withdraw_account: '查看提现账户',
  record_withdraw_payment: '登记提现打款',
  manual_batch_withdraw: '官方手动提现',
  update_comment: '更新评论状态',
  delete_comment: '删除评论',
  create_role: '新增角色',
  update_role: '修改角色',
  create_banner: '新增轮播图',
  update_banner: '修改轮播图',
  delete_banner: '删除轮播图',
  approve_withdraw: '提现审批',
  reject_withdraw: '提现驳回',
  approve_refund: '退款审批',
  reject_refund: '退款驳回',
  create_cashier_order: '新增收银订单',
  complete_order: '完成订单',
  notify_order_arrival: '到店通知',
  complete_consultation: '完成接诊',
  create_admin: '新建账号',
  update_admin: '更新账号',
  create_doctor: '新建医生',
  update_doctor: '更新医生',
  disable_doctor: '停用医生',
  create_store: '创建门店',
  update_store: '更新门店',
  disable_store: '停用门店',
  ship_order: '订单发货',
  create_patient: '患者建档',
  update_patient: '更新患者',
  create_crm_record: '新增跟进',
  create_schedule: '维护排班',
  batch_create_schedule: '批量排班',
  copy_last_month_schedule: '复制排班',
  reschedule_appointment: '预约改约',
  create_appointment: '新建预约',
  update_medical_record_attachments: '更新病历附件',
  create_medical_record: '新建病历',
  save_consultation: '暂存接诊',
  create_device_adjustment: '调整器械参数',
  update_follow_up: '跟进随访',
  update_settings: '修改系统设置',
  create_product: '新建商品',
  update_product: '更新商品',
  create_article: '新建文章',
  update_article: '更新文章',
  delete_article: '删除文章',
  create_article_category: '新建文章分类',
  update_article_category: '更新文章分类',
  delete_article_category: '删除文章分类',
  bind_patient_promoter: '绑定推广员',
  send_im_message: '发送客服消息'
}

const moduleLabels: Record<string, string> = {
  admin: '系统设置',
  role: '系统设置',
  system: '系统设置',
  content_banner: '内容管理',
  community_post: '内容管理',
  article_category: '内容管理',
  withdraw: '分销管理',
  promoter: '分销管理',
  order: '订单管理',
  appointment: '预约管理',
  medical_record: '患者管理',
  doctor: '医生管理',
  store: '门店管理',
  patient: '患者管理',
  follow_up_task: '患者管理',
  device_adjustment: '患者管理',
  after_sales_ticket: '售后工单',
  post_comment: '内容评论',
  product: '分销管理'
}

const detailKeyLabels: Record<string, string> = {
  name: '姓名',
  reason: '原因',
  username: '账号',
  phone: '手机号',
  source: '来源',
  stage: '阶段',
  status: '状态',
  remark: '备注',
  orderNo: '订单号',
  carrier: '物流公司',
  trackingNo: '运单号',
  reference: '流水号',
  title: '标题',
  count: '数量',
  contentSnippet: '内容摘要',
  nextDate: '改约日期',
  nextTime: '改约时段',
  specialty: '科室',
  targetPrefix: '目标月份',
  copied: '复制条数'
}

function formatTime(value: string) {
  if (!value) return '—'
  return formatShanghaiDateTime(value)
}

async function fetchLogs(append = false) {
  try {
    const res: any = await request.get('/api/admin/logs', {
      params: {
        page: currentPage.value,
        limit: pageSize.value,
        keyword: searchKeyword.value,
        module: filterModule.value,
        action: filterAction.value
      }
    })
    
    const list = res.data?.list || []
    totalLogs.value = res.data?.total || 0
    
    const mapped: LogEntry[] = list.map((row: any) => {
      const detailParts = []
      if (row.target_type) {
        detailParts.push(`对象：${moduleLabels[row.target_type] || row.target_type}${row.target_id ? `#${row.target_id}` : ''}`)
      }
      if (row.details) {
        let detailsText = row.details
        try {
          const parsed = JSON.parse(row.details)
          if (parsed && typeof parsed === 'object') {
            detailsText = Object.entries(parsed)
              .map(([k, v]) => `${detailKeyLabels[k] || k}：${typeof v === 'object' ? JSON.stringify(v) : v}`)
              .join('，')
          }
        } catch (e) {}
        detailParts.push(`详情：${detailsText}`)
      }
      if (row.error_message) {
        detailParts.push(`失败原因：${row.error_message}`)
      }
      
      return {
        id: String(row.id),
        time: formatTime(row.created_at),
        operator: row.operator_name || row.username || '系统',
        role: row.role_name || '—',
        module: moduleLabels[row.target_type] || row.target_type || '系统',
        action: actionLabels[row.action] || row.action,
        detail: detailParts.join('；') || row.action,
        ip: row.ip_address || '—',
        status: row.status || 'success'
      }
    })

    if (append) {
      const existingIds = new Set(logs.value.map(item => item.id))
      const nextRows = mapped.filter(item => !existingIds.has(item.id))
      logs.value = [...logs.value, ...nextRows]
    } else {
      logs.value = mapped
    }
  } catch (error) {
    MessagePlugin.error('加载操作日志失败')
  }
}

const handleMobileRefresh = async () => {
  currentPage.value = 1
  await fetchLogs(false)
}

const handleMobileLoadMore = async () => {
  if (loadingMore.value || !mobileHasMore.value) return
  loadingMore.value = true
  try {
    currentPage.value += 1
    await fetchLogs(true)
  } finally {
    loadingMore.value = false
  }
}

const filteredLogs = computed(() => logs.value)
const paginatedLogs = computed(() => logs.value)

onMounted(() => fetchLogs(false))
</script>

<template>
  <div class="page-container">
    <!-- Header -->
    <div class="page-title-row">
      <div>
        <div class="page-title">操作日志</div>
        <div class="page-title-sub">记录管理员在后台系统的所有关键操作，确保审计追踪与安全合规。</div>
      </div>
    </div>

    <!-- Panel Wrapper -->
    <div class="panel">
      <!-- 筛选栏 -->
      <div class="filter-bar">
        <template v-if="!isMobile">
          <div class="log-filter-controls" style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap;">
            <t-input
              v-model="searchKeyword"
              placeholder="搜索操作账号 / 操作详情 / IP 地址"
              style="width: 320px;"
              clearable
            />
            <t-select v-model="filterModule" :options="moduleOptions" placeholder="全部模块" style="width: 160px;" clearable />
            <t-select v-model="filterAction" :options="actionOptions" placeholder="全部行为" style="width: 160px;" clearable />
          </div>
          <div style="font-size: 13px; color: #9CA3AF;">
            共 {{ totalLogs }} 条日志记录
          </div>
        </template>
        <div v-else class="mobile-search-filter-row">
          <t-input
            v-model="searchKeyword"
            name="log-search-keyword"
            placeholder="搜索操作账号 / 详情 / IP"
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
            <span>筛选</span>
            <span v-if="activeMobileFilterCount > 0" class="mobile-filter-badge">{{ activeMobileFilterCount }}</span>
          </button>
        </div>
      </div>

      <t-drawer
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
            <span>筛选日志</span>
            <button type="button" class="mobile-sheet-close" aria-label="关闭" @click="mobileFiltersOpen = false">×</button>
          </div>
          <div class="mobile-sheet-body">
            <div>
              <div class="mobile-sheet-section-title">操作模块</div>
              <div class="mobile-sheet-chips">
                <button
                  v-for="opt in moduleOptions"
                  :key="opt.value || 'all'"
                  type="button"
                  class="mobile-sheet-chip"
                  :class="{ active: filterModule === opt.value }"
                  @click="filterModule = opt.value"
                >{{ opt.label }}</button>
              </div>
            </div>
            <div>
              <div class="mobile-sheet-section-title">操作行为</div>
              <div class="mobile-sheet-chips">
                <button
                  v-for="opt in actionOptions"
                  :key="opt.value || 'all'"
                  type="button"
                  class="mobile-sheet-chip"
                  :class="{ active: filterAction === opt.value }"
                  @click="filterAction = opt.value"
                >{{ opt.label }}</button>
              </div>
            </div>
          </div>
          <div class="mobile-sheet-footer">
            <button type="button" class="mobile-sheet-btn reset" @click="resetMobileFilters">重置</button>
            <button type="button" class="mobile-sheet-btn confirm" @click="mobileFiltersOpen = false">确定</button>
          </div>
        </div>
      </t-drawer>

      <!-- 表格 -->
      <div class="panel-body" style="padding: 0;">
        <table v-if="!isMobile" class="data-table" v-resizable>
          <thead>
            <tr>
              <th>操作时间</th>
              <th>操作账号</th>
              <th>操作模块</th>
              <th>行为类别</th>
              <th>操作详情</th>
              <th>IP 地址</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in paginatedLogs" :key="row.id">
              <td style="font-size: 12px; color: #9CA3AF;">{{ row.time }}</td>
              <td>
                <div style="font-weight: 500; color: #1F2937;">{{ row.operator }}</div>
                <div style="font-size: 11px; color: #9CA3AF;">{{ row.role }}</div>
              </td>
              <td>{{ row.module }}</td>
              <td>
                <t-tag
                  :theme="row.action.includes('修改') || row.action.includes('更新') || row.action.includes('改约') || row.action.includes('调整') ? 'warning' : (row.action.includes('删除') || row.action.includes('停用') || row.action.includes('驳回') ? 'danger' : (row.action.includes('新建') || row.action.includes('创建') || row.action.includes('新增') || row.action.includes('维护') || row.action.includes('批量') ? 'primary' : 'success'))"
                  variant="light"
                  size="small"
                >
                  {{ row.action }}
                </t-tag>
              </td>
              <td>{{ row.detail }}</td>
              <td style="font-family: monospace; font-size: 12px; color: #6B7280;">{{ row.ip }}</td>
              <td>
                <t-tag
                  :theme="row.status === 'success' ? 'success' : 'danger'"
                  variant="light"
                  size="small"
                >
                  {{ row.status === 'success' ? '成功' : '失败' }}
                </t-tag>
              </td>
            </tr>
            <tr v-if="paginatedLogs.length === 0">
              <td colspan="7" style="text-align: center; color: #9CA3AF; padding: 40px 0;">暂无匹配的操作日志记录</td>
            </tr>
          </tbody>
        </table>
        <MobilePullList
          v-else
          :has-more="mobileHasMore"
          :loading-more="loadingMore"
          :item-count="logs.length"
          :on-refresh="handleMobileRefresh"
          :on-load-more="handleMobileLoadMore"
        >
          <div class="mobile-card-list">
            <div v-for="row in logs" :key="row.id" class="mobile-card">
              <div class="mobile-card-head">
                <div style="min-width: 0;">
                  <div class="mobile-card-title">{{ row.action }}</div>
                  <div class="mobile-card-sub">{{ row.time }}</div>
                </div>
                <t-tag
                  :theme="row.status === 'success' ? 'success' : 'danger'"
                  variant="light"
                  size="small"
                >
                  {{ row.status === 'success' ? '成功' : '失败' }}
                </t-tag>
              </div>
              <div class="mobile-card-body">
                <div class="mobile-card-row"><span>操作账号</span><span>{{ row.operator }}（{{ row.role }}）</span></div>
                <div class="mobile-card-row"><span>操作模块</span><span>{{ row.module }}</span></div>
                <div class="mobile-card-row"><span>IP 地址</span><span style="font-family: monospace;">{{ row.ip }}</span></div>
                <div class="mobile-card-row"><span>操作详情</span><span>{{ row.detail }}</span></div>
              </div>
            </div>
            <div v-if="logs.length === 0" class="mobile-card-empty">暂无匹配的操作日志记录</div>
          </div>
        </MobilePullList>
      </div>

      <!-- 分页 -->
      <div v-if="!isMobile" class="pagination-footer">
        <t-pagination
          v-model:current="currentPage"
          v-model:pageSize="pageSize"
          :total="totalLogs"
          :pageSizeOptions="[30, 60, 100]"
          style="border: none; padding: 0;"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
@media (max-width: 768px) {
  .page-container,
  .panel {
    min-width: 0;
  }

  .log-filter-controls {
    width: 100%;
    min-width: 0;
  }

  .log-filter-controls :deep(.t-input__wrap),
  .log-filter-controls :deep(.t-select__wrap) {
    width: 100% !important;
    min-width: 0;
  }
}
</style>
