import { ref, onMounted, onBeforeUnmount } from 'vue'

const MOBILE_QUERY = '(max-width: 768px)'

/**
 * Reactive mobile viewport detector (`<= 768px`).
 * Keeps PC (`> 768px`) completely untouched while enabling mobile-native views on phones.
 */
export function useIsMobile() {
  const isMobile = ref(
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  )

  let mediaQuery: MediaQueryList | null = null
  const update = () => {
    isMobile.value = mediaQuery ? mediaQuery.matches : window.innerWidth <= 768
  }

  onMounted(() => {
    if (typeof window === 'undefined') return
    mediaQuery = window.matchMedia(MOBILE_QUERY)
    update()
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', update)
    } else {
      window.addEventListener('resize', update)
    }
  })

  onBeforeUnmount(() => {
    if (!mediaQuery) return
    if (mediaQuery.removeEventListener) {
      mediaQuery.removeEventListener('change', update)
    } else if (typeof window !== 'undefined') {
      window.removeEventListener('resize', update)
    }
  })

  return { isMobile }
}
