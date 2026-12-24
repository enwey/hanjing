<script setup lang="ts">
import { genderLabel } from '@/utils/gender'
import { hasPermission } from '@/utils/permission'
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import { resolveBreadcrumbs, resolveMenuPathFromRoute } from '@/utils/routeNavigation'

import { getMenuGroups, visibleMenuGroups } from '@/utils/menu'
import { useIsMobile } from '@/composables/useIsMobile'

const router = useRouter()
const route = useRoute()
const { isMobile } = useIsMobile()
const isMobileMenuVisible = ref(false)
const isSidebarCollapsed = ref(false)

const isMenuCollapsed = computed(() => isSidebarCollapsed.value)

const activeAppointmentCount = ref(0)

async function fetchAppointmentBadgeCount() {
  if (!visibleMenuGroups(userInfo.value).some(group => group.items.some(item => item.path === '/appointment'))) return
  try {
    const res: any = await request.get('/api/admin/appointments')
    if (res && res.code === 200) {
      // Find all appointments that are successfully booked (status is not pending_payment or cancelled) 
      // and their lifecycle has not ended (status is not finished/arrived or settled)
      const activeAppts = res.data.filter((item: any) => 
        ['pending', 'confirmed', 'waiting', 'checked_in', 'completed'].includes(item.status)
      )
      activeAppointmentCount.value = activeAppts.length
    }
  } catch (error) {
    console.error('Fetch appointment badge count error:', error)
  }
}

const menuGroups = computed(() => getMenuGroups(activeAppointmentCount.value, notifStats.value.withdrawCount))

const currentUserInfo = ref<any>({ name: '管理员', role_name: '超级管理员' })
const loadUserInfo = () => {
  const userInfoRaw = localStorage.getItem('user_info')
  try {
    currentUserInfo.value = userInfoRaw ? JSON.parse(userInfoRaw) : { name: '管理员', role_name: '超级管理员' }
  } catch {
    currentUserInfo.value = { name: '管理员', role_name: '超级管理员' }
  }
}
loadUserInfo()

const userInfo = computed(() => {
  return currentUserInfo.value
})

const filteredMenuGroups = computed(() => visibleMenuGroups(userInfo.value, menuGroups.value))

const currentActiveMenu = computed(() => {
  const targetPath = resolveMenuPathFromRoute(route)
  const existsInMenu = filteredMenuGroups.value.some(group =>
    group.items.some(item => item.path === targetPath)
  )
  return existsInMenu ? targetPath : route.path
})

const breadcrumbs = computed(() => {
  return resolveBreadcrumbs(router, route)
})

const mobilePageTitle = computed(() => {
  const list = breadcrumbs.value
  return list.length ? list[list.length - 1].label : '兴康明后台'
})

const mobileTabScrollRef = ref<HTMLElement | null>(null)

const mobileTabItems = computed(() => {
  const allItems = filteredMenuGroups.value.flatMap(g => g.items)
  const preferredPaths = ['/dashboard', '/appointment', '/patient/followups', '/order']
  const picked: typeof allItems = []
  for (const p of preferredPaths) {
    const found = allItems.find(item => item.path === p)
    if (found) picked.push(found)
  }
  for (const item of allItems) {
    if (!picked.some(p => p.path === item.path)) picked.push(item)
  }
  return picked
})

function scrollActiveTabIntoView() {
  if (!isMobile.value) return
  nextTick(() => {
    const container = mobileTabScrollRef.value
    if (!container) return
    const activeEl = container.querySelector('.mobile-tabbar-item.active') as HTMLElement | null
    if (!activeEl) return
    activeEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  })
}

function navigate(path: string) {
  isMobileMenuVisible.value = false
  router.push(path)
}

const isLogoutConfirmVisible = ref(false)

function logout() {
  isLogoutConfirmVisible.value = true
}

async function handleConfirmLogout() {
  isLogoutConfirmVisible.value = false
  let serverRevoked = false
  try {
    await request.post('/api/admin/logout')
    serverRevoked = true
  } catch {
    // Local cleanup still prevents this browser from continuing the session.
  }
  localStorage.removeItem('auth_token')
  localStorage.removeItem('user_info')
  if (serverRevoked) {
    MessagePlugin.success('已成功安全退出登录')
  } else {
    MessagePlugin.warning('本机已退出，服务端会话撤销失败')
  }
  await router.push('/login')
}

// ==========================================
// 👤 个人资料与修改密码逻辑
// ==========================================
const isProfileVisible = ref(false)
const profileForm = ref({
  name: '',
  phone: '',
  username: '',
  role_name: '',
  store_name: ''
})
const isSavingProfile = ref(false)

async function showProfileDialog() {
  try {
    const res: any = await request.get('/api/admin/me')
    if (res.code === 200) {
      profileForm.value = {
        name: res.data.name || '',
        phone: res.data.phone || '',
        username: res.data.username || '',
        role_name: res.data.role_name || '',
        store_name: res.data.store_name || '全店'
      }
      isProfileVisible.value = true
    }
  } catch (error) {
    MessagePlugin.error('获取个人资料失败')
  }
}

async function handleSaveProfile() {
  isSavingProfile.value = true
  try {
    const res: any = await request.put('/api/admin/profile', {
      name: profileForm.value.name,
      phone: profileForm.value.phone
    })
    if (res.code === 200) {
      MessagePlugin.success('修改个人资料成功')
      isProfileVisible.value = false
      
      // Update local and reactive user info
      currentUserInfo.value.name = profileForm.value.name
      localStorage.setItem('user_info', JSON.stringify(currentUserInfo.value))
    } else {
      MessagePlugin.error(res.message || '修改个人资料失败')
    }
  } catch (error: any) {
    MessagePlugin.error(error.response?.data?.message || '修改个人资料失败')
  } finally {
    isSavingProfile.value = false
  }
}

const isPasswordVisible = ref(false)
const passwordForm = ref({
  oldPassword: '',
  newPassword: '',
  confirmPassword: ''
})
const isSavingPassword = ref(false)

function showChangePasswordDialog() {
  passwordForm.value = {
    oldPassword: '',
    newPassword: '',
    confirmPassword: ''
  }
  isPasswordVisible.value = true
}

async function handleSavePassword() {
  if (!passwordForm.value.oldPassword) {
    MessagePlugin.warning('请输入原始密码')
    return
  }
  if (!passwordForm.value.newPassword) {
    MessagePlugin.warning('请输入新密码')
    return
  }
  if (passwordForm.value.newPassword.length < 6) {
    MessagePlugin.warning('新密码长度不能少于 6 位')
    return
  }
  if (passwordForm.value.newPassword !== passwordForm.value.confirmPassword) {
    MessagePlugin.warning('两次输入的新密码不一致')
    return
  }
  
  isSavingPassword.value = true
  try {
    const res: any = await request.put('/api/admin/change-password', {
      oldPassword: passwordForm.value.oldPassword,
      newPassword: passwordForm.value.newPassword
    })
    if (res.code === 200) {
      MessagePlugin.success('修改密码成功，请重新登录')
      isPasswordVisible.value = false
      setTimeout(() => {
        handleConfirmLogout()
      }, 1000)
    } else {
      MessagePlugin.error(res.message || '修改密码失败')
    }
  } catch (error: any) {
    MessagePlugin.error(error.response?.data?.message || '原始密码不正确或修改密码失败')
  } finally {
    isSavingPassword.value = false
  }
}

// ==========================================
// 🔍 全局搜索功能逻辑
// ==========================================
const isSearchVisible = ref(false)
const searchKeyword = ref('')
interface SearchPatient { id: number; name: string; phone: string; gender: number; age: number; member_level: string }
interface SearchAppointment { id: number; appointment_no: string; patient_name: string; appointment_date: string; status: string }
interface SearchOrder { id: number; order_no: string; pay_amount: number; status: string }
const searchResults = ref<{ patients: SearchPatient[]; appointments: SearchAppointment[]; orders: SearchOrder[] }>({ patients: [], appointments: [], orders: [] })
const isSearching = ref(false)
const activeSearchTab = ref('all')

// 计算当前 Tab 下是否有搜索结果
const hasSearchResults = computed(() => {
  if (activeSearchTab.value === 'all') {
    return searchResults.value.patients.length > 0 || searchResults.value.appointments.length > 0 || searchResults.value.orders.length > 0
  }
  if (activeSearchTab.value === 'patient') return searchResults.value.patients.length > 0
  if (activeSearchTab.value === 'appointment') return searchResults.value.appointments.length > 0
  if (activeSearchTab.value === 'order') return searchResults.value.orders.length > 0
  return false
})

let searchTimeout: any = null
watch(searchKeyword, (newVal) => {
  if (searchTimeout) clearTimeout(searchTimeout)
  if (!newVal.trim()) {
    searchResults.value = { patients: [], appointments: [], orders: [] }
    return
  }
  searchTimeout = setTimeout(() => {
    handleSearch()
  }, 300)
})

// 监听弹窗打开状态，关闭时重置搜索
watch(isSearchVisible, (isOpen) => {
  if (!isOpen) {
    searchKeyword.value = ''
    searchResults.value = { patients: [], appointments: [], orders: [] }
    activeSearchTab.value = 'all'
  }
})

async function handleSearch() {
  if (!['patient:view', 'appointment:view', 'order:view'].some(hasPermission)) return
  if (!searchKeyword.value.trim()) return
  isSearching.value = true
  try {
    const res = await request.get(`/api/admin/global-search?q=${encodeURIComponent(searchKeyword.value)}`)
    if (res && res.code === 200) {
      searchResults.value = res.data
    }
  } catch (error) {
    console.error('Search error:', error)
  } finally {
    isSearching.value = false
  }
}

function selectSearchResult(type: string, id: any) {
  isSearchVisible.value = false
  if (type === 'patient') {
    router.push(`/patient/detail/${id}`)
  } else if (type === 'appointment') {
    router.push(`/appointment/detail/${id}`)
  } else if (type === 'order') {
    router.push(`/order/detail/${id}`)
  }
}

// ==========================================
// 🔔 消息通知功能逻辑
// ==========================================
const isNotifVisible = ref(false)
const notifStats = ref({ withdrawCount: 0, appointmentCount: 0, orderCount: 0 })
const totalNotifCount = computed(() => notifStats.value.withdrawCount + notifStats.value.appointmentCount + notifStats.value.orderCount)

async function fetchNotifStats() {
  try {
    const res = await request.get('/api/admin/notifications/stats')
    if (res && res.code === 200) {
      notifStats.value = res.data
    }
    await fetchAppointmentBadgeCount()
  } catch (error) {
    console.error('Fetch notification stats error:', error)
  }
}

function handleNotifClick(type: string) {
  isNotifVisible.value = false
  if (type === 'withdraw') {
    router.push('/withdraw')
  } else if (type === 'appointment') {
    router.push('/appointment')
  } else if (type === 'order') {
    router.push('/order')
  }
}

// ==========================================
// 💬 私信与 IM 沟通逻辑
// ==========================================
const isChatVisible = ref(false)
const chatUsers = ref<any[]>([])
const selectedUserId = ref<number | null>(null)
const chatMessages = ref<any[]>([])
const chatInputText = ref('')
const isSendingMsg = ref(false)
const chatMessagesContainer = ref<HTMLElement | null>(null)
const searchUserQuery = ref('')

const filteredChatUsers = computed(() => {
  if (!searchUserQuery.value.trim()) return chatUsers.value
  const q = searchUserQuery.value.trim().toLowerCase()
  return chatUsers.value.filter(u => 
    (u.name && u.name.toLowerCase().includes(q)) || 
    (u.phone && u.phone.includes(q)) ||
    (u.lastMsg && u.lastMsg.toLowerCase().includes(q))
  )
})

function useQuickReply(text: string) {
  chatInputText.value = text
}

async function fetchChatUsers() {
  if (!hasPermission('patient:view')) return
  try {
    const res = await request.get('/api/admin/im/users')
    if (res && res.code === 200) {
      chatUsers.value = res.data
    }
  } catch (error) {
    console.error('Fetch chat users error:', error)
  }
}

async function selectChatUser(userId: number) {
  selectedUserId.value = userId
  await fetchChatMessages()
  // 标记该用户本地已读
  const user = chatUsers.value.find(u => u.id === userId)
  if (user) user.unread = 0
}

function handleMobileChatBack() {
  if (isMobile.value && selectedUserId.value) {
    selectedUserId.value = null
    return
  }
  isChatVisible.value = false
}

function consultationImageUrl(message: string) {
  if (!/^\[image\]\/uploads\/medical-attachments\//.test(message)) return ''
  const apiOrigin = import.meta.env.PROD ? '' : (import.meta.env.VITE_API_BASE_URL || '')
  return apiOrigin.replace(/\/$/, '') + message.slice(7)
}

async function fetchChatMessages() {
  if (!hasPermission('patient:view')) return
  if (!selectedUserId.value) return
  try {
    const res = await request.get(`/api/admin/im/messages?patient_id=${selectedUserId.value}`)
    if (res && res.code === 200) {
      chatMessages.value = res.data
      scrollToBottom()
    }
  } catch (error) {
    console.error('Fetch chat messages error:', error)
  }
}

async function sendChatMessage() {
  if (!hasPermission('patient:message')) return
  if (!selectedUserId.value || !chatInputText.value.trim() || isSendingMsg.value) return
  const text = chatInputText.value.trim()
  const patientId = selectedUserId.value
  isSendingMsg.value = true
  

  try {
    const res = await request.post('/api/admin/im/send', {
      patient_id: patientId,
      text: text
    })
    if (res && res.code === 200) {
      if (selectedUserId.value === patientId && chatInputText.value.trim() === text) chatInputText.value = ''
      await fetchChatMessages()
      await fetchChatUsers()
    }
  } catch (error) {
    MessagePlugin.error('消息发送失败，请重试')
  } finally {
    isSendingMsg.value = false
  }
}

function scrollToBottom() {
  nextTick(() => {
    if (chatMessagesContainer.value) {
      chatMessagesContainer.value.scrollTop = chatMessagesContainer.value.scrollHeight
    }
  })
}

// 开启 IM 轮询
let chatInterval: any = null
watch(isChatVisible, (isOpen) => {
  if (isOpen) {
    fetchChatUsers()
    chatInterval = setInterval(() => {
      fetchChatUsers()
      if (selectedUserId.value) {
        fetchChatMessages()
      }
    }, 4000)
  } else {
    if (chatInterval) clearInterval(chatInterval)
    selectedUserId.value = null
    chatMessages.value = []
  }
})

// ==========================================
// 生命周期挂载
// ==========================================
let notifInterval: any = null
let compactLayoutMedia: MediaQueryList | null = null
function handleCompactLayout(event: MediaQueryListEvent | MediaQueryList) {
  if (event.matches) isSidebarCollapsed.value = true
}
function handleAuthStorageChange(event: StorageEvent) {
  const authWasCleared = event.storageArea === localStorage
    && (event.key === 'auth_token' || event.key === null)
    && !event.newValue
  if (!authWasCleared) return

  localStorage.removeItem('user_info')
  if (route.name !== 'login') {
    MessagePlugin.warning('登录状态已在其他标签页退出')
    router.replace('/login')
  }
}

watch([currentActiveMenu, isMobile], () => {
  scrollActiveTabIntoView()
})

onMounted(() => {
  fetchNotifStats()
  notifInterval = setInterval(() => {
    fetchNotifStats()
  }, 20000)
  window.addEventListener('storage', handleAuthStorageChange)
  window.addEventListener('admin-permissions-updated', loadUserInfo)
  compactLayoutMedia = window.matchMedia('(max-width: 640px)')
  handleCompactLayout(compactLayoutMedia)
  compactLayoutMedia.addEventListener('change', handleCompactLayout)
  scrollActiveTabIntoView()
})

onUnmounted(() => {
  if (notifInterval) clearInterval(notifInterval)
  if (chatInterval) clearInterval(chatInterval)
  window.removeEventListener('storage', handleAuthStorageChange)
  window.removeEventListener('admin-permissions-updated', loadUserInfo)
  compactLayoutMedia?.removeEventListener('change', handleCompactLayout)
  compactLayoutMedia = null
})
</script>

<template>
  <t-layout class="app-layout">
    <div 
      v-if="!isMobile"
      class="sidebar-toggle-btn"
      @click="isSidebarCollapsed = !isSidebarCollapsed"
      :style="{ left: isMenuCollapsed ? '52px' : '180px' }"
      title="隐藏/展开菜单栏"
    >
      <svg v-if="!isSidebarCollapsed" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="15 18 9 12 15 6"></polyline>
      </svg>
      <svg v-else viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    </div>

    <t-aside 
      v-if="!isMobile"
      :width="isMenuCollapsed ? '64px' : '192px'" 
      class="app-sidebar" 
      :class="{ collapsed: isMenuCollapsed }"
    >
      <t-menu
        theme="dark"
        :value="currentActiveMenu"
        :collapsed="isMenuCollapsed"
        style="width: 100%; height: 100%; display: flex; flex-direction: column; background: #0F172A;"
      >
        <template #logo>
          <div class="sidebar-logo">
            <div class="sidebar-logo-icon">
              <img class="sidebar-logo-icon__image" src="/brand-logo.png" alt="兴康明诊所" />
            </div>
            <div class="sidebar-logo-text" :class="{ 'logo-hidden': isMenuCollapsed }">
              兴康明
              <small>管理后台 v1.0</small>
            </div>
          </div>
        </template>

        <t-menu-group v-for="group in filteredMenuGroups" :key="group.title" :title="group.title">
          <t-menu-item 
            v-for="item in group.items" 
            :key="item.path" 
            :value="item.path"
            @click="navigate(item.path)"
          >
            <template #icon>
              <t-tooltip :content="item.label" placement="right" :disabled="!isMenuCollapsed">
                <span class="nav-icon" style="display: inline-flex; align-items: center; justify-content: center;">
                  <AppIcon :name="item.icon" :size="16" />
                </span>
              </t-tooltip>
            </template>
            <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
              <span>{{ item.label }}</span>
              <span v-if="item.badge && !isMenuCollapsed" class="nav-badge" :class="item.badgeColor">{{ item.badge }}</span>
            </div>
          </t-menu-item>
        </t-menu-group>
      </t-menu>
    </t-aside>

    <t-drawer
      v-if="isMobile"
      v-model:visible="isMobileMenuVisible"
      placement="bottom"
      size="82vh"
      :header="false"
      :footer="false"
      class="mobile-nav-drawer"
    >
      <div class="mobile-launcher">
        <div class="mobile-launcher-handle"></div>
        <div class="mobile-launcher-header">
          <div class="mobile-launcher-user">
            <div class="mobile-launcher-avatar">{{ userInfo.name ? userInfo.name[0] : '管' }}</div>
            <div>
              <div class="mobile-launcher-name">{{ userInfo.name || '管理员' }}</div>
              <div class="mobile-launcher-role">{{ userInfo.role_name || '超级管理员' }} · 兴康明诊所</div>
            </div>
          </div>
          <button type="button" class="mobile-launcher-close" aria-label="关闭菜单" @click="isMobileMenuVisible = false">×</button>
        </div>

        <div class="mobile-launcher-scroll">
          <div v-for="group in filteredMenuGroups" :key="group.title" class="mobile-launcher-group">
            <div class="mobile-launcher-group-title">{{ group.title }}</div>
            <div class="mobile-launcher-grid">
              <button
                v-for="item in group.items"
                :key="item.path"
                type="button"
                class="mobile-launcher-tile"
                :class="{ active: currentActiveMenu === item.path }"
                @click="navigate(item.path)"
              >
                <span class="mobile-launcher-icon">
                  <AppIcon :name="item.icon" :size="20" />
                  <span v-if="item.badge" class="mobile-launcher-badge" :class="item.badgeColor">{{ item.badge }}</span>
                </span>
                <span class="mobile-launcher-label">{{ item.label }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </t-drawer>

    <t-layout style="flex: 1; height: 100vh; display: flex; flex-direction: column; min-width: 0; overflow: hidden;">
      <t-header class="topbar">
        <div v-if="isMobile" class="mobile-topbar-left">
          <button type="button" class="topbar-icon-btn mobile-menu-btn" aria-label="打开菜单" @click="isMobileMenuVisible = true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
              <line x1="3" y1="6" x2="21" y2="6"></line>
              <line x1="3" y1="12" x2="21" y2="12"></line>
              <line x1="3" y1="18" x2="21" y2="18"></line>
            </svg>
          </button>
          <span class="mobile-page-title">{{ mobilePageTitle }}</span>
        </div>
        <div v-else class="topbar-breadcrumb">
          <template v-for="(item, index) in breadcrumbs" :key="index">
            <span 
              v-if="index < breadcrumbs.length - 1" 
              class="breadcrumb-link" 
              @click="navigate(item.path)"
            >
              {{ item.label }}
            </span>
            <span v-else class="current">{{ item.label }}</span>
            <span v-if="index < breadcrumbs.length - 1" class="sep">/</span>
          </template>
        </div>
        <div class="topbar-right">
          <button v-if="isMobile" type="button" class="topbar-icon-btn" aria-label="全局搜索" @click="isSearchVisible = true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
          </button>
          <!-- 🔍 全局搜索按钮 -->
          <div class="topbar-search" @click="isSearchVisible = true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="search-icon-svg">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <span>搜索预约/患者/订单...</span>
          </div>

          <!-- 🔔 消息通知/待办 Popup -->
          <t-popup trigger="click" placement="bottom-right" v-model="isNotifVisible" overlay-class-name="notif-popup-overlay">
            <button class="topbar-icon-btn notif-btn">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="topbar-icon-svg">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
                <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
              </svg>
              <span v-if="totalNotifCount > 0" class="dot"></span>
            </button>
            <template #content>
              <div class="notification-dropdown">
                <div class="notif-header">
                  <span>系统待办与通知</span>
                  <t-tag size="small" theme="danger" shape="round" v-if="totalNotifCount > 0">{{ totalNotifCount }}</t-tag>
                </div>
                <div class="notif-list">
                  <div class="notif-item notif-withdraw" @click="handleNotifClick('withdraw')" v-if="notifStats.withdrawCount > 0">
                    <div class="notif-icon-wrapper">
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="notif-svg-icon">
                        <rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect>
                        <line x1="1" y1="10" x2="23" y2="10"></line>
                      </svg>
                    </div>
                    <div class="notif-info">
                      <div class="notif-title">提现审批提醒</div>
                      <div class="notif-desc">有 {{ notifStats.withdrawCount }} 笔推广员提现申请等待您的审核。</div>
                    </div>
                  </div>
                  <div class="notif-item notif-appointment" @click="handleNotifClick('appointment')" v-if="notifStats.appointmentCount > 0">
                    <div class="notif-icon-wrapper">
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="notif-svg-icon">
                        <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
                        <line x1="16" y1="2" x2="16" y2="6"></line>
                        <line x1="8" y1="2" x2="8" y2="6"></line>
                        <line x1="3" y1="10" x2="21" y2="10"></line>
                      </svg>
                    </div>
                    <div class="notif-info">
                      <div class="notif-title">挂号预约提醒</div>
                      <div class="notif-desc">有 {{ notifStats.appointmentCount }} 个患者挂号预约需要确认。</div>
                    </div>
                  </div>
                  <div class="notif-item notif-order" @click="handleNotifClick('order')" v-if="notifStats.orderCount > 0">
                    <div class="notif-icon-wrapper">
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="notif-svg-icon">
                        <line x1="16.5" y1="9.4" x2="7.5" y2="4.21"></line>
                        <polygon points="12 22.08 12 12 3 6.92 3 17.08 12 22.08"></polygon>
                        <polygon points="12 22.08 21 17.08 21 6.92 12 12 12 22.08"></polygon>
                        <polygon points="12 12 21 6.92 12 1.84 3 6.92 12 12"></polygon>
                      </svg>
                    </div>
                    <div class="notif-info">
                      <div class="notif-title">订单发货提醒</div>
                      <div class="notif-desc">有 {{ notifStats.orderCount }} 笔支付成功的订单等待打单发货。</div>
                    </div>
                  </div>
                  <div class="notif-empty" v-if="totalNotifCount === 0">
                    <div class="notif-empty-icon">
                      <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
                        <polyline points="22 4 12 14.01 9 11.01"></polyline>
                      </svg>
                    </div>
                    <div class="notif-empty-text">暂无待办事项，工作井然有序</div>
                  </div>
                </div>
              </div>
            </template>
          </t-popup>

          <!-- 💬 私信与 IM 沟通按钮 -->
          <button class="topbar-icon-btn chat-btn" style="margin-right: 4px;" @click="isChatVisible = true">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="topbar-icon-svg">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
            </svg>
            <span v-if="chatUsers.some(u => u.unread)" class="chat-badge"></span>
          </button>
          
          <!-- 👤 用户中心 Popup -->
          <t-popup trigger="click" placement="bottom-right" overlay-class-name="user-popup-overlay">
            <div class="topbar-user" style="cursor: pointer; user-select: none;">
              <div class="topbar-avatar">{{ userInfo.name ? userInfo.name[0] : '管' }}</div>
              <div class="topbar-user-info">
                <div class="topbar-user-name" style="display: flex; align-items: center; gap: 4px;">
                  <span>{{ userInfo.name || '管理员' }}</span>
                  <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.7;">
                    <polyline points="6 9 12 15 18 9"></polyline>
                  </svg>
                </div>
                <div class="topbar-user-role">{{ userInfo.role_name || '超级管理员' }}</div>
              </div>
            </div>
            <template #content>
              <div class="user-dropdown-menu">
                <div class="user-dropdown-header">
                  <div class="header-avatar">{{ userInfo.name ? userInfo.name[0] : '管' }}</div>
                  <div class="header-info">
                    <div class="header-name">{{ userInfo.name || '管理员' }}</div>
                    <div class="header-role-badge">{{ userInfo.role_name || '超级管理员' }}</div>
                  </div>
                </div>
                <div class="user-menu-divider"></div>
                <div class="user-menu-item" @click="showProfileDialog">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="menu-icon">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                    <circle cx="12" cy="7" r="4"></circle>
                  </svg>
                  <span>个人资料</span>
                </div>
                <div class="user-menu-item" @click="showChangePasswordDialog">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="menu-icon">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                    <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                  </svg>
                  <span>修改密码</span>
                </div>
                <div class="user-menu-divider"></div>
                <div class="user-menu-item logout" @click="logout">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="menu-icon">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
                    <polyline points="16 17 21 12 16 7"></polyline>
                    <line x1="21" y1="12" x2="9" y2="12"></line>
                  </svg>
                  <span>退出登录</span>
                </div>
              </div>
            </template>
          </t-popup>
        </div>
      </t-header>
      <t-content class="app-content">
        <router-view />
      </t-content>
      <nav v-if="isMobile" class="mobile-tabbar" aria-label="移动端快捷导航">
        <div ref="mobileTabScrollRef" class="mobile-tabbar-scroll">
          <button
            v-for="item in mobileTabItems"
            :key="item.path"
            type="button"
            class="mobile-tabbar-item"
            :class="{ active: currentActiveMenu === item.path }"
            @click="navigate(item.path)"
          >
            <AppIcon :name="item.icon" :size="18" />
            <span>{{ item.label }}</span>
            <span v-if="item.badge" class="mobile-tabbar-dot"></span>
          </button>
        </div>
        <button
          type="button"
          class="mobile-tabbar-item mobile-tabbar-all"
          @click="isMobileMenuVisible = true"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <rect x="3" y="3" width="7" height="7" rx="1.5"></rect>
            <rect x="14" y="3" width="7" height="7" rx="1.5"></rect>
            <rect x="3" y="14" width="7" height="7" rx="1.5"></rect>
            <rect x="14" y="14" width="7" height="7" rx="1.5"></rect>
          </svg>
          <span>全部</span>
        </button>
      </nav>
    </t-layout>

    <!-- ==========================================
         ⏻ 退出登录确认 Dialog
         ========================================== -->
    <t-dialog
      v-model:visible="isLogoutConfirmVisible"
      header="退出登录"
      theme="warning"
      confirm-btn="确认退出"
      cancel-btn="取消"
      @confirm="handleConfirmLogout"
      @cancel="isLogoutConfirmVisible = false"
    >
      <div style="padding: 12px 0; font-size: 14.5px; color: #374151;">
        您确定要安全退出当前系统账号吗？退出后将返回登录界面。
      </div>
    </t-dialog>

    <!-- ==========================================
         👤 个人资料 Dialog
         ========================================== -->
    <t-dialog
      v-model:visible="isProfileVisible"
      header="个人资料"
      width="450px"
      confirm-btn="保存"
      cancel-btn="取消"
      @confirm="handleSaveProfile"
      @cancel="isProfileVisible = false"
      :confirm-loading="isSavingProfile"
    >
      <div class="dialog-two-col-grid">
        <div style="display: flex; flex-direction: column; gap: 6px; min-width: 0;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">用户名 (不可修改)</span>
          <t-input :value="profileForm.username" disabled />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px; min-width: 0;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">角色名称 (不可修改)</span>
          <t-input :value="profileForm.role_name" disabled />
        </div>
        <div class="dialog-col-full" style="display: flex; flex-direction: column; gap: 6px; min-width: 0;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">所属门店 (不可修改)</span>
          <t-input :value="profileForm.store_name" disabled />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px; min-width: 0;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">真实姓名</span>
          <t-input v-model="profileForm.name" placeholder="请输入真实姓名" />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px; min-width: 0;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">联系电话</span>
          <t-input v-model="profileForm.phone" placeholder="请输入联系电话" />
        </div>
      </div>
    </t-dialog>

    <!-- ==========================================
         🔑 修改密码 Dialog
         ========================================== -->
    <t-dialog
      v-model:visible="isPasswordVisible"
      header="修改密码"
      width="450px"
      destroy-on-close
      confirm-btn="确认修改"
      cancel-btn="取消"
      @confirm="handleSavePassword"
      @cancel="isPasswordVisible = false"
      :confirm-loading="isSavingPassword"
    >
      <div v-if="isPasswordVisible" style="padding: 8px 0; display: flex; flex-direction: column; gap: 16px;">
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">原始密码</span>
          <t-input v-model="passwordForm.oldPassword" type="password" autocomplete="current-password" placeholder="请输入原始密码" clearable />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">新密码</span>
          <t-input v-model="passwordForm.newPassword" type="password" autocomplete="new-password" placeholder="请输入新密码 (不少于6位)" clearable />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <span style="font-size: 13px; color: #4B5563; font-weight: 500;">确认新密码</span>
          <t-input v-model="passwordForm.confirmPassword" type="password" autocomplete="new-password" placeholder="请再次输入新密码进行确认" clearable />
        </div>
      </div>
    </t-dialog>

    <!-- ==========================================
         🔍 全局搜索 Dialog
         ========================================== -->
    <t-dialog
      v-model:visible="isSearchVisible"
      header="全局搜索"
      :footer="false"
      width="540px"
      destroy-on-close
    >
      <div style="display: flex; flex-direction: column; gap: 16px;">
        <t-input
          v-model="searchKeyword"
          placeholder="输入患者姓名/手机号/预约单号/订单号进行搜索..."
          clearable
          auto-focus
          @change="handleSearch"
          @enter="handleSearch"
        >
          <template #prefix-icon>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: #9CA3AF;">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
          </template>
        </t-input>

        <!-- 切换类型 Tab -->
        <t-tabs v-model="activeSearchTab" style="margin-bottom: 4px;">
          <t-tab-panel value="all" label="全部" />
          <t-tab-panel value="patient" :label="`患者档案 (${searchResults.patients.length})`" />
          <t-tab-panel value="appointment" :label="`预约记录 (${searchResults.appointments.length})`" />
          <t-tab-panel value="order" :label="`订单记录 (${searchResults.orders.length})`" />
        </t-tabs>

        <t-loading :loading="isSearching">
          <!-- 没有任何匹配（无关键字或当前 Tab 没有返回结果） -->
          <div v-if="!hasSearchResults" style="padding: 24px 0; text-align: center; color: #94A3B8; font-size: 13px;">
            {{ searchKeyword ? '该分类下无匹配搜索结果' : '请输入关键字开始搜索...' }}
          </div>
          
          <div v-else class="global-search-results" style="display: flex; flex-direction: column; gap: 16px; max-height: 400px; overflow-y: auto; padding-right: 8px;">
            <!-- Patients -->
            <div v-if="(activeSearchTab === 'all' || activeSearchTab === 'patient') && searchResults.patients.length > 0">
              <div style="font-size: 11px; font-weight: 600; color: #64748B; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px;">患者档案</div>
              <div style="display: flex; flex-direction: column; gap: 8px;">
                <div
                  v-for="p in searchResults.patients"
                  :key="p.id"
                  class="search-result-item"
                  @click="selectSearchResult('patient', p.id)"
                >
                  <div>
                    <strong style="color: #1E293B; font-size: 13px;">{{ p.name }}</strong>
                    <span style="font-size: 12px; color: #64748B; margin-left: 8px;">{{ p.phone }}</span>
                    <span style="font-size: 11px; color: #94A3B8; margin-left: 8px;">{{ genderLabel(p.gender) }} · {{ p.age }}岁</span>
                  </div>
                  <t-tag size="small" theme="primary" variant="light">{{ p.member_level === 'vip' ? 'VIP' : '普通' }}</t-tag>
                </div>
              </div>
            </div>

            <!-- Appointments -->
            <div v-if="(activeSearchTab === 'all' || activeSearchTab === 'appointment') && searchResults.appointments.length > 0">
              <div style="font-size: 11px; font-weight: 600; color: #64748B; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px;">预约记录</div>
              <div style="display: flex; flex-direction: column; gap: 8px;">
                <div
                  v-for="a in searchResults.appointments"
                  :key="a.id"
                  class="search-result-item"
                  @click="selectSearchResult('appointment', a.id)"
                >
                  <div>
                    <strong style="color: #1E293B; font-size: 13px;">{{ a.appointment_no }}</strong>
                    <span style="font-size: 12px; color: #64748B; margin-left: 8px;">患者: {{ a.patient_name }}</span>
                    <span style="font-size: 11px; color: #94A3B8; margin-left: 8px;">日期: {{ a.appointment_date }}</span>
                  </div>
                  <t-tag size="small" :theme="a.status === 'completed' ? 'success' : (a.status === 'pending' ? 'warning' : 'default')" variant="light">
                    {{ a.status === 'completed' ? '已就诊' : (a.status === 'pending' ? '待审核' : (a.status === 'confirmed' ? '已确认' : a.status)) }}
                  </t-tag>
                </div>
              </div>
            </div>

            <!-- Orders -->
            <div v-if="(activeSearchTab === 'all' || activeSearchTab === 'order') && searchResults.orders.length > 0">
              <div style="font-size: 11px; font-weight: 600; color: #64748B; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px;">订单记录</div>
              <div style="display: flex; flex-direction: column; gap: 8px;">
                <div
                  v-for="o in searchResults.orders"
                  :key="o.id"
                  class="search-result-item"
                  @click="selectSearchResult('order', o.id)"
                >
                  <div>
                    <strong style="color: #1E293B; font-size: 13px;">订单号: {{ o.order_no }}</strong>
                    <span style="font-size: 12px; color: #64748B; margin-left: 8px;">金额: ¥{{ (o.pay_amount / 100).toFixed(2) }}</span>
                  </div>
                  <t-tag size="small" :theme="o.status === 'shipped' || o.status === 'completed' ? 'success' : 'primary'" variant="light">
                    {{ o.status === 'paid' ? '待发货' : (o.status === 'shipped' ? '已发货' : (o.status === 'completed' ? '已完成' : o.status)) }}
                  </t-tag>
                </div>
              </div>
            </div>
          </div>
        </t-loading>
      </div>
    </t-dialog>

    <!-- ==========================================
         💬 私信与 IM Drawer
         ========================================== -->
    <t-drawer
      v-model:visible="isChatVisible"
      :size="isMobile ? '100%' : '960px'"
      :close-btn="!isMobile"
      :footer="false"
      :body-style="{ padding: 0, overflow: 'hidden' }"
      destroy-on-close
    >
      <template #header>
        <div class="chat-drawer-header">
          <button
            v-if="isMobile"
            type="button"
            class="chat-mobile-back-btn"
            @click="handleMobileChatBack"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="15 18 9 12 15 6"></polyline>
            </svg>
            <span>返回</span>
          </button>
          <span class="chat-drawer-title">
            {{ isMobile && selectedUserId ? (chatUsers.find(u => u.id === selectedUserId)?.name || '在线咨询') : '在线咨询（实时聊天）' }}
          </span>
        </div>
      </template>
      <div class="chat-container">
        <!-- Sidebar -->
        <div v-show="!isMobile || !selectedUserId" class="chat-sidebar">
          <div class="chat-search-bar">
            <div class="chat-search-input-wrapper">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="chat-search-icon">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
              <input
                v-model="searchUserQuery"
                type="text"
                placeholder="搜索患者姓名/电话..."
                class="chat-search-input"
              />
            </div>
          </div>
          <div class="chat-user-list">
            <div
              v-for="user in filteredChatUsers"
              :key="user.id"
              class="chat-user-item"
              :class="{ active: selectedUserId === user.id }"
              @click="selectChatUser(user.id)"
            >
              <div class="chat-avatar">{{ user.name ? user.name[0] : '患' }}</div>
              <div class="chat-user-detail">
                <div class="chat-user-top">
                  <span class="name">{{ user.name }}</span>
                  <span class="time">{{ user.time || '刚刚' }}</span>
                </div>
                <div class="chat-last-msg">{{ user.lastMsg }}</div>
              </div>
              <div v-if="user.unread" class="chat-unread-dot"></div>
            </div>
            <div v-if="filteredChatUsers.length === 0" class="chat-sidebar-empty">
              未找到相关患者
            </div>
          </div>
        </div>

        <!-- Main Chat Pane -->
        <div v-if="selectedUserId" class="chat-main">
          <div class="chat-header">
            <div class="chat-header-left">
              <span class="chat-online-pulse"></span>
              <strong class="chat-header-name">{{ chatUsers.find(u => u.id === selectedUserId)?.name || '沟通中' }}</strong>
              <span class="chat-header-desc">咨询通道 ({{ chatUsers.find(u => u.id === selectedUserId)?.phone }})</span>
            </div>
          </div>

          <div class="chat-messages" ref="chatMessagesContainer">
            <div
              v-for="(msg, index) in chatMessages"
              :key="index"
              class="chat-bubble-row"
              :class="{ mine: msg.sender !== 'patient' }"
            >
              <div class="chat-avatar-sm" :class="msg.sender === 'patient' ? 'patient-avatar' : 'doctor-avatar'">
                {{ msg.sender === 'patient' ? '患' : '医' }}
              </div>
              <div class="chat-bubble">
                <img v-if="consultationImageUrl(msg.text)" :src="consultationImageUrl(msg.text)" alt="咨询图片" style="max-width: 100%; max-height: 240px;" />
                <span v-else>{{ msg.text }}</span>
              </div>
            </div>
          </div>

          <div class="chat-input-area">
            <!-- Quick Replies -->
            <div class="chat-quick-replies">
              <span class="quick-reply-label">快捷回复:</span>
              <span class="quick-reply-tag" @click="useQuickReply('您好，兴康明客服，请问有什么可以帮您？')">打招呼</span>
              <span class="quick-reply-tag" @click="useQuickReply('好的，已为您确认了该挂号预约，您可以前往“我的挂号”查看详细信息。')">确认预约</span>
              <span class="quick-reply-tag" @click="useQuickReply('您的订单已成功打单发货，快递单号已生成，请耐心等待配送。')">发货提醒</span>
              <span class="quick-reply-tag" @click="useQuickReply('请问您目前主要有哪些不适症状？使用止鼾设备后有什么改善吗？')">常规问询</span>
            </div>
            
            <t-textarea
              v-model="chatInputText"
              placeholder="请输入给患者的回复内容，按 Enter 键发送..."
              :autosize="{ minRows: 2, maxRows: 4 }"
              @enter="sendChatMessage"
            />
            <div class="chat-send-btn-row">
              <span class="chat-input-hint">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; vertical-align: -1px;">
                  <circle cx="12" cy="12" r="10"></circle>
                  <line x1="12" y1="16" x2="12" y2="12"></line>
                  <line x1="12" y1="8" x2="12.01" y2="8"></line>
                </svg>
                消息记录
              </span>
              <t-button theme="primary" size="medium" :loading="isSendingMsg" v-permission="'patient:message'" @click="sendChatMessage" class="chat-send-btn">
                <span>发送消息</span>
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-left: 6px;">
                  <line x1="22" y1="2" x2="11" y2="13"></line>
                  <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                </svg>
              </t-button>
            </div>
          </div>
        </div>

        <!-- Empty State -->
        <div v-else-if="!isMobile" class="chat-empty-state">
          <div class="chat-empty-icon-wrapper">
            <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
            </svg>
          </div>
          <div class="chat-empty-title">在线咨询工作台</div>
          <div class="chat-empty-desc">选择左侧患者列表以开始实时双向聊天对话</div>
        </div>
      </div>
    </t-drawer>
  </t-layout>
</template>

<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
.app-layout { height: 100vh; width: 100vw; display: flex; flex-direction: row !important; position: relative; overflow: hidden; }

/* === Sidebar CSS Styles === */
.app-sidebar {
  width: 192px;
  background: #0F172A;
  display: flex;
  flex-direction: column;
  height: 100vh;
  flex-shrink: 0;
  border-right: 1px solid rgba(255,255,255,0.06);
  transition: width 0.2s ease-in-out !important;
}
.app-sidebar.collapsed {
  width: 64px !important;
}

/* Customize TDesign Menu dark theme to match our aesthetic */
.app-sidebar .t-menu {
  background-color: #0F172A !important;
  font-family: inherit;
  overflow-y: auto;
  overflow-x: hidden;
  border-right: none !important;
}

/* Ensure t-menu__content stretches to occupy full width so badge aligns to the right */
.app-sidebar:not(.collapsed) .t-menu__content {
  flex: 1 !important;
  display: flex !important;
  align-items: center !important;
  width: 100% !important;
  overflow: hidden !important;
}
.app-sidebar.collapsed .t-menu__content {
  display: none !important;
}

/* Hide TDesign's default active indicator bar */
.app-sidebar .t-menu__item.t-is-active::after {
  display: none !important;
}

/* Scrollbar styling for the sidebar menu */
.app-sidebar .t-menu::-webkit-scrollbar {
  width: 4px;
}
.app-sidebar .t-menu::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.1);
  border-radius: 2px;
}
.app-sidebar .t-menu::-webkit-scrollbar-track {
  background: transparent;
}

.app-sidebar:not(.collapsed) .t-menu-group__title {
  font-size: 10px !important;
  text-transform: uppercase;
  letter-spacing: 1px;
  color: rgba(148,163,184,0.5) !important;
  padding: 16px 24px 8px !important;
  line-height: 1 !important;
}
.app-sidebar.collapsed .t-menu-group__title {
  display: none !important;
}

/* Universal menu item styles */
.app-sidebar .t-menu__item {
  height: 40px !important;
  line-height: 40px !important;
  border-radius: 8px !important;
  color: #94A3B8 !important;
  font-size: 13px !important;
  font-weight: 500 !important;
  transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1) !important;
  position: relative;
  overflow: hidden;
}
.app-sidebar:not(.collapsed) .t-menu__item:hover {
  background-color: #1E293B !important;
  color: #e2e8f0 !important;
  transform: translateX(4px);
}
.app-sidebar:not(.collapsed) .t-menu__item.t-is-active {
  background-color: rgba(59,107,245,0.15) !important;
  color: #fff !important;
  font-weight: 600 !important;
  transform: translateX(4px);
}
.app-sidebar.collapsed .t-menu__item:hover,
.app-sidebar.collapsed .t-menu__item.t-is-active {
  background-color: #1E293B !important;
  color: #fff !important;
}
.app-sidebar .t-menu__item.t-is-active .nav-icon {
  color: #5A85F5 !important;
}
.app-sidebar:not(.collapsed) .t-menu__item.t-is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 15%;
  height: 70%;
  width: 3px;
  background-color: #3B6BF5;
  border-radius: 9999px;
}

/* Fade Transform Routing Transition */
.fade-transform-enter-active,
.fade-transform-leave-active {
  transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}
.fade-transform-enter-from {
  opacity: 0;
  transform: translateX(-15px);
}
.fade-transform-leave-to {
  opacity: 0;
  transform: translateX(15px);
}

/* Expanded state item size and spacing */
.app-sidebar:not(.collapsed) .t-menu__item {
  margin: 4px 12px !important;
  width: calc(100% - 24px) !important;
  padding: 0 12px !important;
}

/* Collapsed state item size and spacing */
.app-sidebar.collapsed .t-menu__item {
  width: 40px !important;
  height: 40px !important;
  margin: 4px 12px !important;
  padding: 0 !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
}

.app-sidebar.collapsed .t-menu,
.app-sidebar.collapsed .t-menu-group,
.app-sidebar.collapsed .t-default-menu__inner,
.app-sidebar.collapsed .t-menu-group__list {
  padding: 0 !important;
  margin: 0 !important;
}

/* Align icons */
.app-sidebar .nav-icon {
  font-size: 16px !important;
  width: 20px !important;
  text-align: center !important;
  display: inline-block !important;
  flex-shrink: 0 !important;
  line-height: 1 !important;
}
.app-sidebar:not(.collapsed) .nav-icon {
  margin-right: 16px !important;
}
.app-sidebar.collapsed .nav-icon {
  margin-right: 0 !important;
  width: 100% !important;
  height: 100% !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
}

/* Sidebar Logo */
.sidebar-logo {
  height: 100% !important;
  margin-left: 0 !important;
  padding: 0 24px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: flex-start !important;
  gap: 12px !important;
  flex-shrink: 0 !important;
  width: 100%;
  box-sizing: border-box !important;
}
.app-sidebar.collapsed .sidebar-logo {
  justify-content: center !important;
  padding: 0 !important;
  margin-left: 0 !important;
  gap: 0 !important;
}
.sidebar-logo-icon {
  width: 32px; height: 32px;
  border-radius: 8px;
  background: #3B6BF5;
  display: flex; align-items: center; justify-content: center;
  font-size: 16px; color: #fff;
  flex-shrink: 0;
}
.sidebar-logo-icon__image {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
  border-radius: 8px;
}
.sidebar-logo-text {
  color: #fff; font-size: 16px; font-weight: 700; line-height: 1.2;
  transition: opacity 0.2s ease-in-out, max-width 0.2s ease-in-out;
  max-width: 150px;
  opacity: 1;
  overflow: hidden;
  white-space: nowrap;
}
.sidebar-logo-text.logo-hidden {
  max-width: 0;
  opacity: 0;
  display: none !important;
}
.sidebar-logo-text small { font-size: 11px; color: #94A3B8; font-weight: 400; display: block; margin-top: 2px; }

/* Badges styling from UI spec */
.nav-badge {
  font-size: 10px;
  padding: 2px 7px;
  border-radius: 9999px;
  font-weight: 600;
  line-height: 1;
}
.nav-badge.red { background: #EF4444; color: #fff; }
.nav-badge.blue { background: #3B6BF5; color: #fff; }
.nav-badge.gold { background: #F5A623; color: #fff; }

/* === Topbar User Info === */
.topbar-user {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-left: 16px;
  border-left: 1px solid #E5E7EB;
  height: 32px;
}
.topbar-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: linear-gradient(135deg, #5A85F5, #2A52D4);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: #fff;
  font-weight: 600;
  flex-shrink: 0;
}
.topbar-user-info {
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.topbar-user-name {
  color: #1F2937;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
}
.topbar-user-role {
  color: #9CA3AF;
  font-size: 11px;
  line-height: 1.2;
  margin-top: 1px;
}
.topbar-logout-btn {
  color: #9CA3AF;
  font-size: 16px;
  cursor: pointer;
  margin-left: 8px;
  transition: all 0.15s ease-in-out;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
}
.topbar-logout-btn:hover {
  color: #EF4444;
  background: #FEF2F2;
}

.app-sidebar .t-menu__logo,
.app-sidebar .t-default-menu__logo {
  border-bottom: 1px solid #1E293B !important;
  height: 64px !important;
  min-height: 64px !important;
  max-height: 64px !important;
  padding: 0 !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  display: flex !important;
  align-items: center !important;
}
.app-sidebar:not(.collapsed) .t-menu__logo,
.app-sidebar:not(.collapsed) .t-default-menu__logo {
  justify-content: flex-start !important;
}
.app-sidebar .t-menu__operations {
  display: none !important;
}

/* === Topbar === */
.topbar {
  height: 64px !important;
  min-height: 64px !important;
  max-height: 64px !important;
  background: #fff !important;
  border-bottom: 1px solid #E5E7EB !important;
  display: flex !important;
  align-items: center !important;
  padding: 0 32px !important;
  position: sticky !important;
  top: 0 !important;
  z-index: 50 !important;
  line-height: normal !important;
  flex-shrink: 0 !important;
  box-sizing: border-box !important;
}
.topbar-breadcrumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #9CA3AF;
}
.topbar-breadcrumb .breadcrumb-link {
  cursor: pointer;
  transition: color 150ms;
}
.topbar-breadcrumb .breadcrumb-link:hover {
  color: #3B6BF5;
  text-decoration: underline;
}
.topbar-breadcrumb .current {
  color: #1F2937;
  font-weight: 600;
}
.topbar-breadcrumb .sep {
  color: #D1D5DB;
}
.topbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 16px;
}
.topbar-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: #F9FAFB;
  border: 1px solid #E5E7EB;
  border-radius: 9999px;
  font-size: 13px;
  color: #9CA3AF;
  width: 220px;
  cursor: pointer;
  transition: all 0.2s ease-in-out !important;
}
.topbar-search:hover {
  background: #EFF6FF !important;
  border-color: #3B6BF5 !important;
  color: #3B6BF5 !important;
}
.topbar-search .search-icon-svg {
  color: #9CA3AF;
  transition: color 0.15s ease-in-out;
}
.topbar-search:hover .search-icon-svg {
  color: #3B6BF5;
}

.topbar-icon-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #F9FAFB;
  cursor: pointer;
  position: relative;
  border: none;
  color: #64748B;
  transition: all 0.2s ease-in-out;
}
.topbar-icon-svg {
  transition: all 0.2s ease-in-out;
  color: #64748B;
}

/* 🔔 消息通知按钮 Hover 效果 */
.topbar-icon-btn.notif-btn:hover {
  background: #FFFBEB !important;
  color: #D97706 !important;
}
.topbar-icon-btn.notif-btn:hover .topbar-icon-svg {
  color: #D97706 !important;
  transform: rotate(15deg);
}

/* 💬 在线咨询按钮 Hover 效果 */
.topbar-icon-btn.chat-btn:hover {
  background: #ECFDF5 !important;
  color: #059669 !important;
}
.topbar-icon-btn.chat-btn:hover .topbar-icon-svg {
  color: #059669 !important;
  transform: scale(1.08);
}

.topbar-icon-btn .dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #EF4444;
  border: 2px solid #fff;
}

.app-content {
  background: #F9FAFB;
  padding: 24px 32px 48px;
  overflow-y: auto;
  overflow-x: auto;
  flex: 1;
}

/* Floating Sidebar Toggle Button */
.sidebar-toggle-btn {
  position: absolute;
  top: 20px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: #ffffff;
  border: 1px solid #E5E7EB;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.04);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  z-index: 1000;
  color: #4B5563;
  transition: left 0.2s ease-in-out, background-color 0.15s, color 0.15s, box-shadow 0.15s;
}
.sidebar-toggle-btn:hover {
  background: #3B6BF5;
  color: #ffffff;
  border-color: #3B6BF5;
  box-shadow: 0 4px 12px rgba(59, 107, 245, 0.25);
}

@media (max-width: 768px) {
  .app-content {
    padding: 8px 12px calc(72px + env(safe-area-inset-bottom, 0px));
    background: #F4F6FA;
  }
  .topbar {
    height: 48px !important;
    min-height: 48px !important;
    max-height: 48px !important;
    padding: 0 12px !important;
    background: rgba(255, 255, 255, 0.96) !important;
    backdrop-filter: blur(10px);
    border-bottom: 1px solid #EDF2F7 !important;
  }
  .topbar-right {
    gap: 6px;
  }
  .topbar-user {
    padding-left: 8px;
    gap: 0;
  }
  .topbar-icon-btn {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: #F1F5F9;
  }
  .topbar-search,
  .topbar-user-info {
    display: none;
  }
  .notification-dropdown {
    width: min(340px, calc(100vw - 24px));
  }
}

.mobile-topbar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.mobile-page-title {
  font-size: 15px;
  font-weight: 700;
  color: #111827;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mobile-tabbar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 900;
  display: flex;
  align-items: stretch;
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(12px);
  border-top: 1px solid #E5E7EB;
  padding: 6px 4px calc(6px + env(safe-area-inset-bottom, 0px));
  box-shadow: 0 -4px 16px rgba(15, 23, 42, 0.05);
}

.mobile-tabbar-scroll {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: stretch;
  overflow-x: auto;
  overflow-y: hidden;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.mobile-tabbar-scroll::-webkit-scrollbar {
  display: none;
}

.mobile-tabbar-item {
  position: relative;
  border: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 4px 6px;
  flex: 0 0 25%;
  min-width: 70px;
  color: #6B7280;
  font-size: 10px;
  font-weight: 500;
  cursor: pointer;
}

.mobile-tabbar-item span {
  white-space: nowrap;
}

.mobile-tabbar-all {
  flex: 0 0 68px;
  min-width: 68px;
  border-left: 1px solid #F1F5F9;
}

.mobile-tabbar-item.active {
  color: #3B6BF5;
  font-weight: 700;
}

.mobile-tabbar-dot {
  position: absolute;
  top: 3px;
  right: calc(50% - 14px);
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #EF4444;
}

.mobile-nav-drawer .t-drawer__content-wrapper {
  border-radius: 20px 20px 0 0 !important;
  overflow: hidden;
}

.mobile-nav-drawer .t-drawer__body {
  padding: 0 !important;
  background: #F8FAFC !important;
}

.mobile-launcher {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: #F8FAFC;
  padding: 8px 16px calc(18px + env(safe-area-inset-bottom, 0px));
}

.mobile-launcher-handle {
  width: 36px;
  height: 4px;
  border-radius: 99px;
  background: #CBD5E1;
  margin: 0 auto 12px;
  flex-shrink: 0;
}

.mobile-launcher-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  background: #FFFFFF;
  border-radius: 16px;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.04);
  margin-bottom: 14px;
  flex-shrink: 0;
}

.mobile-launcher-user {
  display: flex;
  align-items: center;
  gap: 10px;
}

.mobile-launcher-avatar {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: linear-gradient(135deg, #2A52D4 0%, #3B6BF5 100%);
  color: #FFFFFF;
  font-size: 15px;
  font-weight: 700;
  display: grid;
  place-items: center;
}

.mobile-launcher-name {
  font-size: 14px;
  font-weight: 700;
  color: #0F172A;
}

.mobile-launcher-role {
  font-size: 11px;
  color: #64748B;
}

.mobile-launcher-close {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 0;
  background: #F1F5F9;
  color: #475569;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.mobile-launcher-scroll {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  -webkit-overflow-scrolling: touch;
}

.mobile-launcher-group {
  background: #FFFFFF;
  border-radius: 16px;
  padding: 12px;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.03);
}

.mobile-launcher-group-title {
  font-size: 12px;
  font-weight: 700;
  color: #64748B;
  margin-bottom: 10px;
  padding-left: 2px;
}

.mobile-launcher-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.mobile-launcher-tile {
  border: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 8px 2px;
  border-radius: 12px;
  cursor: pointer;
  color: #334155;
}

.mobile-launcher-tile.active {
  background: #EEF4FF;
  color: #2A52D4;
}

.mobile-launcher-icon {
  position: relative;
  width: 42px;
  height: 42px;
  border-radius: 13px;
  background: #F1F5F9;
  color: #3B6BF5;
  display: grid;
  place-items: center;
}

.mobile-launcher-tile.active .mobile-launcher-icon {
  background: #3B6BF5;
  color: #FFFFFF;
}

.mobile-launcher-badge {
  position: absolute;
  top: -4px;
  right: -6px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 99px;
  background: #EF4444;
  color: #FFFFFF;
  font-size: 10px;
  font-weight: 700;
  display: grid;
  place-items: center;
}

.mobile-launcher-label {
  font-size: 11px;
  font-weight: 600;
  line-height: 1.25;
  text-align: center;
  word-break: keep-all;
}

/* === Global Search CSS === */
.search-result-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  background: #F8FAFC;
  border-radius: 8px;
  border: 1px solid #F1F5F9;
  cursor: pointer;
  transition: all 0.2s;
  text-align: left;
}
.search-result-item:hover {
  background: #EFF6FF;
  border-color: #BFDBFE;
}

/* === Notification Dropdown CSS === */
.notif-popup-overlay,
.notif-popup-overlay.t-popup__content,
.notif-popup-overlay .t-popup__content {
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 !important;
}

.notification-dropdown {
  width: 340px;
  background: #ffffff;
  border-radius: 12px;
  box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.08), 0 8px 10px -6px rgba(0, 0, 0, 0.08);
  border: 1px solid #E2E8F0;
  overflow: hidden;
}
.notif-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 18px;
  font-weight: 600;
  font-size: 14px;
  color: #0F172A;
  border-bottom: 1px solid #F1F5F9;
  background: #F8FAFC;
}
.notif-list {
  display: flex;
  flex-direction: column;
  max-height: 380px;
  overflow-y: auto;
}
.notif-item {
  display: flex;
  gap: 14px;
  padding: 14px 18px;
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  border-bottom: 1px solid #F1F5F9;
  text-align: left;
  position: relative;
  align-items: flex-start;
}
.notif-item:last-child {
  border-bottom: none;
}
.notif-item:hover {
  background: #F8FAFC;
}
.notif-icon-wrapper {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  flex-shrink: 0;
  transition: transform 0.2s ease;
}
.notif-item:hover .notif-icon-wrapper {
  transform: scale(1.05);
}
.notif-item.notif-withdraw .notif-icon-wrapper {
  background-color: #EFF6FF;
  color: #2563EB;
}
.notif-item.notif-withdraw:hover {
  background: #F0F7FF;
}
.notif-item.notif-appointment .notif-icon-wrapper {
  background-color: #FEF3C7;
  color: #D97706;
}
.notif-item.notif-appointment:hover {
  background: #FFFBEB;
}
.notif-item.notif-order .notif-icon-wrapper {
  background-color: #ECFDF5;
  color: #059669;
}
.notif-item.notif-order:hover {
  background: #F0FDF4;
}
.notif-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}
.notif-title {
  font-weight: 600;
  font-size: 13px;
  color: #1E293B;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.notif-desc {
  font-size: 12px;
  color: #64748B;
  line-height: 1.5;
}
.notif-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
  text-align: center;
}
.notif-empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  background-color: #F0FDF4;
  color: #10B981;
  border-radius: 50%;
  margin-bottom: 16px;
  box-shadow: 0 4px 10px rgba(16, 185, 129, 0.1);
}
.notif-empty-text {
  font-size: 13px;
  color: #64748B;
  font-weight: 500;
}

/* === IM Chat CSS === */
.chat-container {
  display: flex;
  height: 100%;
  overflow: hidden;
  background: #ffffff;
}

.chat-sidebar {
  width: 280px;
  border-right: 1px solid #E2E8F0;
  display: flex;
  flex-direction: column;
  background: #F8FAFC;
  flex-shrink: 0;
}

.chat-search-bar {
  padding: 12px 16px;
  background: #ffffff;
  border-bottom: 1px solid #E2E8F0;
}

.chat-search-input-wrapper {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: #F1F5F9;
  border-radius: 8px;
  border: 1px solid transparent;
  transition: all 0.2s ease;
}

.chat-search-input-wrapper:focus-within {
  background: #ffffff;
  border-color: #3B82F6;
  box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.1);
}

.chat-search-icon {
  color: #94A3B8;
  flex-shrink: 0;
}

.chat-search-input {
  border: none;
  background: transparent;
  outline: none;
  font-size: 13px;
  color: #1E293B;
  width: 100%;
}

.chat-search-input::placeholder {
  color: #94A3B8;
}

.chat-user-list {
  flex: 1;
  overflow-y: auto;
}

.chat-user-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid #F1F5F9;
  cursor: pointer;
  position: relative;
  transition: all 0.2s ease;
  text-align: left;
  border-left: 3px solid transparent;
}

.chat-user-item:hover {
  background: #F1F5F9;
}

.chat-user-item.active {
  background: #EFF6FF;
  border-left-color: #3B82F6;
}

.chat-avatar {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: linear-gradient(135deg, #3B82F6 0%, #1D4ED8 100%);
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: 15px;
  flex-shrink: 0;
  box-shadow: 0 2px 4px rgba(59, 130, 246, 0.15);
}

.chat-user-detail {
  flex: 1;
  overflow: hidden;
}

.chat-user-top {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 4px;
}

.chat-user-top .name {
  font-weight: 600;
  font-size: 13px;
  color: #0F172A;
}

.chat-user-top .time {
  font-size: 11px;
  color: #94A3B8;
}

.chat-last-msg {
  font-size: 12px;
  color: #64748B;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.chat-unread-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #EF4444;
  position: absolute;
  right: 16px;
  bottom: 18px;
  box-shadow: 0 0 0 2px #ffffff;
}

.chat-sidebar-empty {
  text-align: center;
  padding: 32px 16px;
  color: #94A3B8;
  font-size: 13px;
}

.chat-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  background: #F8FAFC;
}

.chat-header {
  padding: 16px 24px;
  border-bottom: 1px solid #E2E8F0;
  background: #ffffff;
  text-align: left;
  display: flex;
  align-items: center;
  justify-content: space-between;
  box-shadow: 0 1px 2px rgba(0,0,0,0.02);
  z-index: 10;
}

.chat-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.chat-online-pulse {
  width: 8px;
  height: 8px;
  background-color: #10B981;
  border-radius: 50%;
  display: inline-block;
  position: relative;
}

.chat-online-pulse::after {
  content: '';
  position: absolute;
  width: 100%;
  height: 100%;
  background-color: #10B981;
  border-radius: 50%;
  animation: pulse-ring 1.25s cubic-bezier(0.215, 0.61, 0.355, 1) infinite;
}

@keyframes pulse-ring {
  0% { transform: scale(0.33); opacity: 1; }
  80%, 100% { transform: scale(2.2); opacity: 0; }
}

.chat-header-name {
  font-size: 15px;
  font-weight: 600;
  color: #0F172A;
}

.chat-header-desc {
  font-size: 12px;
  color: #64748B;
  background: #F1F5F9;
  padding: 2px 8px;
  border-radius: 4px;
}

.chat-messages {
  flex: 1;
  padding: 24px;
  overflow-y: auto;
  background: #F1F5F9;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.chat-bubble-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  max-width: 75%;
  text-align: left;
}

.chat-bubble-row.mine {
  align-self: flex-end;
  flex-direction: row-reverse;
}

.chat-avatar-sm {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
  box-shadow: 0 2px 4px rgba(0,0,0,0.08);
}

.chat-avatar-sm.patient-avatar {
  background: linear-gradient(135deg, #3B82F6 0%, #1D4ED8 100%);
}

.chat-avatar-sm.doctor-avatar {
  background: linear-gradient(135deg, #10B981 0%, #047857 100%);
}

.chat-bubble {
  background: #ffffff;
  padding: 12px 16px;
  border-radius: 0px 12px 12px 12px;
  font-size: 13.5px;
  color: #1E293B;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.04);
  line-height: 1.5;
  word-break: break-all;
}

.chat-bubble-row.mine .chat-bubble {
  background: linear-gradient(135deg, #3B82F6 0%, #2563EB 100%);
  color: #ffffff;
  border-radius: 12px 0px 12px 12px;
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.15);
}

.chat-input-area {
  padding: 16px;
  border-top: 1px solid #E2E8F0;
  background: #ffffff;
}

.chat-quick-replies {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.quick-reply-label {
  font-size: 11px;
  font-weight: 600;
  color: #64748B;
  margin-right: 4px;
}

.quick-reply-tag {
  font-size: 11.5px;
  color: #475569;
  background: #F1F5F9;
  padding: 4px 10px;
  border-radius: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
  border: 1px solid #E2E8F0;
}

.quick-reply-tag:hover {
  background: #EFF6FF;
  color: #2563EB;
  border-color: #BFDBFE;
}

.chat-send-btn-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 12px;
}

.chat-input-hint {
  font-size: 12px;
  color: #94A3B8;
  display: flex;
  align-items: center;
}

.chat-send-btn {
  padding: 0 16px !important;
  font-weight: 500;
  border-radius: 6px !important;
  height: 36px !important;
}

.chat-empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: #F8FAFC;
  padding: 48px;
}

.chat-empty-icon-wrapper {
  width: 80px;
  height: 80px;
  border-radius: 50%;
  background: #EFF6FF;
  color: #2563EB;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 20px;
  box-shadow: 0 8px 16px rgba(37, 99, 235, 0.08);
}

.chat-empty-title {
  font-size: 16px;
  font-weight: 600;
  color: #0F172A;
  margin-bottom: 8px;
}

.chat-empty-desc {
  font-size: 13px;
  color: #64748B;
  max-width: 280px;
  line-height: 1.5;
  text-align: center;
}

.chat-badge {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #EF4444;
  position: absolute;
  top: 10px;
  right: 10px;
}

.user-popup-overlay,
.user-popup-overlay.t-popup__content,
.user-popup-overlay .t-popup__content {
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 !important;
}

.user-dropdown-menu {
  width: 200px;
  background: #ffffff;
  border-radius: 16px;
  box-shadow: 0 10px 30px -5px rgba(59, 107, 245, 0.12), 0 8px 16px -6px rgba(0, 0, 0, 0.05);
  border: 1px solid #E2E8F0;
  overflow: hidden;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.user-dropdown-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  background: linear-gradient(135deg, #f8fafc, #f1f5f9);
  border-radius: 12px;
  margin-bottom: 4px;
}

.header-avatar {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: linear-gradient(135deg, #3B6BF5, #5A85F5);
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  font-weight: 600;
  flex-shrink: 0;
  box-shadow: 0 4px 10px rgba(59, 107, 245, 0.2);
}

.header-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.header-name {
  font-size: 13.5px;
  font-weight: 700;
  color: #1e293b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.header-role-badge {
  font-size: 10px;
  font-weight: 700;
  color: #3B6BF5;
  background: #eff6ff;
  padding: 1px 6px;
  border-radius: 9999px;
  width: fit-content;
  margin-top: 3px;
  border: 1px solid #dbeafe;
}

.user-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  cursor: pointer;
  border-radius: 10px;
  font-size: 13.5px;
  font-weight: 500;
  color: #475569;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  text-align: left;
}

.user-menu-item .menu-icon {
  color: #64748b;
  transition: color 0.2s ease;
}

.user-menu-item:hover {
  background: rgba(59, 107, 245, 0.06);
  color: #3B6BF5;
}

.user-menu-item:hover .menu-icon {
  color: #3B6BF5;
}

.user-menu-item.logout {
  color: #EF4444;
}

.user-menu-item.logout .menu-icon {
  color: #EF4444;
}

.user-menu-item.logout:hover {
  background: #FEF2F2;
  color: #EF4444;
}

.user-menu-item.logout:hover .menu-icon {
  color: #EF4444;
}

.user-menu-divider {
  height: 1px;
  background: #E2E8F0;
  margin: 6px 4px;
}

@media (max-width: 768px) {
  .chat-drawer-header {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-width: 0;
  }

  .chat-mobile-back-btn {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 30px;
    padding: 0 10px 0 6px;
    border: 1px solid #E2E8F0;
    border-radius: 999px;
    background: #F8FAFC;
    color: #334155;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    flex-shrink: 0;
  }

  .chat-drawer-title {
    font-size: 15px;
    font-weight: 600;
    color: #0F172A;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chat-container {
    flex-direction: column;
    height: 100%;
  }

  .chat-sidebar {
    width: 100%;
    height: 100%;
    max-height: none;
    flex: 1;
    border-right: none;
    border-bottom: none;
  }

  .chat-search-input-wrapper {
    height: 36px;
    border-radius: 999px;
  }

  .chat-main {
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    flex: 1;
  }

  .chat-header {
    padding: 10px 14px;
  }

  .chat-messages {
    padding: 12px;
  }

  .chat-input-area {
    padding: 10px 12px calc(10px + env(safe-area-inset-bottom));
  }

  .chat-quick-replies {
    flex-wrap: nowrap;
    overflow-x: auto;
    padding-bottom: 4px;
    scrollbar-width: none;
  }

  .chat-quick-replies::-webkit-scrollbar {
    display: none;
  }

  .quick-reply-label,
  .quick-reply-tag {
    flex-shrink: 0;
  }

  .global-search-results {
    max-height: none !important;
    overflow: visible !important;
    padding-right: 0 !important;
  }
}
</style>
