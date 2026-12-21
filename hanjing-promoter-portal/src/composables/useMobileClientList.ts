import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'

/**
 * Provides mobile pull-to-refresh and incremental load-more slicing over a client-filtered list.
 */
export function useMobileClientList<T>(
  isMobile: Ref<boolean>,
  filteredItems: ComputedRef<T[]>,
  paginatedItems: ComputedRef<T[]>,
  resetTrigger: () => unknown,
  fetchAll: () => Promise<void> | void,
  step = 20
) {
  const mobileLimit = ref(step)

  watch(resetTrigger, () => {
    mobileLimit.value = step
  })

  const mobileItems = computed(() => filteredItems.value.slice(0, mobileLimit.value))
  const displayItems = computed(() => (isMobile.value ? mobileItems.value : paginatedItems.value))
  const mobileHasMore = computed(() => mobileLimit.value < filteredItems.value.length)

  const handleMobileRefresh = async () => {
    mobileLimit.value = step
    await fetchAll()
  }

  const handleMobileLoadMore = () => {
    if (mobileLimit.value < filteredItems.value.length) {
      mobileLimit.value += step
    }
  }

  return {
    displayItems,
    mobileHasMore,
    handleMobileRefresh,
    handleMobileLoadMore
  }
}
