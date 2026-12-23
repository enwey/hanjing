<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { navigateToParent } from '@/utils/routeNavigation'
import { formatShanghaiDateOnly } from '@/utils/dateTime'
import ImageUploadField from '@/components/ImageUploadField.vue'

const route = useRoute()
const router = useRouter()
const distributorId = computed(() => String(route.params.id || '').trim())

const loading = ref(false)
const saving = ref(false)
const errors = ref({ nickname: '', phone: '' })

const metaInfo = ref({
  code: '',
  loginName: '',
  sourceType: 'mini_app',
  regDate: '',
  status: 'active'
})

const formData = ref({
  nickname: '',
  phone: '',
  level: 'bronze',
  avatar_url: ''
})

const LEVEL_OPTIONS = [
  { label: '青铜推广员', value: 'bronze' },
  { label: '银牌推广员', value: 'silver' },
  { label: '金牌推广员', value: 'gold' },
  { label: '钻石推广员', value: 'diamond' }
]

const statusLabel = computed(() => {
  if (metaInfo.value.status === 'active') return '正常'
  if (metaInfo.value.status === 'disabled') return '已冻结'
  return '未激活'
})

const sourceLabel = computed(() => (metaInfo.value.sourceType === 'backend' ? '后台创建' : '小程序加入'))

function validateForm() {
  const next = { nickname: '', phone: '' }
  const name = formData.value.nickname.trim()
  const phone = formData.value.phone.trim()
  if (!name) next.nickname = '请输入推广员姓名'
  else if (name.length > 100) next.nickname = '姓名长度不能超过100个字符'
  if (phone && !/^1[3-9]\d{9}$/.test(phone)) next.phone = '请输入有效的11位手机号'
  errors.value = next
  return !next.nickname && !next.phone
}

async function fetchDetail() {
  if (!distributorId.value) return
  loading.value = true
  try {
    const res: any = await request.get(`/api/admin/distribution/promoters/${distributorId.value}`)
    if (res.code === 200 && res.data) {
      const d = res.data
      formData.value = {
        nickname: d.name || '',
        phone: d.phone || '',
        level: d.level || 'bronze',
        avatar_url: d.avatar_url || ''
      }
      metaInfo.value = {
        code: d.code || '',
        loginName: d.loginName || '',
        sourceType: d.sourceType || 'mini_app',
        regDate: d.regDate ? formatShanghaiDateOnly(d.regDate) : '—',
        status: d.status || 'active'
      }
    }
  } catch (error) {
    console.error(error)
    MessagePlugin.error('加载推广员信息失败')
  } finally {
    loading.value = false
  }
}

function handleBack() {
  navigateToParent(router, route, `/promoter/detail/${distributorId.value}`)
}

async function handleSave() {
  if (saving.value || !validateForm()) return
  saving.value = true
  try {
    const res: any = await request.put(`/api/admin/distribution/promoters/${distributorId.value}`, {
      nickname: formData.value.nickname.trim(),
      phone: formData.value.phone.trim(),
      level: formData.value.level,
      avatar_url: formData.value.avatar_url
    })
    if (res.code === 200) {
      MessagePlugin.success('推广员信息已更新')
      handleBack()
    }
  } catch (error: any) {
    MessagePlugin.error(error?.response?.data?.message || '保存失败')
  } finally {
    saving.value = false
  }
}

onMounted(fetchDetail)
</script>

<template>
  <div class="page-container promoter-edit-page">
    <div class="page-title-row">
      <div>
        <div class="page-title">编辑推广员</div>
        <div class="page-title-sub">维护推广员基础资料、联系方式与推广等级</div>
      </div>
      <div class="header-actions mobile-detail-actions">
        <t-button variant="outline" theme="default" @click="handleBack">取消</t-button>
        <t-button v-permission="'promoter:edit'" theme="primary" :loading="saving" @click="handleSave">保存修改</t-button>
      </div>
    </div>

    <t-loading :loading="loading" size="small" text="加载推广员信息...">
      <div class="panel">
        <div class="panel-header">
          <div class="panel-title">基础账号概览</div>
        </div>
        <div class="panel-body">
          <dl class="meta-grid">
            <div class="meta-item meta-full">
              <dt>推广码</dt>
              <dd>{{ metaInfo.code || '—' }}</dd>
            </div>
            <div class="meta-item">
              <dt>账号来源</dt>
              <dd>{{ sourceLabel }}</dd>
            </div>
            <div class="meta-item">
              <dt>当前状态</dt>
              <dd>{{ statusLabel }}</dd>
            </div>
            <div v-if="metaInfo.loginName" class="meta-item">
              <dt>登录账号</dt>
              <dd>{{ metaInfo.loginName }}</dd>
            </div>
            <div class="meta-item">
              <dt>注册日期</dt>
              <dd>{{ metaInfo.regDate || '—' }}</dd>
            </div>
          </dl>
        </div>
      </div>

      <div class="panel" style="margin-top: 16px;">
        <div class="panel-header">
          <div class="panel-title">编辑推广员资料</div>
        </div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label">推广员姓名<span class="required">*</span></label>
              <t-input
                v-model="formData.nickname"
                :maxlength="100"
                placeholder="请输入推广员姓名"
                @input="errors.nickname = ''"
              />
              <span v-if="errors.nickname" class="field-error">{{ errors.nickname }}</span>
            </div>

            <div class="form-group">
              <label class="form-label">联系电话</label>
              <t-input
                v-model="formData.phone"
                :maxlength="11"
                placeholder="选填，11位手机号"
                @input="errors.phone = ''"
              />
              <span v-if="errors.phone" class="field-error">{{ errors.phone }}</span>
            </div>

            <div class="form-group">
              <label class="form-label">推广员等级</label>
              <t-select v-model="formData.level" :options="LEVEL_OPTIONS" placeholder="请选择推广员等级" />
            </div>

            <div class="form-group full">
              <label class="form-label">推广员头像（选填）</label>
              <ImageUploadField
                v-model="formData.avatar_url"
                label="头像"
                context="promoter-avatar"
                :max-size-mb="2"
                ratio-label="1:1"
                :ratio="1"
                :min-width="240"
                :min-height="240"
                preview-ratio="1 / 1"
              />
            </div>
          </div>
        </div>
      </div>
    </t-loading>
  </div>
</template>

<style scoped>
.promoter-edit-page {
  max-width: 960px;
  margin-inline: auto;
}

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
  color: #9ca3af;
  margin-top: 4px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.panel {
  background: #ffffff;
  border-radius: 12px;
  border: 1px solid #f3f4f6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid #f3f4f6;
}

.panel-title {
  font-size: 15px;
  font-weight: 700;
  color: #111827;
}

.panel-body {
  padding: 20px;
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  margin: 0;
}

.meta-item {
  min-width: 0;
}

.meta-item dt {
  font-size: 12px;
  color: #6b7280;
  margin-bottom: 4px;
  white-space: nowrap;
}

.meta-item dd {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: #111827;
  overflow-wrap: anywhere;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.form-group.full {
  grid-column: 1 / -1;
}

.form-label {
  font-size: 13px;
  font-weight: 600;
  color: #374151;
  white-space: nowrap;
}

.form-label .required {
  color: #ef4444;
  margin-left: 2px;
}

.field-error {
  font-size: 12px;
  color: #ef4444;
}

@media (max-width: 768px) {
  .page-container,
  .promoter-edit-page,
  .panel,
  .panel-body,
  .form-group,
  .meta-item {
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }

  .panel-header {
    padding: 12px 14px;
  }

  .panel-body {
    padding: 14px !important;
    overflow: hidden;
  }

  .meta-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 12px;
  }

  .meta-full {
    grid-column: 1 / -1;
  }

  .form-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 10px 12px;
  }
}
</style>
