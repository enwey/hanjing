<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

defineProps<{
  ariaLabel?: string
}>()

const emit = defineEmits<{
  (e: 'click', event: MouseEvent): void
}>()

const STORAGE_KEY = 'hanjing_mobile_fab_pos'
const FAB_SIZE = 48
const EDGE_MARGIN = 16
const TOP_SAFE = 72
const BOTTOM_SAFE = 68

const pos = ref<{ x: number; y: number } | null>(null)
const isDragging = ref(false)
const isSnapping = ref(false)

let pointerId: number | null = null
let startX = 0
let startY = 0
let originX = 0
let originY = 0
let hasMoved = false
let suppressClick = false

function getBounds() {
  const vw = window.innerWidth || 390
  const vh = window.innerHeight || 844
  return {
    minX: EDGE_MARGIN,
    maxX: Math.max(EDGE_MARGIN, vw - FAB_SIZE - EDGE_MARGIN),
    minY: TOP_SAFE,
    maxY: Math.max(TOP_SAFE, vh - FAB_SIZE - BOTTOM_SAFE)
  }
}

function clampPos(x: number, y: number) {
  const b = getBounds()
  return {
    x: Math.min(b.maxX, Math.max(b.minX, x)),
    y: Math.min(b.maxY, Math.max(b.minY, y))
  }
}

function loadSavedPos() {
  const b = getBounds()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
        pos.value = clampPos(parsed.x, parsed.y)
        return
      }
    }
  } catch {
    // Ignore invalid storage data
  }
  pos.value = { x: b.maxX, y: b.maxY }
}

function savePos(next: { x: number; y: number }) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage write failure
  }
}

function handleResize() {
  if (!pos.value) return
  pos.value = clampPos(pos.value.x, pos.value.y)
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 && e.pointerType === 'mouse') return
  const target = e.currentTarget as HTMLElement | null
  if (!target) return
  if (!pos.value) loadSavedPos()
  pointerId = e.pointerId
  startX = e.clientX
  startY = e.clientY
  originX = pos.value!.x
  originY = pos.value!.y
  hasMoved = false
  isDragging.value = true
  isSnapping.value = false
  target.setPointerCapture?.(e.pointerId)
}

function onPointerMove(e: PointerEvent) {
  if (!isDragging.value || e.pointerId !== pointerId) return
  const dx = e.clientX - startX
  const dy = e.clientY - startY
  if (!hasMoved && Math.hypot(dx, dy) > 6) {
    hasMoved = true
  }
  if (hasMoved) {
    pos.value = clampPos(originX + dx, originY + dy)
  }
}

function finishDrag(e: PointerEvent) {
  if (!isDragging.value || e.pointerId !== pointerId) return
  const target = e.currentTarget as HTMLElement | null
  target?.releasePointerCapture?.(e.pointerId)
  isDragging.value = false
  pointerId = null
  if (hasMoved && pos.value) {
    suppressClick = true
    const b = getBounds()
    const midX = (b.minX + b.maxX) / 2
    const snapped = {
      x: pos.value.x <= midX ? b.minX : b.maxX,
      y: pos.value.y
    }
    isSnapping.value = true
    pos.value = snapped
    savePos(snapped)
    window.setTimeout(() => {
      suppressClick = false
      isSnapping.value = false
    }, 220)
  }
}

function onClick(e: MouseEvent) {
  if (suppressClick) {
    e.preventDefault()
    e.stopPropagation()
    suppressClick = false
    return
  }
  emit('click', e)
}

onMounted(() => {
  loadSavedPos()
  window.addEventListener('resize', handleResize)
})

onUnmounted(() => {
  window.removeEventListener('resize', handleResize)
})
</script>

<template>
  <button
    type="button"
    class="mobile-fab"
    :class="{ 'is-dragging': isDragging, 'is-snapping': isSnapping }"
    :style="pos ? { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' } : undefined"
    :aria-label="ariaLabel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="finishDrag"
    @pointercancel="finishDrag"
    @click="onClick"
  >
    <slot>
      <AppIcon name="plus" />
    </slot>
  </button>
</template>
