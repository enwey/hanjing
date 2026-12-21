<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { getPromoterUser, setPromoterAuth, getPromoterToken } from '@/utils/auth'

const loading = ref(false)
const saving = ref(false)
const form = ref({
  nickname: '',
  phone: '',
  loginName: '',
  role_name: '',
  levelLabel: '',
  inviteCode: ''
})

async function loadProfile() {
  loading.value = true
  try {
    const res: any = await request.get('/api/promoter/me')
    form.value = {
      nickname: res.data.nickname || '',
      phone: res.data.phone || '',
      loginName: res.data.login_name || '',
      role_name: res.data.role_name || '',
      levelLabel: res.data.levelLabel || '',
      inviteCode: res.data.inviteCode || ''
    }
  } catch (_error) {
    MessagePlugin.error('加载个人资料失败')
  } finally {
    loading.value = false
  }
}

async function saveProfile() {
  saving.value = true
  try {
    const res: any = await request.put('/api/promoter/profile', {
      nickname: form.value.nickname
    })
    const currentUser = getPromoterUser() || {}
    setPromoterAuth(getPromoterToken(), { ...currentUser, nickname: form.value.nickname, phone: form.value.phone })
    MessagePlugin.success(res.message || '资料已保存')
  } catch (_error) {
    MessagePlugin.error('保存个人资料失败')
  } finally {
    saving.value = false
  }
}

onMounted(loadProfile)
</script>

<template>
  <section class="profile-card">
    <div class="profile-header">
      <div>
        <div class="profile-title">账号资料</div>
        <div class="profile-sub">维护当前推广员昵称，登录账号由运营后台独立创建，手机号仅作联系方式。</div>
      </div>
    </div>

    <div v-if="loading" class="profile-empty">正在加载资料...</div>

    <div v-else class="profile-form">
      <label class="profile-field">
        <span>昵称</span>
        <input v-model="form.nickname" />
      </label>
      <label class="profile-field is-readonly">
        <span>登录账号</span>
        <input :value="form.loginName" readonly />
      </label>
      <label class="profile-field is-readonly">
        <span>手机号</span>
        <input :value="form.phone" readonly />
      </label>
      <label class="profile-field is-readonly">
        <span>角色</span>
        <input :value="form.role_name" readonly />
      </label>
      <label class="profile-field is-readonly">
        <span>邀请码</span>
        <input :value="form.inviteCode" readonly />
      </label>
    </div>

    <div class="profile-actions">
      <button class="btn btn-primary" :disabled="saving" @click="saveProfile">
        {{ saving ? '保存中...' : '保存资料' }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.profile-card {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #e5e7eb;
  padding: 20px;
  box-shadow: 0 1px 3px rgba(0,0,0,0.05);
}

.profile-title {
  font-size: 16px;
  font-weight: 600;
  color: #1f2937;
}

.profile-sub {
  font-size: 13px;
  color: #9ca3af;
  margin-top: 4px;
}

.profile-empty {
  color: #94a3b8;
  padding: 40px 0;
}

.profile-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-top: 20px;
}

.profile-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.profile-field span {
  font-size: 13px;
  color: #64748b;
}

.profile-field input {
  height: 42px;
  border-radius: 8px;
  border: 1px solid #dbe3ef;
  padding: 0 14px;
  outline: none;
  font-size: 13px;
}

.profile-field.is-readonly input {
  background: #f8fafc;
  color: #64748b;
}

.profile-actions {
  margin-top: 24px;
}

@media (max-width: 768px) {
  .profile-card {
    padding: 14px;
    border: none;
    border-radius: 16px;
  }

  .profile-form {
    grid-template-columns: 1fr;
    gap: 12px;
  }
}
</style>
