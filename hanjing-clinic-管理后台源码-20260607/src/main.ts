import { createApp } from 'vue'
import { createPinia } from 'pinia'
import TDesign from 'tdesign-vue-next'
import 'tdesign-vue-next/es/style/index.css'
import App from './App.vue'
import router from './router'
import './styles/global.css'
import { permission } from './directives/permission'
import { resizable } from './directives/resizable'
import AppIcon from './components/AppIcon.vue'
import MobileFab from './components/MobileFab.vue'

const app = createApp(App)
app.use(createPinia())
app.use(TDesign)
app.use(router)
app.component('AppIcon', AppIcon)
app.component('MobileFab', MobileFab)
app.directive('resizable', resizable)
app.directive('permission', permission)

if (typeof document !== 'undefined') {
  const disableAutofill = (el: Element) => {
    if (window.location.pathname.startsWith('/login')) return
    if (el instanceof HTMLFormElement) {
      el.setAttribute('autocomplete', 'off')
      return
    }
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return
    if (el instanceof HTMLInputElement && ['password', 'checkbox', 'radio', 'file', 'hidden'].includes(el.type)) return
    // Avoid "new-password" on non-password inputs (which can trigger Chrome's password popup); "one-time-code" suppresses saved-password suggestions.
    el.setAttribute('autocomplete', 'one-time-code')
    el.setAttribute('data-lpignore', 'true')
    el.setAttribute('data-form-type', 'other')
    el.setAttribute('data-1p-ignore', 'true')
  }

  const scanNode = (node: Node) => {
    if (!(node instanceof Element)) return
    disableAutofill(node)
    node.querySelectorAll('form, input, textarea').forEach(disableAutofill)
  }

  const observer = new MutationObserver((mutations) => {
    if (window.location.pathname.startsWith('/login')) return
    for (const m of mutations) {
      m.addedNodes.forEach(scanNode)
    }
  })

  const startAutofillGuard = () => {
    if (!document.body) return
    scanNode(document.body)
    observer.observe(document.body, { childList: true, subtree: true })
  }

  if (document.body) {
    startAutofillGuard()
  } else {
    document.addEventListener('DOMContentLoaded', startAutofillGuard)
  }

  document.addEventListener(
    'focusin',
    (event) => {
      if (event.target instanceof Element) disableAutofill(event.target)
    },
    true
  )

  // Block iOS Safari two-finger pinch-zoom and rapid double-tap zoom
  const preventZoomGesture = (event: Event) => {
    event.preventDefault()
  }
  document.addEventListener('gesturestart', preventZoomGesture, { passive: false })
  document.addEventListener('gesturechange', preventZoomGesture, { passive: false })
  document.addEventListener('gestureend', preventZoomGesture, { passive: false })
  document.addEventListener(
    'touchstart',
    (event: TouchEvent) => {
      if (event.touches.length > 1) event.preventDefault()
    },
    { passive: false }
  )
  document.addEventListener(
    'touchmove',
    (event: TouchEvent) => {
      if (event.touches.length > 1) event.preventDefault()
    },
    { passive: false }
  )
}

app.mount('#app')
