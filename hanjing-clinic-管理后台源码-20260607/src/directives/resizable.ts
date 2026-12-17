import { Directive } from 'vue'

export const resizable: Directive = {
  mounted(el: HTMLTableElement) {
    if (el.tagName !== 'TABLE') return

    const parent = el.parentElement
    if (parent) {
      parent.style.overflowX = 'auto'
      parent.style.width = '100%'
    }

    // Default to auto layout initially to let browser calculate content-based widths + padding
    el.style.tableLayout = 'auto'

    const headers = Array.from(el.querySelectorAll('thead th')) as HTMLElement[]
    if (headers.length <= 1) return

    const lastTh = headers[headers.length - 1]
    const isActionCol = Boolean(
      lastTh && (lastTh.textContent?.trim() === '操作' || lastTh.classList.contains('action-col'))
    )

    const measureActionCellWidth = (td: HTMLElement): number => {
      const tdStyle = window.getComputedStyle(td)
      const padX = (parseFloat(tdStyle.paddingLeft) || 0) + (parseFloat(tdStyle.paddingRight) || 0)
      const container = (td.querySelector('.actions') || td.firstElementChild) as HTMLElement | null
      if (!container) {
        return Math.ceil(td.scrollWidth || 68)
      }
      const containerStyle = window.getComputedStyle(container)
      const gap = parseFloat(containerStyle.columnGap || containerStyle.gap) || 6
      const candidates = Array.from(
        container.querySelectorAll('button, a, .status-tag, .t-tag')
      ) as HTMLElement[]
      const visibleItems = candidates.filter((node) => {
        const st = window.getComputedStyle(node)
        if (st.display === 'none' || st.visibility === 'hidden') return false
        return !candidates.some((other) => other !== node && other.contains(node))
      })
      if (visibleItems.length === 0) {
        return Math.ceil(padX + 44)
      }
      let contentWidth = 0
      visibleItems.forEach((node, idx) => {
        const rect = node.getBoundingClientRect()
        const st = window.getComputedStyle(node)
        const marginX = (parseFloat(st.marginLeft) || 0) + (parseFloat(st.marginRight) || 0)
        const itemWidth = Math.max(rect.width, node.scrollWidth)
        contentWidth += itemWidth + marginX
        if (idx > 0) contentWidth += gap
      })
      return Math.ceil(contentWidth + padX + 4)
    }

    const syncActionColumnWidth = () => {
      if (!isActionCol || !lastTh) return
      if (el.offsetParent === null || (parent && parent.clientWidth === 0)) return
      const actionCells = Array.from(el.querySelectorAll('tbody tr > td:last-child')).filter(
        (td) => !td.hasAttribute('colspan')
      ) as HTMLElement[]
      if (actionCells.length === 0) {
        if (lastTh.style.width !== '76px') {
          lastTh.style.width = '76px'
          lastTh.style.minWidth = '76px'
          lastTh.style.maxWidth = '76px'
        }
        return
      }

      let maxWidth = 68
      actionCells.forEach((td) => {
        maxWidth = Math.max(maxWidth, measureActionCellWidth(td))
      })

      const widthPx = `${maxWidth}px`
      if (lastTh.style.width !== widthPx) {
        lastTh.style.width = widthPx
        lastTh.style.minWidth = widthPx
        lastTh.style.maxWidth = widthPx
      }
      actionCells.forEach((td) => {
        if (td.style.width !== widthPx) {
          td.style.width = widthPx
          td.style.minWidth = widthPx
          td.style.maxWidth = widthPx
        }
      })
    }

    const checkScrollable = () => {
      if (!parent) return
      syncActionColumnWidth()
      const parentWidth = parent.clientWidth
      
      // Calculate total columns width by summing the parsed width of all header elements.
      let totalWidth = 0
      headers.forEach((th) => {
        const styleW = th.style.width
        let w = 0
        if (styleW && styleW.includes('%')) {
          const pct = parseFloat(styleW) / 100
          w = Math.max(parseFloat(th.style.minWidth) || 0, pct * parentWidth)
        } else {
          w = parseFloat(styleW) || th.getBoundingClientRect().width
        }
        totalWidth += w
      })
      
      // If table-layout is fixed, all columns are explicitly sized in pixels.
      // We must keep the exact computed totalWidth to prevent other columns from shifting.
      if (el.style.tableLayout === 'fixed') {
        const finalWidth = Math.max(parentWidth, totalWidth)
        el.style.width = `${finalWidth}px`
        el.style.minWidth = `${finalWidth}px`
        if (totalWidth > parentWidth) {
          el.classList.add('is-scrollable')
        } else {
          el.classList.remove('is-scrollable')
        }
        return
      }
      
      if (totalWidth > parentWidth) {
        el.classList.add('is-scrollable')
        el.style.width = `${totalWidth}px`
        el.style.minWidth = `${totalWidth}px`
        if (lastTh) {
          lastTh.style.width = lastTh.style.minWidth
        }
      } else {
        el.classList.remove('is-scrollable')
        el.style.width = '100%'
        el.style.minWidth = '100%'
        if (lastTh) {
          lastTh.style.width = lastTh.style.minWidth || ''
        }
      }
    }

    let rafId = 0
    const scheduleSync = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = 0
        checkScrollable()
      })
    }

    // Run check after mount layout settles
    const initTimer = window.setTimeout(checkScrollable, 150)

    const tbody = el.querySelector('tbody')
    let observer: MutationObserver | null = null
    if (isActionCol && tbody && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        scheduleSync()
      })
      observer.observe(tbody, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] })
    }

    const resizeHandler = () => {
      scheduleSync()
    }
    window.addEventListener('resize', resizeHandler)
    ;(el as any)._resizeHandler = resizeHandler
    ;(el as any)._scheduleSync = scheduleSync
    ;(el as any)._resizableCleanup = () => {
      window.clearTimeout(initTimer)
      if (rafId) cancelAnimationFrame(rafId)
      if (observer) observer.disconnect()
    }

    const resizableHeaders = headers.slice(0, -1)

    resizableHeaders.forEach((th) => {
      th.style.position = 'relative'

      const handle = document.createElement('div')
      handle.className = 'resize-handle'
      
      handle.style.position = 'absolute'
      handle.style.right = '0'
      handle.style.top = '0'
      handle.style.bottom = '0'
      handle.style.width = '6px'
      handle.style.cursor = 'col-resize'
      handle.style.zIndex = '10'
      handle.style.userSelect = 'none'

      th.appendChild(handle)

      handle.addEventListener('mousedown', (e: MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()

        const startX = e.clientX

        // 1. Freeze ALL column widths in pixels (including the last one)
        headers.forEach((headerTh) => {
          const currentWidth = headerTh.getBoundingClientRect().width
          headerTh.style.width = `${currentWidth}px`
          headerTh.style.minWidth = `${currentWidth}px`
        })

        // 2. Switch to fixed layout for drag support
        el.style.tableLayout = 'fixed'

        const startWidth = th.getBoundingClientRect().width

        const onMouseMove = (moveEvent: MouseEvent) => {
          const deltaX = moveEvent.clientX - startX
          const newWidth = Math.max(50, startWidth + deltaX)
          
          th.style.width = `${newWidth}px`
          th.style.minWidth = `${newWidth}px`

          // Update total table width to match the sum of all columns
          let totalWidth = 0
          headers.forEach((headerTh) => {
            totalWidth += parseFloat(headerTh.style.width) || headerTh.getBoundingClientRect().width
          })
          el.style.width = `${totalWidth}px`
          el.style.minWidth = `${totalWidth}px`

          checkScrollable()
        }

        const onMouseUp = () => {
          document.removeEventListener('mousemove', onMouseMove)
          document.removeEventListener('mouseup', onMouseUp)
          // Keep table-layout: fixed to lock the exact resized pixel widths
          checkScrollable()
        }

        document.addEventListener('mousemove', onMouseMove)
        document.addEventListener('mouseup', onMouseUp)
      })
    })
  },
  updated(el: HTMLTableElement) {
    const sync = (el as any)._scheduleSync
    if (sync) {
      sync()
    }
  },
  unmounted(el: HTMLTableElement) {
    const handler = (el as any)._resizeHandler
    if (handler) {
      window.removeEventListener('resize', handler)
    }
    const cleanup = (el as any)._resizableCleanup
    if (cleanup) {
      cleanup()
    }
  }
}
