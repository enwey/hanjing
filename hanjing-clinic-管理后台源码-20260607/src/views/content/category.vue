<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { formatShanghaiDateTime } from '@/utils/dateTime'
import { useIsMobile } from '@/composables/useIsMobile'

const { isMobile } = useIsMobile()

interface Category {
  id: string
  name: string
  sortOrder: number
  createdAt: string
}

const categories = ref<Category[]>([])
const loading = ref(false)
const showEdit = ref(false)
const isEdit = ref(false)
const currentId = ref('')

const formData = ref({
  name: '',
  sortOrder: 0
})

async function fetchCategories() {
  loading.value = true
  try {
    const res: any = await request.get('/api/admin/content/categories')
    if (res.code === 200) {
      categories.value = (res.data || []).map((row: any) => ({
        id: String(row.id),
        name: row.name,
        sortOrder: Number(row.sort_order || 0),
        createdAt: row.created_at
      }))
    }
  } catch (error) {
    MessagePlugin.error('加载分类列表失败')
  } finally {
    loading.value = false
  }
}

function handleAdd() {
  isEdit.value = false
  currentId.value = ''
  formData.value = {
    name: '',
    sortOrder: 10
  }
  showEdit.value = true
}

function handleEdit(row: Category) {
  isEdit.value = true
  currentId.value = row.id
  formData.value = {
    name: row.name,
    sortOrder: row.sortOrder
  }
  showEdit.value = true
}

async function handleSave() {
  if (!formData.value.name.trim()) {
    MessagePlugin.warning('请输入分类名称')
    return
  }

  try {
    const payload = {
      name: formData.value.name.trim(),
      sort_order: Number(formData.value.sortOrder || 0)
    }

    if (isEdit.value && currentId.value) {
      const res: any = await request.put(`/api/admin/content/categories/${currentId.value}`, payload)
      if (res.code === 200) {
        MessagePlugin.success('更新分类成功')
        showEdit.value = false
        fetchCategories()
      } else {
        MessagePlugin.error(res.message || '更新分类失败')
      }
    } else {
      const res: any = await request.post('/api/admin/content/categories', payload)
      if (res.code === 200) {
        MessagePlugin.success('添加分类成功')
        showEdit.value = false
        fetchCategories()
      } else {
        MessagePlugin.error(res.message || '添加分类失败')
      }
    }
  } catch (error: any) {
    console.error(error)
    MessagePlugin.error('操作失败')
  }
}

async function handleDelete(id: string) {
  try {
    const res: any = await request.delete(`/api/admin/content/categories/${id}`)
    if (res.code === 200) {
      MessagePlugin.success('删除分类成功')
      fetchCategories()
    } else {
      MessagePlugin.error(res.message || '删除分类失败')
    }
  } catch (error) {
    console.error(error)
    MessagePlugin.error('删除分类失败')
  }
}

onMounted(() => {
  fetchCategories()
})
</script>

<template>
  <div class="page-container">
    <MobileFab
      v-if="isMobile"
      v-permission="'content_category:add'"
      aria-label="添加分类"
      @click="handleAdd"
    />
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">科普文章分类管理</div>
        <div class="page-title-sub">管理打鼾、呼吸机等科普文章的前端筛选分类及权重排序</div>
      </div>
      <button v-permission="'content_category:add'" class="btn btn-primary" @click="handleAdd"><AppIcon name="plus" /> 添加分类</button>
    </div>

    <div class="panel">
      <div class="panel-body" style="padding: 0;">
        <table v-if="!isMobile" class="data-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>分类名称</th>
              <th>排序权重 (数值越小越靠前)</th>
              <th>创建时间</th>
              <th style="text-align: right; width: 160px;">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in categories" :key="row.id">
              <td data-label="ID">{{ row.id }}</td>
              <td data-label="分类名称" style="font-weight: 600; color: #1F2937;">{{ row.name }}</td>
              <td data-label="排序权重">{{ row.sortOrder }}</td>
              <td data-label="创建时间">{{ row.createdAt ? formatShanghaiDateTime(row.createdAt) : '—' }}</td>
              <td data-label="操作" style="text-align: right;">
                <div class="actions" style="justify-content: flex-end;">
                  <button v-permission="'content_category:edit'" class="btn btn-xs btn-outline" @click="handleEdit(row)">编辑</button>
                  <t-popconfirm v-permission="'content_category:delete'" content="确认删除该分类吗？" @confirm="handleDelete(row.id)">
                    <button class="btn btn-xs btn-danger">删除</button>
                  </t-popconfirm>
                </div>
              </td>
            </tr>
            <tr v-if="categories.length === 0 && !loading">
              <td colspan="5" style="text-align: center; color: #9CA3AF; padding: 40px 0;">暂无分类数据</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="mobile-card-list">
          <div v-for="row in categories" :key="row.id" class="mobile-card">
            <div class="mobile-cat-head">
              <span class="mobile-cat-name">{{ row.name }}</span>
              <span class="mobile-cat-weight">权重 {{ row.sortOrder }}</span>
            </div>
            <div class="mobile-cat-foot">
              <span class="mobile-cat-meta">ID {{ row.id }} · {{ row.createdAt ? formatShanghaiDateTime(row.createdAt) : '—' }}</span>
              <div class="mobile-cat-actions">
                <button v-permission="'content_category:edit'" class="btn btn-xs btn-outline" @click="handleEdit(row)">编辑</button>
                <t-popconfirm v-permission="'content_category:delete'" content="确认删除该分类吗？" @confirm="handleDelete(row.id)">
                  <button class="btn btn-xs btn-danger">删除</button>
                </t-popconfirm>
              </div>
            </div>
          </div>
          <div v-if="categories.length === 0 && !loading" class="mobile-card-empty">暂无分类数据</div>
        </div>
      </div>
    </div>

    <!-- Edit Dialog -->
    <t-dialog
      v-model:visible="showEdit"
      :header="isEdit ? '编辑分类' : '添加分类'"
      @confirm="handleSave"
      :cancelBtn="null"
      width="400px"
    >
      <div class="dialog-form">
        <div class="form-group">
          <label class="form-label">分类名称 <span class="required">*</span></label>
          <input
            v-model="formData.name"
            type="text"
            class="form-control"
            placeholder="请输入分类名称"
          >
        </div>
        <div class="form-group">
          <label class="form-label">排序权重</label>
          <input
            v-model.number="formData.sortOrder"
            type="number"
            class="form-control"
            placeholder="请输入排序权重，例如：10"
          >
          <span class="form-help">数值越小，展示在手机端的分类越靠前。</span>
        </div>
      </div>
    </t-dialog>
  </div>
</template>

<style scoped>
.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
  margin-top: 16px;
}

.dialog-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 12px 0;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.form-label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: #374151;
}

.form-control {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  font-size: 13px;
  color: #1F2937;
  outline: none;
  background: #fff;
  transition: all 150ms ease;
  height: 36px;
  box-sizing: border-box;
}

.form-control:focus {
  border-color: var(--primary-500);
  box-shadow: 0 0 0 2px rgba(59, 107, 245, 0.1);
}

.form-control:hover {
  border-color: #BCCFFF;
}

.required {
  color: #EF4444;
  margin-left: 2px;
}

.form-help {
  font-size: 11px;
  color: #9CA3AF;
  line-height: 1.5;
}

@media (max-width: 768px) {
  .panel {
    margin-top: 0 !important;
    background: transparent !important;
    border: none !important;
    box-shadow: none !important;
  }
  .mobile-card-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .mobile-card {
    background: #FFFFFF;
    border: 1px solid #EEF2F7;
    border-radius: 12px;
    padding: 12px 14px;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .mobile-cat-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .mobile-cat-name {
    font-size: 14.5px;
    font-weight: 700;
    color: #0F172A;
  }
  .mobile-cat-weight {
    font-size: 12px;
    color: #3B6BF5;
    background: #EFF6FF;
    padding: 2px 8px;
    border-radius: 999px;
    font-weight: 600;
    white-space: nowrap;
  }
  .mobile-cat-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 8px;
    border-top: 1px solid #F1F5F9;
  }
  .mobile-cat-meta {
    font-size: 11.5px;
    color: #94A3B8;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mobile-cat-actions {
    display: flex;
    gap: 6px;
    flex-shrink: 0;
  }
  .mobile-card-empty {
    background: #FFFFFF;
    border: 1px solid #EEF2F7;
    border-radius: 12px;
    padding: 40px 16px;
    text-align: center;
    color: #94A3B8;
    font-size: 13px;
  }
}
</style>
