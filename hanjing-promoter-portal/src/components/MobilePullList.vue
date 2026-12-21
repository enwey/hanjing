<template>
  <div
    ref="rootRef"
    class="mobile-pull-list"
    @touchstart.passive="onTouchStart"
    @touchmove.passive="onTouchMove"
    @touchend="onTouchEnd"
    @touchcancel="onTouchEnd"
  >
    <div
      class="mobile-pull-indicator"
      :style="{ height: `${indicatorHeight}px`, opacity: indicatorHeight > 4 ? 1 : 0 }"
    >
      <span v-if="refreshing" class="mobile-pull-spinner" />
      <span>{{ indicatorText }}</span>
    </div>

    <slot />

    <div v-if="itemCount > 0" ref="sentinelRef" class="mobile-load-more">
      <template v-if="loadingMore">
        <span class="mobile-pull-spinner" />
        <span>正在加载更多...</span>
      </template>
      <button v-else-if="hasMore" type="button" class="mobile-load-more-btn" @click="triggerLoadMore">
        上拉加载更多
      </button>
      <span v-else class="mobile-no-more">已加载全部 {{ itemCount }} 条</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  hasMore: boolean
  loadingMore?: boolean
  itemCount: number
  onRefresh: () => Promise<void> | void
  onLoadMore: () => Promise<void> | void
}>(), {
  loadingMore: false
})

const THRESHOLD = 52
const MAX_PULL = 80

const rootRef = ref<HTMLElement | null>(null)
const sentinelRef = ref<HTMLElement | null>(null)
const pullDistance = ref(0)
const refreshing = ref(false)

let startY = 0
let tracking = false
let observer: IntersectionObserver | null = null

const indicatorHeight = computed(() => (refreshing.value ? 40 : pullDistance.value))
const indicatorText = computed(() => {
  if (refreshing.value) return '正在刷新...'
  return pullDistance.value >= THRESHOLD ? '松开立即刷新' : '下拉刷新'
})

const getScrollParent = (): HTMLElement | Element => {
  const appContent = rootRef.value?.closest('.portal-content, .app-content')
  if (appContent) return appContent
  return document.scrollingElement || document.documentElement
}

const onTouchStart = (e: TouchEvent) => {
  if (refreshing.value || e.touches.length !== 1) return
  const scrollParent = getScrollParent()
  if (scrollParent.scrollTop > 2) {
    tracking = false
    return
  }
  startY = e.touches[0].clientY
  tracking = true
}

const onTouchMove = (e: TouchEvent) => {
  if (!tracking || refreshing.value || e.touches.length !== 1) return
  const scrollParent = getScrollParent()
  if (scrollParent.scrollTop > 2) {
    tracking = false
    pullDistance.value = 0
    return
  }
  const deltaY = e.touches[0].clientY - startY
  if (deltaY > 0) {
    pullDistance.value = Math.min(MAX_PULL, Math.round(deltaY * 0.45))
  } else {
    pullDistance.value = 0
  }
}

const onTouchEnd = async () => {
  if (!tracking) return
  tracking = false
  if (pullDistance.value >= THRESHOLD && !refreshing.value) {
    refreshing.value = true
    pullDistance.value = 0
    try {
      await props.onRefresh()
    } finally {
      refreshing.value = false
    }
  } else {
    pullDistance.value = 0
  }
}

const triggerLoadMore = async () => {
  if (!props.hasMore || props.loadingMore || refreshing.value) return
  await props.onLoadMore()
}

const setupObserver = () => {
  observer?.disconnect()
  observer = null
  if (!sentinelRef.value) return
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some(entry => entry.isIntersecting)) {
        triggerLoadMore()
      }
    },
    { root: null, rootMargin: '100px 0px', threshold: 0.01 }
  )
  observer.observe(sentinelRef.value)
}

watch(() => [sentinelRef.value, props.itemCount, props.hasMore], () => {
  setupObserver()
})

onMounted(() => {
  setupObserver()
})

onBeforeUnmount(() => {
  observer?.disconnect()
})
</script>

<style scoped>
.mobile-pull-list {
  display: flex;
  flex-direction: column;
}

.mobile-pull-indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  overflow: hidden;
  font-size: 12px;
  color: #6B7280;
  transition: height 0.16s ease, opacity 0.16s ease;
}

.mobile-load-more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px 0 4px;
  font-size: 12px;
  color: #9CA3AF;
}

.mobile-load-more-btn {
  border: 0;
  background: transparent;
  color: #6B7280;
  font-size: 12px;
  padding: 4px 12px;
  cursor: pointer;
}

.mobile-no-more {
  color: #9CA3AF;
}

.mobile-pull-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid #CBD5E1;
  border-top-color: #2563EB;
  border-radius: 50%;
  animation: mobile-pull-spin 0.7s linear infinite;
}

@keyframes mobile-pull-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
