<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'
import ImageUploadField from '@/components/ImageUploadField.vue'
import { useIsMobile } from '@/composables/useIsMobile'
import { useMobileClientList } from '@/composables/useMobileClientList'
import MobilePullList from '@/components/MobilePullList.vue'
import { hasPermission } from '@/utils/permission'

const { isMobile } = useIsMobile()

const router = useRouter()
const currentPage = ref(1)
const pageSize = ref(30)

const editVisible = ref(false)
const editStore = ref<any>(null)

interface Store {
  id: string; name: string; code: string; address: string; city?: string; district?: string; phone: string
  latitude?: string; longitude?: string
  coverUrl?: string; imageUrls?: string[]
  openTime: string; closeTime: string; doctors: number; devices: number
  monthBookings: number; monthRevenue: string; status: string; manager: string; features: string[]
  hours?: Array<{ openTime: string; closeTime: string }>; icon: string; iconBg: string
}

const stores = ref<Store[]>([])
const isEdit = ref(false)
const mapVisible = ref(false)
const mapSearchQuery = ref('')
const mapSearching = ref(false)
const mapResults = ref<Array<{ title: string; address: string; city: string; district: string; latitude: string; longitude: string }>>([])
const mapSearchedOnce = ref(false)

async function searchMapLocations() {
  const kw = mapSearchQuery.value.trim()
  if (!kw) {
    MessagePlugin.warning('请输入要搜索的地址或地标')
    return
  }
  mapSearching.value = true
  mapSearchedOnce.value = true
  try {
    const res: any = await request.get('/api/admin/stores/geocode', {
      params: { keyword: kw, city: editStore.value?.city || '' }
    })
    mapResults.value = res.data || []
  } catch (error: any) {
    mapResults.value = []
    MessagePlugin.error(error?.response?.data?.message || '地址搜索失败')
  } finally {
    mapSearching.value = false
  }
}

function selectMapLocation(loc: { title: string; address: string; city: string; district: string; latitude: string; longitude: string }) {
  if (editStore.value) {
    editStore.value.latitude = String(loc.latitude)
    editStore.value.longitude = String(loc.longitude)
    if (!editStore.value.address && loc.address) {
      editStore.value.address = loc.address
    }
    if (!editStore.value.city && loc.city) {
      editStore.value.city = loc.city
    }
    if (!editStore.value.district && loc.district) {
      editStore.value.district = loc.district
    }
  }
  mapVisible.value = false
  MessagePlugin.success(`已选取坐标：${loc.latitude}, ${loc.longitude}`)
}

function openMapPicker() {
  mapResults.value = []
  mapSearchedOnce.value = false
  const rawAddr = String(editStore.value?.address || '').trim()
  const cityStr = String(editStore.value?.city || '').trim()
  const distStr = String(editStore.value?.district || '').trim()
  const parts: string[] = []
  if (cityStr && !rawAddr.includes(cityStr.replace(/市$/, ''))) parts.push(cityStr)
  if (distStr && !rawAddr.includes(distStr.replace(/[区县市]$/, ''))) parts.push(distStr)
  if (rawAddr) parts.push(rawAddr)
  mapSearchQuery.value = parts.join('') || editStore.value?.name || ''
  mapVisible.value = true
  if (mapSearchQuery.value.trim()) {
    searchMapLocations()
  }
}

function safeJsonArray(value: any) {
  if (!value) return []
  if (Array.isArray(value)) return value
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function normalizeUploadUrl(value: any) {
  const url = String(value || '').trim()
  if (!url) return ''
  if (url.startsWith('/uploads/') || url.startsWith('/static/')) return url
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(url)) {
    return url.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, '')
  }
  return url
}

const fetchStores = async () => {
  try {
    const res: any = await request.get('/api/admin/stores')
    const icons = ['store', 'store', 'store']
    const iconBgs = [
      'linear-gradient(135deg, #EEF4FF, #D9E6FF)',
      'linear-gradient(135deg, #EDFBF5, #D3F5E3)',
      'linear-gradient(135deg, #FFF7ED, #FFEDD5)'
    ]
    stores.value = res.data.map((s: any, index: number) => ({
	      id: s.id.toString(),
	      name: s.name,
	      code: s.code,
	      address: s.address,
        city: s.city || '',
        district: s.district || '',
	      phone: s.phone,
        latitude: s.latitude || '',
        longitude: s.longitude || '',
        coverUrl: normalizeUploadUrl(s.cover_url),
        imageUrls: safeJsonArray(s.image_urls).map(normalizeUploadUrl),
      openTime: s.open_time ? s.open_time.substring(0, 5) : '09:00',
      closeTime: s.close_time ? s.close_time.substring(0, 5) : '18:00',
      hours: s.hours || [{ openTime: s.open_time ? s.open_time.substring(0, 5) : '09:00', closeTime: s.close_time ? s.close_time.substring(0, 5) : '18:00' }],
      doctors: s.doctors,
      devices: s.devices,
      monthBookings: s.monthBookings,
      monthRevenue: s.monthRevenue,
      status: s.status,
	      manager: s.manager,
      features: s.features || [],
      icon: icons[index % icons.length],
      iconBg: iconBgs[index % iconBgs.length]
    }))
  } catch (error) {
    console.error('Failed to load stores:', error)
  }
}

onMounted(() => {
  fetchStores()
})

const paginatedStores = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  const end = start + pageSize.value
  return stores.value.slice(start, end)
})

const {
  displayItems: mobileStores,
  mobileHasMore,
  handleMobileRefresh,
  handleMobileLoadMore
} = useMobileClientList(
  isMobile,
  computed(() => stores.value),
  paginatedStores,
  () => 0,
  fetchStores
)

function openEdit(store: any) {
  isEdit.value = true
  editStore.value = { 
    ...store,
    featuresStr: store.features ? store.features.join(',') : '',
    hours: store.hours ? JSON.parse(JSON.stringify(store.hours)) : [{ openTime: '09:00', closeTime: '18:00' }]
  }
  editVisible.value = true
}

function openCreate() {
  isEdit.value = false
  editStore.value = {
    id: '',
    name: '',
    code: '',
    address: '',
    city: '',
    district: '',
    phone: '',
    latitude: '',
    longitude: '',
    status: 'open',
    manager: '',
    coverUrl: '',
    imageUrls: [],
    featuresStr: '',
    hours: [{ openTime: '09:00', closeTime: '18:00' }]
  }
  editVisible.value = true
}

async function saveEdit() {
  try {
    const tags = editStore.value.featuresStr
      ? editStore.value.featuresStr.split(/[,，]/).map((s: string) => s.trim()).filter(Boolean)
      : []
    const payload = {
      name: editStore.value.name,
      code: editStore.value.code,
      address: editStore.value.address,
      city: editStore.value.city,
      district: editStore.value.district,
      latitude: editStore.value.latitude || null,
      longitude: editStore.value.longitude || null,
      cover_url: editStore.value.coverUrl || null,
      image_urls: (editStore.value.imageUrls || []).filter((url: string) => String(url || '').trim()),
      phone: editStore.value.phone,
      status: editStore.value.status,
      features: tags,
      hours: editStore.value.hours
    }
    if (isEdit.value) {
      await request.put(`/api/admin/stores/${editStore.value.id}`, payload)
      MessagePlugin.success('修改门店信息成功')
    } else {
      await request.post('/api/admin/stores', payload)
      MessagePlugin.success('新增门店成功')
    }
    fetchStores()
    editVisible.value = false
  } catch (error) {
    console.error(error)
  }
}

async function handleDisable(store: Store) {
  try {
    await request.delete(`/api/admin/stores/${store.id}`)
    MessagePlugin.success('门店已停用')
    fetchStores()
  } catch (error) {
    console.error(error)
  }
}

function openStoreSchedule(store: Store) {
  router.push({ name: 'store-schedule', params: { storeId: store.id } })
}

function openStoreAccounts(store: Store) {
  router.push({ path: '/admin', query: { store_id: store.id } })
}
</script>

<template>
  <div class="page-container">
    <button
      v-if="isMobile"
      v-permission="'store:add'"
      type="button"
      class="mobile-fab"
      aria-label="新增门店"
      @click="openCreate"
    >
      <AppIcon name="plus" />
    </button>
    <!-- Header -->
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">门店管理</div>
        <div class="page-title-sub">管理所有门店/诊所信息</div>
      </div>
      <button v-permission="'store:add'" class="btn btn-primary" @click="openCreate"><AppIcon name="plus" />  新增门店</button>
    </div>

    <!-- 门店卡片 -->
    <div v-if="!isMobile" class="store-card-grid">
      <div v-for="store in paginatedStores" :key="store.id" class="panel" style="margin-bottom:0;">
        <div class="panel-body" style="padding: 20px;">
          <!-- 上半部分：图标 + 基本信息 -->
          <div style="display:flex;gap:16px;">
            <div class="store-thumb" :style="{ background: store.coverUrl ? '#F8FAFC' : store.iconBg }">
              <img v-if="store.coverUrl" class="store-thumb-img" :src="store.coverUrl" :alt="store.name" @error="store.coverUrl = ''">
              <AppIcon v-else :name="store.icon" size="36" />
            </div>
            <div style="flex:1; min-width: 0;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                <span style="font-size:16px;font-weight:700;color:#111827;">{{ store.name }}</span>
                <span :class="['status-tag', store.status === 'open' ? 'green' : (store.status === 'closed' ? 'gray' : 'gold')]">
                  {{ store.status === 'open' ? '营业中' : (store.status === 'closed' ? '已停用' : '筹备中') }}
                </span>
              </div>
              <div style="font-size:12px;color:#6B7280;line-height:1.6;" :title="store.address">{{ store.address }}</div>
              <div style="font-size:12px;color:#9CA3AF;margin-top:4px;">
                <AppIcon name="phone" /> {{ store.phone || '未填写电话' }} · <AppIcon name="clock" /> {{ store.status === 'prepare' ? '待定' : (store.hours || []).map(h => `${h.openTime}-${h.closeTime}`).join(' ') }}
              </div>
              <!-- Tags / Features -->
              <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px;">
                <span v-for="tag in store.features" :key="tag" style="font-size: 11px; background: #ECFDF5; color: #16A34A; padding: 2.5px 6px; border-radius: 4px; font-weight: 500;">
                  {{ tag }}
                </span>
                <span v-if="!store.features || store.features.length === 0" style="font-size: 11px; background: #F3F4F6; color: #9CA3AF; padding: 2.5px 6px; border-radius: 4px;">
                  暂无特色标签
                </span>
              </div>
            </div>
          </div>

          <!-- 中间：4列统计指标 -->
          <div style="display:flex;gap:0;margin-top:16px;padding-top:16px;border-top:1px solid #F3F4F6;">
            <div style="flex:1;text-align:center;border-right:1px solid #F3F4F6;">
              <div style="font-size:20px;font-weight:800;color:#3B6BF5;">{{ store.doctors }}</div>
              <div style="font-size:11px;color:#9CA3AF;">坐诊医生</div>
            </div>
            <div style="flex:1;text-align:center;border-right:1px solid #F3F4F6;">
              <div style="font-size:20px;font-weight:800;color:#22C55E;">{{ store.devices }}</div>
              <div style="font-size:11px;color:#9CA3AF;">监测设备</div>
            </div>
            <div style="flex:1;text-align:center;border-right:1px solid #F3F4F6;">
              <div style="font-size:20px;font-weight:800;color:#F59E0B;">{{ store.monthBookings }}</div>
              <div style="font-size:11px;color:#9CA3AF;">本月预约</div>
            </div>
            <div style="flex:1;text-align:center;">
              <div style="font-size:20px;font-weight:800;color:#374151;">{{ store.monthRevenue }}</div>
              <div style="font-size:11px;color:#9CA3AF;">本月营收</div>
            </div>
          </div>

          <!-- 底部操作按钮 -->
          <div style="display:flex;gap:8px;margin-top:16px;">
            <button v-permission="'store:edit'" class="btn btn-sm btn-outline" style="flex:1;" @click="openEdit(store)">编辑信息</button>
            <button v-permission="'schedule:view'" class="btn btn-sm btn-outline" style="flex:1;" @click="openStoreSchedule(store)">排班管理</button>
            <button v-permission="'member:view'" class="btn btn-sm btn-outline" style="flex:1;" @click="openStoreAccounts(store)">人员配置</button>
            <button v-permission="'store:report'" class="btn btn-sm btn-outline" style="flex:1;" @click="router.push('/store/report/' + store.id)">数据报表</button>
            <button v-permission="'store:delete'" v-if="store.status !== 'closed'" class="btn btn-sm btn-outline" style="flex:1;" @click="handleDisable(store)">停用</button>
          </div>
        </div>
      </div>
    </div>

    <MobilePullList
      v-else
      :has-more="mobileHasMore"
      :item-count="mobileStores.length"
      :on-refresh="handleMobileRefresh"
      :on-load-more="handleMobileLoadMore"
    >
      <div class="store-card-grid">
        <div
          v-for="store in mobileStores"
          :key="store.id"
          class="panel"
          :class="{ 'is-clickable': hasPermission('store:edit') }"
          style="margin-bottom:0;"
          @click="hasPermission('store:edit') && openEdit(store)"
        >
          <div class="panel-body" style="padding: 20px;">
            <div style="display:flex;gap:12px;">
              <div class="store-thumb" :style="{ background: store.coverUrl ? '#F8FAFC' : store.iconBg }">
                <img v-if="store.coverUrl" class="store-thumb-img" :src="store.coverUrl" :alt="store.name" @error="store.coverUrl = ''">
                <AppIcon v-else :name="store.icon" size="28" />
              </div>
              <div style="flex:1; min-width: 0;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
                  <span style="font-size:15px;font-weight:700;color:#111827;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">{{ store.name }}</span>
                  <span :class="['status-tag', store.status === 'open' ? 'green' : (store.status === 'closed' ? 'gray' : 'gold')]" style="flex-shrink:0;">
                    {{ store.status === 'open' ? '营业中' : (store.status === 'closed' ? '已停用' : '筹备中') }}
                  </span>
                </div>
                <div style="font-size:12px;color:#6B7280;line-height:1.5;word-break:break-word;">{{ store.address }}</div>
                <div style="font-size:12px;color:#9CA3AF;margin-top:4px;word-break:break-word;">
                  <AppIcon name="phone" /> {{ store.phone || '未填写电话' }} · <AppIcon name="clock" /> {{ store.status === 'prepare' ? '待定' : (store.hours || []).map(h => `${h.openTime}-${h.closeTime}`).join(' ') }}
                </div>
                <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px;">
                  <span v-for="tag in store.features" :key="tag" style="font-size: 11px; background: #ECFDF5; color: #16A34A; padding: 2.5px 6px; border-radius: 4px; font-weight: 500;">
                    {{ tag }}
                  </span>
                  <span v-if="!store.features || store.features.length === 0" style="font-size: 11px; background: #F3F4F6; color: #9CA3AF; padding: 2.5px 6px; border-radius: 4px;">
                    暂无特色标签
                  </span>
                </div>
              </div>
            </div>

            <div style="display:flex;gap:0;margin-top:12px;padding-top:12px;border-top:1px solid #F3F4F6;">
              <div style="flex:1;min-width:0;text-align:center;border-right:1px solid #F3F4F6;">
                <div style="font-size:18px;font-weight:800;color:#3B6BF5;">{{ store.doctors }}</div>
                <div style="font-size:11px;color:#9CA3AF;">坐诊医生</div>
              </div>
              <div style="flex:1;min-width:0;text-align:center;border-right:1px solid #F3F4F6;">
                <div style="font-size:18px;font-weight:800;color:#22C55E;">{{ store.devices }}</div>
                <div style="font-size:11px;color:#9CA3AF;">监测设备</div>
              </div>
              <div style="flex:1;min-width:0;text-align:center;border-right:1px solid #F3F4F6;">
                <div style="font-size:18px;font-weight:800;color:#F59E0B;">{{ store.monthBookings }}</div>
                <div style="font-size:11px;color:#9CA3AF;">本月预约</div>
              </div>
              <div style="flex:1;min-width:0;text-align:center;">
                <div style="font-size:18px;font-weight:800;color:#374151;">{{ store.monthRevenue }}</div>
                <div style="font-size:11px;color:#9CA3AF;">本月营收</div>
              </div>
            </div>

            <div class="store-card-actions" @click.stop>
              <button v-permission="'store:edit'" class="btn btn-sm btn-outline" @click="openEdit(store)">编辑信息</button>
              <button v-permission="'schedule:view'" class="btn btn-sm btn-outline" @click="openStoreSchedule(store)">排班管理</button>
              <button v-permission="'member:view'" class="btn btn-sm btn-outline" @click="openStoreAccounts(store)">人员配置</button>
              <button v-permission="'store:report'" class="btn btn-sm btn-outline" @click="router.push('/store/report/' + store.id)">数据报表</button>
              <button v-permission="'store:delete'" v-if="store.status !== 'closed'" class="btn btn-sm btn-outline" @click="handleDisable(store)">停用</button>
            </div>
          </div>
        </div>
        <div v-if="mobileStores.length === 0" class="mobile-card-empty">暂无门店数据</div>
      </div>
    </MobilePullList>

    <!-- 分页 -->
    <t-pagination
      v-if="!isMobile"
      v-model:current="currentPage"
      v-model:pageSize="pageSize"
      :total="stores.length"
      :pageSizeOptions="[30, 60, 100]"
      style="margin-top: 16px; justify-content: flex-end;"
    />

    <!-- 编辑弹窗 -->
    <t-dialog
      v-model:visible="editVisible"
      :header="isEdit ? '编辑门店信息' : '新增门店'"
      width="520px"
      @confirm="saveEdit"
    >
      <t-form v-if="editStore" label-width="80px" class="store-edit-form">
        <t-form-item label="门店名称">
          <t-input v-model="editStore.name" />
        </t-form-item>
        <t-form-item label="门店编号">
          <t-input v-model="editStore.code" :disabled="isEdit" placeholder="例如：SZ-LG" />
        </t-form-item>
        <t-form-item label="城市">
          <t-input v-model="editStore.city" placeholder="请输入城市" />
        </t-form-item>
        <t-form-item label="区域">
          <t-input v-model="editStore.district" placeholder="请输入区域" />
        </t-form-item>
        <t-form-item label="详细地址" class="store-form-full">
          <t-textarea v-model="editStore.address" :autosize="{ minRows: 2 }" />
        </t-form-item>
        <t-form-item label="经纬度" class="store-form-full">
          <div style="display:flex; align-items:center; gap:8px; width:100%;">
            <t-input v-model="editStore.latitude" placeholder="纬度" style="flex:1; min-width:0;" />
            <t-input v-model="editStore.longitude" placeholder="经度" style="flex:1; min-width:0;" />
            <t-button variant="outline" class="store-map-btn" style="flex-shrink:0;" @click="openMapPicker">地图选址</t-button>
          </div>
        </t-form-item>
        <t-form-item label="联系电话">
          <t-input v-model="editStore.phone" />
        </t-form-item>
        <t-form-item label="负责人">
          <t-input v-model="editStore.manager" disabled placeholder="请在账号管理中设置" />
        </t-form-item>
        <t-form-item label="门店封面" class="store-form-full">
          <ImageUploadField
            v-model="editStore.coverUrl"
            label="门店封面"
            context="store-cover"
            :max-size-mb="2"
            ratio-label="16:9"
            :ratio="16 / 9"
            :min-width="960"
            :min-height="540"
            preview-ratio="16 / 9"
            :validate-specs="false"
          />
        </t-form-item>
        <t-form-item label="环境图片" class="store-form-full">
          <div style="display:flex; flex-direction:column; gap:12px; width:100%;">
            <ImageUploadField
              v-for="(_, idx) in editStore.imageUrls"
              :key="idx"
              v-model="editStore.imageUrls[idx]"
              :label="`环境图${idx + 1}`"
              context="store-gallery"
              :max-size-mb="2"
              ratio-label="4:3"
              :ratio="4 / 3"
              :min-width="800"
              :min-height="600"
              preview-ratio="4 / 3"
            />
            <t-button variant="dashed" style="width:100%;" @click="editStore.imageUrls.push('')">
              + 添加环境图
            </t-button>
          </div>
        </t-form-item>
        <t-form-item label="营业时间" class="store-form-full">
          <div style="width: 100%;">
            <div v-for="(h, idx) in editStore.hours" :key="idx" style="display:flex; align-items:center; gap:8px; margin-bottom:8px; width: 100%;">
              <t-time-picker v-model="h.openTime" format="HH:mm" style="flex: 1; min-width: 0; width: 0;" />
              <span style="color: #9CA3AF; flex-shrink: 0;">至</span>
              <t-time-picker v-model="h.closeTime" format="HH:mm" style="flex: 1; min-width: 0; width: 0;" />
              <t-button v-if="editStore.hours.length > 1" theme="danger" variant="text" style="padding: 0 4px; flex-shrink: 0;" @click="editStore.hours.splice(idx, 1)">
                删除
              </t-button>
            </div>
            <t-button variant="dashed" style="width:100%;" @click="editStore.hours.push({ openTime: '09:00', closeTime: '18:00' })">
              + 添加时间段
            </t-button>
          </div>
        </t-form-item>
        <t-form-item label="特色标签" class="store-form-full">
          <t-input v-model="editStore.featuresStr" placeholder="请输入特色标签，用中/英文逗号隔开" />
        </t-form-item>
        <t-form-item label="状态" class="store-form-full">
	          <t-radio-group v-model="editStore.status">
	            <t-radio value="open">运营中</t-radio>
	            <t-radio value="prepare">筹备中</t-radio>
              <t-radio value="closed">已停用</t-radio>
	          </t-radio-group>
        </t-form-item>
      </t-form>
    </t-dialog>

    <!-- 地图选址弹窗 -->
    <t-dialog
      v-model:visible="mapVisible"
      header="地址搜索选点"
      width="min(640px, 94vw)"
      :footer="false"
      destroy-on-close
    >
      <div class="map-picker-box">
        <div class="map-picker-search">
          <t-input
            v-model="mapSearchQuery"
            placeholder="输入省市区、街道或地标（如：深圳市龙岗区）"
            clearable
            @enter="searchMapLocations"
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
          <t-button theme="primary" :loading="mapSearching" @click="searchMapLocations">搜索</t-button>
        </div>
        <div class="map-picker-results">
          <div v-if="mapSearching" class="map-picker-empty">
            <t-loading size="small" text="搜索地址中..." />
          </div>
          <div v-else-if="mapResults.length === 0" class="map-picker-empty">
            {{ mapSearchedOnce ? '未找到匹配地址，可尝试缩短关键词（如仅输入区县或街道名）' : '请输入地址关键词并点击搜索，选择结果即可自动回填经纬度' }}
          </div>
          <div
            v-for="(item, idx) in mapResults"
            :key="idx"
            class="map-picker-item"
            @click="selectMapLocation(item)"
          >
            <div class="map-picker-item-main">
              <div class="map-picker-item-title">{{ item.title }}</div>
              <div class="map-picker-item-addr">{{ item.address }}</div>
              <div class="map-picker-item-coords">纬度 {{ item.latitude }} · 经度 {{ item.longitude }}</div>
            </div>
            <t-button size="small" theme="primary" variant="outline">选用</t-button>
          </div>
        </div>
        <div class="map-picker-footer">
          <span class="map-picker-tip">未配置地图 Key 时仅支持道路级搜索；如需精确到楼栋，可前往腾讯地图点选坐标后手动填入。</span>
          <a
            class="map-picker-ext-link"
            href="https://lbs.qq.com/getPoint/"
            target="_blank"
            rel="noopener noreferrer"
          >打开腾讯坐标拾取器 ↗</a>
        </div>
      </div>
    </t-dialog>
  </div>
</template>

<style scoped>
/* Panels */
.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
}
.panel-body {
  padding: 20px;
}
.map-picker-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.map-picker-search {
  display: flex;
  gap: 8px;
  align-items: center;
}
.map-picker-results {
  max-height: 360px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.map-picker-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px;
  border: 1px solid #E5E7EB;
  border-radius: 10px;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}
.map-picker-item:hover {
  border-color: #3B6BF5;
  background: #F8FAFF;
}
.map-picker-item-main {
  min-width: 0;
  flex: 1;
}
.map-picker-item-title {
  font-size: 14px;
  font-weight: 600;
  color: #1F2937;
}
.map-picker-item-addr {
  font-size: 12px;
  color: #6B7280;
  margin-top: 2px;
  overflow-wrap: anywhere;
}
.map-picker-item-coords {
  font-size: 12px;
  color: #2563EB;
  margin-top: 4px;
  font-family: monospace;
}
.map-picker-empty {
  text-align: center;
  color: #94A3B8;
  font-size: 13px;
  padding: 36px 12px;
}
.map-picker-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid #F1F5F9;
  flex-wrap: wrap;
}
.map-picker-tip {
  font-size: 12px;
  color: #64748B;
  line-height: 1.4;
  flex: 1;
  min-width: 200px;
}
.map-picker-ext-link {
  font-size: 12px;
  font-weight: 500;
  color: #2563EB;
  text-decoration: none;
  white-space: nowrap;
  flex-shrink: 0;
}
.map-picker-ext-link:hover {
  text-decoration: underline;
}

.store-thumb {
  width: 120px;
  height: 68px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 36px;
  flex-shrink: 0;
  overflow: hidden;
}

.store-thumb-img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}

/* Button styles matching mockup global CSS rules */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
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
.btn-sm {
  padding: 5px 12px;
  font-size: 12px;
  border-radius: 6px;
}

/* Rounded Status tags with indicator dots */
.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}
.status-tag::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  display: inline-block;
}
.status-tag.green {
  background: #ecfdf5;
  color: #16a34a;
}
.status-tag.green::before {
  background: #10b981;
}
.status-tag.gold {
  background: #fff9e6;
  color: #d4930a;
}
.status-tag.gold::before {
  background: #f59e0b;
}
.status-tag.gray {
  background: #f3f4f6;
  color: #6b7280;
}
.status-tag.gray::before {
  background: #9ca3af;
}
.store-card-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 20px;
}

.store-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.store-card-actions > .btn {
  flex: 1 1 calc(50% - 4px);
  min-width: 0;
}

@media (max-width: 768px) {
  .store-edit-form {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px 12px;
  }
  .store-edit-form :deep(.t-form__item) {
    margin-bottom: 0;
    min-width: 0;
  }
  .store-edit-form :deep(.store-form-full) {
    grid-column: 1 / -1;
  }
  .store-map-btn {
    height: 40px !important;
    border-radius: 10px !important;
    padding: 0 12px !important;
  }
  .map-picker-search .t-button {
    height: 40px !important;
    border-radius: 10px !important;
  }
  .map-picker-results {
    max-height: none;
    overflow: visible;
  }
  .store-card-grid .panel-body {
    padding: 14px !important;
  }
  .store-card-grid .panel.is-clickable {
    cursor: pointer;
  }
}
</style>
