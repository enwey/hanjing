<script setup lang="ts">
import { hasPermission } from '@/utils/permission'
import { ref, onMounted, computed, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { navigateToParent } from '@/utils/routeNavigation'
import { getShanghaiTodayString } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'

const { isMobile } = useIsMobile()

const route = useRoute()
const router = useRouter()
const patientId = ref(route.params.id as string || '1')
const patientName = ref('张明华')

interface Task {
  id: string;
  followerId: string;
  type: string;
  typeTag: string; // blue, green, gold
  dueDate: string;
  executor: string;
  content: string;
  status: string; // gold (待执行), green (已完成)
}

const tasks = ref<Task[]>([])
const followers = ref<any[]>([])

const showCreate = ref(false)
const newTask = ref({
  type: '电话随访',
  dueDate: '',
  followerId: '',
  content: ''
})

function typeTag(type: string) {
  if (type.includes('电话')) return 'blue'
  if (type.includes('到店')) return 'green'
  return 'gold'
}

function mapTask(row: any): Task {
  return {
    id: String(row.id),
    followerId: String(row.follower_id || ''),
    type: row.title || '随访任务',
    typeTag: typeTag(row.title || ''),
    dueDate: String(row.due_date || '').slice(0, 10),
    executor: row.follower_name || '未分配',
    content: row.description || '',
    status: row.status === 'completed' ? 'green' : 'gold'
  }
}

async function fetchData() {
  try {
    const [patientRes, followRes, followerRes]: any[] = await Promise.all([
      hasPermission('patient:view') ? request.get(`/api/admin/patients/${patientId.value}`) : Promise.resolve({ data: null }),
      request.get(`/api/admin/patients/${patientId.value}/follow-ups`),
      request.get('/api/admin/patients/options/followers')
    ])
    patientName.value = patientRes.data?.name || patientName.value
    followers.value = followerRes.data || []
    if (!newTask.value.followerId && followers.value.length > 0) {
      newTask.value.followerId = String(followers.value[0].id)
    }
    tasks.value = (followRes.data?.tasks || []).map(mapTask)
  } catch (error) {
    MessagePlugin.error('加载随访任务失败')
  }
}

function handleBack() {
  navigateToParent(router, route, `/patient/detail/${patientId.value}`)
}

async function handleExecute(task: Task) {
  try {
    await request.post(`/api/admin/patients/${patientId.value}/follow-ups/records`, {
      task_id: task.id,
      contact_type: task.type,
      summary: task.content || '后台标记随访已完成'
    })
    task.status = 'green'
    MessagePlugin.success(`成功执行 [${task.type}] 随访任务`)
  } catch (error) {
    MessagePlugin.error('执行随访任务失败')
  }
}

async function handleReschedule(task: Task) {
  const current = task.dueDate || getShanghaiTodayString()
  const nextDate = window.prompt('请输入新的计划执行日期（YYYY-MM-DD）', current)
  if (!nextDate) return
  try {
    await request.put(`/api/admin/patients/${patientId.value}/follow-ups/${task.id}`, {
      due_date: nextDate,
      status: 'pending'
    })
    task.dueDate = nextDate
    MessagePlugin.success(`已改期 [${task.type}] 随访`)
  } catch (error) {
    MessagePlugin.error('随访改期失败')
  }
}

async function handleCancel(index: number) {
  const task = tasks.value[index]
  try {
    await request.put(`/api/admin/patients/${patientId.value}/follow-ups/${task.id}`, {
      status: 'cancelled'
    })
    tasks.value.splice(index, 1)
    MessagePlugin.success('随访计划已取消')
  } catch (error) {
    MessagePlugin.error('取消随访计划失败')
  }
}

function handleView(task: Task) {
  MessagePlugin.info(`查看随访详情: ${task.content}`)
}

async function handleCreate() {
  if (!newTask.value.dueDate || !newTask.value.content || !newTask.value.followerId) {
    MessagePlugin.warning('请填写计划日期、跟进人和随访内容')
    return
  }

  try {
    await request.post(`/api/admin/patients/${patientId.value}/follow-ups`, {
      follower_id: newTask.value.followerId,
      title: newTask.value.type,
      description: newTask.value.content,
      due_date: newTask.value.dueDate
    })
    showCreate.value = false
    newTask.value = { type: '电话随访', dueDate: '', followerId: newTask.value.followerId, content: '' }
    MessagePlugin.success('新建随访任务成功')
    fetchData()
  } catch (error) {
    MessagePlugin.error('新建随访任务失败')
  }
}

onMounted(fetchData)

const operationColumnWidth = computed(() => {
  if (tasks.value.length === 0) return '76px'
  const hasGold = tasks.value.some(t => t.status === 'gold')
  return hasGold ? '172px' : '76px'
})

watch(operationColumnWidth, () => {
  nextTick(() => {
    window.dispatchEvent(new Event('resize'))
  })
})
</script>

<template>
  <div class="page-container">


    <button
      v-if="isMobile"
      v-permission="'medical_record:followup'"
      type="button"
      class="mobile-fab"
      aria-label="新建随访"
      @click="showCreate = true"
    >
      <AppIcon name="plus" />
    </button>
    <!-- Page Title Row -->
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">随访任务 — {{ patientName }}</div>
        <div class="page-title-sub">
          {{ tasks.filter(t => t.status === 'gold').length }}个待完成 · {{ tasks.filter(t => t.status === 'green').length }}个已完成
        </div>
      </div>
      <button v-permission="'medical_record:followup'" class="btn btn-primary" @click="showCreate = true"><AppIcon name="plus" />  新建随访</button>
    </div>

    <!-- Unified Tasks Table -->
    <div class="panel">
      <table class="data-table" v-resizable>
        <thead>
          <tr>
            <th>随访类型</th>
            <th>计划时间</th>
            <th>跟进人</th>
            <th>内容</th>
            <th>状态</th>
            <th :style="{ width: operationColumnWidth, minWidth: operationColumnWidth, maxWidth: operationColumnWidth, textAlign: 'right' }">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(task, idx) in tasks" :key="idx">
            <td data-label="随访类型">
              <span class="tag tag-blue" v-if="task.typeTag === 'blue'">{{ task.type }}</span>
              <span class="tag tag-green" v-else-if="task.typeTag === 'green'">{{ task.type }}</span>
              <span class="tag tag-gold" v-else-if="task.typeTag === 'gold'">{{ task.type }}</span>
            </td>
            <td data-label="计划时间" :style="{ fontWeight: task.status === 'gold' ? '600' : '400' }">{{ task.dueDate }}</td>
            <td data-label="跟进人">{{ task.executor }}</td>
            <td data-label="内容" :title="task.content">{{ task.content }}</td>
            <td data-label="状态">
              <span class="status-tag gold" v-if="task.status === 'gold'">待执行</span>
              <span class="status-tag green" v-else-if="task.status === 'green'">已完成</span>
            </td>
            <td data-label="操作" class="followup-op-cell" :style="{ width: operationColumnWidth, minWidth: operationColumnWidth, maxWidth: operationColumnWidth, textAlign: 'right' }">
              <template v-if="task.status === 'gold'">
                <div style="display: flex; gap: 4px; justify-content: flex-end;">
                  <button v-permission="'medical_record:followup'" class="btn btn-xs btn-primary" @click="handleExecute(task)">执行</button>
                  <button v-permission="'medical_record:followup'" class="btn btn-xs btn-outline" @click="handleReschedule(task)">改期</button>
                  <button v-permission="'medical_record:followup'" class="btn btn-xs btn-danger" @click="handleCancel(idx)">取消</button>
                </div>
              </template>
              <template v-else>
                <div style="display: flex; justify-content: flex-end;">
                  <button class="btn btn-xs btn-outline" @click="handleView(task)">查看</button>
                </div>
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Create Dialog -->
    <t-dialog
      v-model:visible="showCreate"
      header="新建随访任务"
      @confirm="handleCreate"
      :cancelBtn="null"
    >
      <div class="dialog-two-col-grid">
        <div class="form-group">
          <label class="form-label">随访类型</label>
          <select class="form-control" v-model="newTask.type">
            <option>电话随访</option>
            <option>到店复查</option>
            <option>微信随访</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">计划执行日期</label>
          <input type="text" class="form-control" placeholder="如: 6/15" v-model="newTask.dueDate">
        </div>
        <div class="form-group dialog-col-full">
          <label class="form-label">跟进人</label>
          <select class="form-control" v-model="newTask.followerId">
            <option v-for="follower in followers" :key="follower.id" :value="String(follower.id)">{{ follower.name }}</option>
          </select>
        </div>
        <div class="form-group dialog-col-full">
          <label class="form-label">随访内容要点</label>
          <textarea class="form-control" placeholder="输入随访要点描述" v-model="newTask.content"></textarea>
        </div>
      </div>
    </t-dialog>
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

/* Panels */
.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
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
.btn-primary {
  background: var(--primary-500);
  color: #fff;
}
.btn-primary:hover {
  background: #2A52D4;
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
.btn-danger {
  background: #FEF2F2;
  color: #DC2626;
  border: 1px solid #FECACA;
}
.btn-danger:hover {
  background: #FEE2E2;
}
.btn-xs {
  padding: 3px 8px;
  font-size: 11px;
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

/* Form Styles */
.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.form-label {
  font-size: 13px;
  font-weight: 600;
  color: #374151;
}
.form-control {
  padding: 10px 14px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  font-size: 14px;
  color: #1F2937;
  outline: none;
}
textarea.form-control {
  resize: vertical;
  min-height: 80px;
}
select.form-control {
  appearance: auto;
}

/* Tags */
.tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
}
.tag-gold {
  background: #FFF9E6;
  color: #D4930A;
}
.tag-blue {
  background: #EEF4FF;
  color: #2A52D4;
}
.tag-green {
  background: #ECFDF5;
  color: #16A34A;
}

.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
}
.status-tag::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.status-tag.green {
  background: #ECFDF5;
  color: #16A34A;
}
.status-tag.green::before {
  background: #22C55E;
}
.status-tag.gold {
  background: #FFF9E6;
  color: #D97706;
}
.status-tag.gold::before {
  background: #F59E0B;
}
@media (max-width: 768px) {
  .followup-op-cell {
    width: 100% !important;
    min-width: 0 !important;
    max-width: none !important;
  }
}
</style>
