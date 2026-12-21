<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { useRouter } from 'vue-router'
import request from '@/utils/request'
import { hasPermission } from '@/utils/permission'
import { useIsMobile } from '@/composables/useIsMobile'
import { useMobileClientList } from '@/composables/useMobileClientList'
import MobilePullList from '@/components/MobilePullList.vue'

const { isMobile } = useIsMobile()

interface Product {
  id: string
  name: string
  desc: string
  category: string
  categoryName: string
  icon: string
  imageUrl: string
  price: number
  originalPrice: number
  galleryUrls: string[]
  stock: number
  sales: number
  isDistribution: boolean
  commission1: number
  status: string
}

const router = useRouter()

const currentPage = ref(1)
const pageSize = ref(30)
const products = ref<Product[]>([])
const searchKeyword = ref('')
const activeStatusTab = ref('all')
const selectedIds = ref<string[]>([])
const batchDialogVisible = ref(false)
const batchStatus = ref<'on' | 'admin_only' | 'off'>('on')
const batchUpdating = ref(false)

const filteredProducts = computed(() => {
  let list = products.value

  if (activeStatusTab.value === 'on') {
    list = list.filter(product => product.status === 'on')
  } else if (activeStatusTab.value === 'admin_only') {
    list = list.filter(product => product.status === 'admin_only')
  } else if (activeStatusTab.value === 'off') {
    list = list.filter(product => product.status === 'off')
  } else if (activeStatusTab.value === 'distribution') {
    list = list.filter(product => product.isDistribution)
  }

  if (searchKeyword.value) {
    const keyword = searchKeyword.value.toLowerCase()
    list = list.filter(product => product.name.toLowerCase().includes(keyword))
  }

  return list
})

watch([searchKeyword, activeStatusTab], () => {
  currentPage.value = 1
  selectedIds.value = []
})

const paginatedProducts = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  const end = start + pageSize.value
  return filteredProducts.value.slice(start, end)
})

const {
  displayItems: mobileProducts,
  mobileHasMore,
  handleMobileRefresh,
  handleMobileLoadMore
} = useMobileClientList(
  isMobile,
  filteredProducts,
  paginatedProducts,
  () => [activeStatusTab.value, searchKeyword.value],
  fetchProducts
)

const operationColumnWidth = computed(() => {
  if (paginatedProducts.value.length === 0) {
    return '80px'
  }

  let maxButtons = 1
  for (const row of paginatedProducts.value) {
    if (row.status === 'on' || row.status === 'admin_only' || row.status === 'off' || row.isDistribution) {
      maxButtons = Math.max(maxButtons, 4)
    }
  }

  if (maxButtons === 4) return '252px'
  if (maxButtons === 3) return '192px'
  if (maxButtons === 2) return '132px'
  return '76px'
})

watch(operationColumnWidth, () => {
  setTimeout(() => {
    window.dispatchEvent(new Event('resize'))
  }, 100)
})

function handleAdd() {
  router.push('/products/edit')
}

function handleEdit(productId: string) {
  router.push(`/products/edit/${productId}`)
}

function mapProduct(row: any): Product {
  let galleryUrls: string[] = []
  if (row.gallery_urls) {
    try {
      galleryUrls = Array.isArray(row.gallery_urls) ? row.gallery_urls : JSON.parse(row.gallery_urls)
    } catch (error) {
      galleryUrls = []
    }
  }

  return {
    id: String(row.id),
    name: row.name,
    desc: row.description || '',
    category: row.category || 'service',
    categoryName: row.category_name || row.category || '服务套餐',
    icon: row.category === 'device' ? 'mask' : row.category === 'accessory' ? 'wind' : 'bed',
    imageUrl: row.image_url || '',
    price: Number(row.price || 0) / 100,
    originalPrice: row.original_price ? Number(row.original_price) / 100 : 0,
    galleryUrls,
    stock: Number(row.stock || 0),
    sales: Number(row.sales_count || 0),
    isDistribution: Number(row.is_distribution || 0) === 1,
    commission1: Number(row.commission_rate_level1 || row.commission_rate || 0),
    status: row.status || 'off'
  }
}

async function fetchProducts() {
  try {
    const res: any = await request.get('/api/admin/products')
    products.value = (res.data || []).map(mapProduct)
    selectedIds.value = []
  } catch (error) {
    MessagePlugin.error('加载商品列表失败')
  }
}

const currentVisibleProducts = computed(() => (isMobile.value ? mobileProducts.value : paginatedProducts.value))
const allCurrentSelected = computed(() => (
  currentVisibleProducts.value.length > 0 &&
  currentVisibleProducts.value.every(item => selectedIds.value.includes(item.id))
))

function toggleSelectAll(event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  selectedIds.value = checked ? currentVisibleProducts.value.map(item => item.id) : []
}

function toggleSelectItem(id: string, event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  if (checked) {
    if (!selectedIds.value.includes(id)) selectedIds.value = [...selectedIds.value, id]
  } else {
    selectedIds.value = selectedIds.value.filter(item => item !== id)
  }
}

function openBatchStatusDialog() {
  if (!selectedIds.value.length) return
  batchStatus.value = 'on'
  batchDialogVisible.value = true
}

async function handleBatchStatusChange() {
  if (!selectedIds.value.length || batchUpdating.value) return
  batchUpdating.value = true
  try {
    await request.put('/api/admin/products/batch-status', {
      ids: selectedIds.value,
      status: batchStatus.value
    })
    const idSet = new Set(selectedIds.value)
    products.value.forEach(item => {
      if (idSet.has(item.id)) item.status = batchStatus.value
    })
    const labelMap: Record<string, string> = { on: '已上架', admin_only: '仅后台开单', off: '已下架' }
    MessagePlugin.success(`已批量更新 ${selectedIds.value.length} 个商品为「${labelMap[batchStatus.value]}」`)
    selectedIds.value = []
    batchDialogVisible.value = false
  } catch (error: any) {
    MessagePlugin.error(error?.response?.data?.message || '批量修改商品状态失败')
  } finally {
    batchUpdating.value = false
  }
}

async function handleToggle(productId: string) {
  const index = products.value.findIndex(product => product.id === productId)
  if (index === -1) return

  const product = products.value[index]
  if (product.status === 'admin_only') {
    MessagePlugin.warning('「仅后台开单」商品请通过“编辑”修改售卖状态')
    return
  }
  const nextStatus = product.status === 'off' ? 'on' : 'off'

  try {
    await request.put(`/api/admin/products/${productId}`, { status: nextStatus })
    product.status = nextStatus
    MessagePlugin.success(nextStatus === 'on' ? '商品已上架' : '商品已下架')
  } catch (error) {
    MessagePlugin.error('更新商品状态失败')
  }
}

async function handleToggleDistribution(productId: string) {
  const index = products.value.findIndex(product => product.id === productId)
  if (index === -1) return

  const product = products.value[index]
  const nextIsDistribution = !product.isDistribution

  try {
    await request.put(`/api/admin/products/${productId}`, {
      is_distribution: nextIsDistribution ? 1 : 0
    })
    product.isDistribution = nextIsDistribution
    MessagePlugin.success(nextIsDistribution ? '已开启分销推广' : '已取消分销推广')
  } catch (error) {
    MessagePlugin.error('更新分销状态失败')
  }
}

async function handleDelete(productId: string) {
  const index = products.value.findIndex(product => product.id === productId)
  if (index === -1) return

  const product = products.value[index]
  if (!window.confirm(`确定删除商品「${product.name}」吗？删除后商品管理、商城和开单选择中将不再显示，历史订单不受影响。`)) {
    return
  }

  try {
    await request.delete(`/api/admin/products/${productId}`)
    products.value.splice(index, 1)
    MessagePlugin.success('商品已删除')
  } catch (error) {
    MessagePlugin.error('删除商品失败')
  }
}

function getIconBoxClass(product: Product) {
  if (product.status === 'off') return 'product-icon-box grayscale'
  if (product.icon === 'bed') return 'product-icon-box blue-grad'
  if (product.icon === 'mask') return 'product-icon-box green-grad'
  if (product.icon === 'wind') return 'product-icon-box orange-grad'
  return 'product-icon-box default-grad'
}

onMounted(fetchProducts)
</script>

<template>
  <div class="page-container">
    <button
      v-if="isMobile"
      v-permission="'product:add'"
      type="button"
      class="mobile-fab"
      aria-label="添加商品"
      @click="handleAdd"
    >
      <AppIcon name="plus" />
    </button>
    <div v-if="!isMobile" class="page-title-row">
      <div>
        <div class="page-title">商品管理</div>
        <div class="page-title-sub">统一管理小程序商城商品，上下架与是否参与分销都在这里设置</div>
      </div>
      <div class="header-actions">
        <button
          v-permission="'product:status'"
          type="button"
          class="btn"
          :class="selectedIds.length > 0 ? 'btn-primary' : 'btn-outline'"
          :disabled="selectedIds.length === 0"
          @click="openBatchStatusDialog"
        >
          批量修改状态{{ selectedIds.length > 0 ? ` (${selectedIds.length})` : '' }}
        </button>
        <button v-permission="'product:add'" class="btn btn-primary" @click="handleAdd"><AppIcon name="plus" /> 添加商品</button>
      </div>
    </div>

    <div class="panel">
      <div class="filter-bar">
        <div class="filter-tabs">
          <div
            class="filter-tab"
            :class="{ active: activeStatusTab === 'all' }"
            @click="activeStatusTab = 'all'"
          >
            全部
          </div>
          <div
            class="filter-tab"
            :class="{ active: activeStatusTab === 'on' }"
            @click="activeStatusTab = 'on'"
          >
            已上架
          </div>
          <div
            class="filter-tab"
            :class="{ active: activeStatusTab === 'admin_only' }"
            @click="activeStatusTab = 'admin_only'"
          >
            仅后台开单
          </div>
          <div
            class="filter-tab"
            :class="{ active: activeStatusTab === 'distribution' }"
            @click="activeStatusTab = 'distribution'"
          >
            分销商品
          </div>
          <div
            class="filter-tab"
            :class="{ active: activeStatusTab === 'off' }"
            @click="activeStatusTab = 'off'"
          >
            已下架
          </div>
        </div>

        <input
          v-if="!isMobile"
          v-model="searchKeyword"
          type="text"
          class="filter-input"
          placeholder="搜索商品名称"
          style="width: 210px;"
        >
        <div v-else class="mobile-search-filter-row">
          <t-input
            v-model="searchKeyword"
            name="product-search-keyword"
            placeholder="搜索商品名称"
            autocomplete="off"
            clearable
          >
            <template #prefix-icon>
              <AppIcon name="search" />
            </template>
          </t-input>
          <button
            v-if="selectedIds.length > 0"
            v-permission="'product:status'"
            type="button"
            class="btn btn-primary btn-sm"
            style="flex-shrink: 0; white-space: nowrap; height: 36px; border-radius: 999px; padding: 0 14px;"
            @click="openBatchStatusDialog"
          >
            批量改状态 ({{ selectedIds.length }})
          </button>
        </div>
      </div>

      <div class="panel-body" style="padding: 0;">
        <table v-if="!isMobile" class="data-table product-data-table" v-resizable>
          <thead>
            <tr>
              <th style="width: 40px; text-align: center;">
                <input type="checkbox" aria-label="全选当前页商品" :checked="allCurrentSelected" @change="toggleSelectAll" />
              </th>
              <th class="product-col">商品</th>
              <th>价格</th>
              <th>库存</th>
              <th>一级佣金</th>
              <th>销量</th>
              <th>商城状态</th>
              <th>分销状态</th>
              <th class="action-col" :style="{ width: operationColumnWidth, minWidth: operationColumnWidth }">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="product in paginatedProducts" :key="product.id">
              <td style="text-align: center;">
                <input
                  type="checkbox"
                  :aria-label="`选择商品 ${product.name}`"
                  :checked="selectedIds.includes(product.id)"
                  @change="toggleSelectItem(product.id, $event)"
                />
              </td>
              <td>
                <div class="product-cell">
                  <div :class="getIconBoxClass(product)" style="flex-shrink: 0;">
                    <AppIcon :name="product.icon" size="28" />
                  </div>
                  <div class="product-info">
                    <div
                      :style="{ fontWeight: '600', color: product.status !== 'off' ? '#1F2937' : '#9CA3AF' }"
                      style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"
                    >
                      {{ product.name }}
                    </div>
                    <div style="font-size: 11px; color: #9CA3AF; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                      {{ product.categoryName }} · {{ product.desc || '暂无商品描述' }}
                    </div>
                  </div>
                </div>
              </td>
              <td :style="{ fontWeight: '700', color: product.status !== 'off' ? '#1F2937' : '#9CA3AF' }">
                ¥{{ product.price.toLocaleString() }}
              </td>
              <td :style="{ color: product.status !== 'off' ? '#1F2937' : '#9CA3AF', fontWeight: '600' }">
                {{ product.stock }}
              </td>
              <td :style="{ color: product.isDistribution ? '#F5A623' : '#9CA3AF', fontWeight: '600' }">
                <span v-if="product.isDistribution">
                  {{ product.commission1 }}% (¥{{ ((product.price * product.commission1) / 100).toLocaleString(undefined, { maximumFractionDigits: 0 }) }})
                </span>
                <span v-else>—</span>
              </td>
              <td :style="{ fontWeight: '600', color: product.status !== 'off' ? '#1F2937' : '#9CA3AF' }">
                {{ product.sales }}
              </td>
              <td>
                <span v-if="product.status === 'on'" class="status-tag green">已上架</span>
                <span v-else-if="product.status === 'admin_only'" class="status-tag blue">仅后台开单</span>
                <span v-else class="status-tag gray">已下架</span>
              </td>
              <td>
                <span v-if="product.isDistribution" class="status-tag blue">分销商品</span>
                <span v-else class="status-tag gray">普通商品</span>
              </td>
              <td class="action-col" :style="{ width: operationColumnWidth, minWidth: operationColumnWidth }">
                <div class="actions">
                  <button v-permission="'product:edit'" class="btn btn-xs btn-outline" @click="handleEdit(product.id)">编辑</button>
                  <button v-permission="'product:status'" v-if="product.status === 'on'" class="btn btn-xs btn-danger" @click="handleToggle(product.id)">下架</button>
                  <button v-permission="'product:status'" v-else-if="product.status === 'off'" class="btn btn-xs btn-success" @click="handleToggle(product.id)">上架</button>
                  <button v-permission="'product:promotion'" v-if="product.isDistribution" class="btn btn-xs btn-warning" @click="handleToggleDistribution(product.id)">取消推广</button>
                  <button v-permission="'product:promotion'" v-else class="btn btn-xs btn-outline" @click="handleToggleDistribution(product.id)">设为推广</button>
                  <button v-permission="'product:delete'" class="btn btn-xs btn-danger" @click="handleDelete(product.id)">删除</button>
                </div>
              </td>
            </tr>
            <tr v-if="paginatedProducts.length === 0">
              <td colspan="10" style="text-align: center; color: #9CA3AF; padding: 40px 0;">暂无商品数据</td>
            </tr>
          </tbody>
        </table>
        <MobilePullList
          v-else
          :has-more="mobileHasMore"
          :item-count="mobileProducts.length"
          :on-refresh="handleMobileRefresh"
          :on-load-more="handleMobileLoadMore"
        >
          <div class="mobile-card-list">
            <div
              v-for="product in mobileProducts"
              :key="product.id"
              class="mobile-card"
              :class="{ 'is-clickable': hasPermission('product:edit') }"
              @click="hasPermission('product:edit') && handleEdit(product.id)"
            >
              <div class="mobile-card-head">
                <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
                  <input
                    v-permission="'product:status'"
                    type="checkbox"
                    :aria-label="`选择商品 ${product.name}`"
                    :checked="selectedIds.includes(product.id)"
                    style="flex-shrink: 0;"
                    @click.stop
                    @change="toggleSelectItem(product.id, $event)"
                  />
                  <div :class="getIconBoxClass(product)" style="flex-shrink: 0;">
                    <AppIcon :name="product.icon" size="24" />
                  </div>
                  <div style="min-width: 0; flex: 1;">
                    <div class="mobile-card-title" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">{{ product.name }}</div>
                    <div class="mobile-card-sub">{{ product.categoryName }} · ¥{{ product.price.toLocaleString() }}</div>
                  </div>
                </div>
                <span v-if="product.status === 'on'" class="status-tag green">已上架</span>
                <span v-else-if="product.status === 'admin_only'" class="status-tag blue">仅后台开单</span>
                <span v-else class="status-tag gray">已下架</span>
              </div>
              <div class="mobile-card-body">
                <div class="mobile-card-row"><span>库存 / 销量</span><span>{{ product.stock }} / {{ product.sales }}</span></div>
                <div class="mobile-card-row">
                  <span>一级佣金</span>
                  <span v-if="product.isDistribution">{{ product.commission1 }}% (¥{{ ((product.price * product.commission1) / 100).toLocaleString(undefined, { maximumFractionDigits: 0 }) }})</span>
                  <span v-else>普通商品</span>
                </div>
              </div>
              <div class="mobile-card-actions" @click.stop>
                <button v-permission="'product:status'" v-if="product.status === 'on'" class="btn btn-xs btn-danger" @click="handleToggle(product.id)">下架</button>
                <button v-permission="'product:status'" v-else-if="product.status === 'off'" class="btn btn-xs btn-success" @click="handleToggle(product.id)">上架</button>
                <button v-permission="'product:promotion'" v-if="product.isDistribution" class="btn btn-xs btn-warning" @click="handleToggleDistribution(product.id)">取消推广</button>
                <button v-permission="'product:promotion'" v-else class="btn btn-xs btn-outline" @click="handleToggleDistribution(product.id)">设为推广</button>
                <button v-permission="'product:delete'" class="btn btn-xs btn-danger" @click="handleDelete(product.id)">删除</button>
              </div>
            </div>
            <div v-if="mobileProducts.length === 0" class="mobile-card-empty">暂无商品数据</div>
          </div>
        </MobilePullList>
      </div>

      <div class="pagination-footer">
        <t-pagination
          v-model:current="currentPage"
          v-model:pageSize="pageSize"
          :total="filteredProducts.length"
          :pageSizeOptions="[30, 60, 100]"
          style="border: none; padding: 0;"
        />
      </div>
    </div>

    <t-dialog
      v-model:visible="batchDialogVisible"
      header="批量修改商品状态"
      width="420px"
      :confirm-btn="{ content: '保存', loading: batchUpdating }"
      @confirm="handleBatchStatusChange"
    >
      <div class="batch-dialog-tip">已选中 {{ selectedIds.length }} 个商品，请选择目标状态：</div>
      <t-radio-group v-model="batchStatus" class="batch-status-radio-group">
        <t-radio value="on">已上架</t-radio>
        <t-radio value="admin_only">仅后台开单</t-radio>
        <t-radio value="off">已下架</t-radio>
      </t-radio-group>
    </t-dialog>
  </div>
</template>

<style scoped>
.header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.actions {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
  width: 100%;
}

.batch-dialog-tip {
  font-size: 13px;
  color: #475569;
  margin-bottom: 14px;
}

.batch-status-radio-group {
  display: flex;
  flex-direction: column;
  align-items: flex-start !important;
  gap: 12px;
}

.batch-status-radio-group :deep(.t-radio) {
  margin-left: 0 !important;
  margin-right: 0 !important;
}

.product-data-table {
  width: max-content !important;
  min-width: 100%;
}

.product-data-table th,
.product-data-table td {
  width: auto;
}

.product-data-table th.action-col,
.product-data-table td.action-col {
  text-align: center !important;
}

.product-data-table .product-col {
  width: 420px;
  min-width: 360px;
  max-width: 480px;
}

.product-cell {
  width: 420px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  overflow: hidden;
}

.product-info {
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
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
  color: #9CA3AF;
  margin-top: 4px;
}

.panel {
  background: #fff;
  border-radius: 12px;
  border: 1px solid #F3F4F6;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.05);
  overflow: hidden;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 16px;
  border-radius: 6px;
  cursor: pointer;
  border: none;
  transition: all 0.2s;
}

.btn-primary {
  background: #3B6BF5;
  color: #fff;
}

.btn-primary:hover {
  background: #2557DC;
  box-shadow: 0 4px 12px rgba(59, 107, 245, 0.2);
}

.btn-outline {
  background: #fff;
  color: #374151;
  border: 1px solid #E5E7EB;
}

.btn-outline:hover {
  border-color: #BCCFFF;
  color: #3B6BF5;
}

.btn-danger {
  background: #FEF2F2;
  color: #DC2626;
  border: 1px solid #FECACA;
}

.btn-danger:hover {
  background: #FEE2E2;
}

.btn-success {
  background: #ECFDF5;
  color: #16A34A;
  border: 1px solid #BBF7D0;
}

.btn-success:hover {
  background: #D3F5E3;
}

.btn-warning {
  background: #FFF7ED;
  color: #C2410C;
  border: 1px solid #FED7AA;
}

.btn-warning:hover {
  background: #FFEDD5;
}

.btn-xs {
  padding: 5px 12px;
  font-size: 12px;
}

.product-icon-box {
  width: 40px;
  height: 40px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
}

.product-icon-box.blue-grad {
  background: linear-gradient(135deg, #EEF2FF, #E0E7FF);
}

.product-icon-box.green-grad {
  background: linear-gradient(135deg, #EDFBF5, #D3F5E3);
}

.product-icon-box.orange-grad {
  background: linear-gradient(135deg, #FFF7ED, #FFEDD5);
}

.product-icon-box.default-grad {
  background: linear-gradient(135deg, #F3F4F6, #E5E7EB);
}

.product-icon-box.grayscale {
  background: #F3F4F6;
  filter: grayscale(0.5);
}

.pagination-footer {
  padding: 16px;
  display: flex;
  justify-content: flex-end;
  border-top: 1px solid #F3F4F6;
}

.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 20px;
}

.status-tag::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.status-tag.green {
  background: #EDFBF5;
  color: #10B981;
}

.status-tag.green::before {
  background: #10B981;
}

.status-tag.gray {
  background: #F3F4F6;
  color: #6B7280;
}

.status-tag.gray::before {
  background: #9CA3AF;
}

.status-tag.blue {
  background: #EFF6FF;
  color: #2563EB;
}

.status-tag.blue::before {
  background: #3B82F6;
}

.filter-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 16px 20px;
  border-bottom: 1px solid #F3F4F6;
  background: #fff;
}

.filter-tabs {
  display: flex;
  gap: 0;
}

.filter-tab {
  padding: 7px 16px;
  font-size: 13px;
  font-weight: 500;
  color: #6B7280;
  cursor: pointer;
  border: 1px solid #E5E7EB;
  background: #fff;
  transition: all 150ms;
}

.filter-tab:first-child {
  border-radius: 6px 0 0 6px;
}

.filter-tab:last-child {
  border-radius: 0 6px 6px 0;
}

.filter-tab + .filter-tab {
  border-left: none;
}

.filter-tab.active {
  background: #3B6BF5;
  color: #fff;
  border-color: #3B6BF5;
}

.filter-input {
  padding: 6px 12px;
  border: 1px solid #E5E7EB;
  border-radius: 6px;
  font-size: 13px;
  color: #374151;
  background: #fff;
  outline: none;
  transition: border-color 150ms;
}

.filter-input:focus {
  border-color: #3B6BF5;
}

@media (max-width: 768px) {
  .filter-input {
    width: 100% !important;
  }
}
</style>
