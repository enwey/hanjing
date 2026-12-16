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

const app = createApp(App)
app.use(createPinia())
app.use(TDesign)
app.use(router)
app.component('AppIcon', AppIcon)
app.directive('resizable', resizable)
app.directive('permission', permission)

if (typeof document !== 'undefined') {
  const disableAutofill = (el: Element) => {
    if (window.location.pathname.startsWith('/login')) return
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return
    if (el instanceof HTMLInputElement && ['password', 'checkbox', 'radio', 'file', 'hidden'].includes(el.type)) return
    if (!el.hasAttribute('autocomplete')) {
      el.setAttribute('autocomplete', 'off')
    }
    if (!el.hasAttribute('data-lpignore')) {
      el.setAttribute('data-lpignore', 'true')
    }
  }

  const scanNode = (node: Node) => {
    if (!(node instanceof Element)) return
    disableAutofill(node)
    node.querySelectorAll('input, textarea').forEach(disableAutofill)
  }

  const observer = new MutationObserver((mutations) => {
    if (window.location.pathname.startsWith('/login')) return
    for (const m of mutations) {
      m.addedNodes.forEach(scanNode)
    }
  })

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true })
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      if (document.body) observer.observe(document.body, { childList: true, subtree: true })
    })
  }

  document.addEventListener(
    'focusin',
    (event) => {
      if (event.target instanceof Element) disableAutofill(event.target)
    },
    true
  )
}

app.mount('#app')
