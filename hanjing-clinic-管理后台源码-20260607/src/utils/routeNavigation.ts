import { permissionCatalog as catalog } from './permissionCatalog'
import type { Router, RouteLocationNormalizedLoaded } from 'vue-router'
type RouteSnapshot = Pick<RouteLocationNormalizedLoaded, 'fullPath' | 'path' | 'params' | 'query' | 'meta'> & { name?: string | symbol | null }

const MENU_ROOTS = catalog.filter(group => group.path).map(group => group.path)

function resolvePathPattern(pathPattern: string, params: Record<string, any>) {
  let resolved = pathPattern
  for (const [key, value] of Object.entries(params || {})) {
    resolved = resolved.replace(`:${key}`, String(value))
  }
  return resolved
}

function findRouteByPath(router: Router, targetPath: string) {
  const routes = router.getRoutes()
  let matched = routes.find(route => route.path === targetPath)
  if (matched) return matched

  try {
    const resolved = router.resolve(targetPath)
    if (resolved.matched.length > 0) {
      return resolved.matched[resolved.matched.length - 1]
    }
  } catch (error) {
    // ignore
  }

  for (const route of routes) {
    const regexPattern = '^' + route.path.replace(/\/:[^/]+/g, '/[^/]+') + '$'
    if (new RegExp(regexPattern).test(targetPath)) {
      return route
    }
  }

  return null
}

function resolveBaseMenuPath(path: string) {
  let bestMatch = ''
  for (const root of MENU_ROOTS) {
    if (path === root || path.startsWith(`${root}/`)) {
      if (root.length > bestMatch.length) {
        bestMatch = root
      }
    }
  }
  return bestMatch
}

export function buildRouteNavigationQuery(route: RouteLocationNormalizedLoaded, overrides: Record<string, any> = {}) {
  const currentMenu = typeof route.query.menu === 'string'
    ? route.query.menu
    : resolveMenuPathFromRoute(route)

  return {
    ...overrides,
    from: route.fullPath,
    menu: currentMenu
  }
}

export function resolveMenuPathFromRoute(route: RouteLocationNormalizedLoaded) {
  if (typeof route.query.menu === 'string' && route.query.menu) {
    return route.query.menu
  }

  return resolveBaseMenuPath(route.path)
}

export function resolveParentPath(router: Router, route: RouteLocationNormalizedLoaded) {
  if (typeof route.query.from === 'string' && route.query.from.startsWith('/')) {
    return route.query.from
  }

  const currentRecord = router.getRoutes().find(item => item.name === route.name) || findRouteByPath(router, route.path)
  const parentPathPattern = currentRecord?.meta?.parentPath as string | undefined
  if (parentPathPattern) {
    return resolvePathPattern(parentPathPattern, route.params)
  }

  return null
}

export function navigateToParent(router: Router, route: RouteLocationNormalizedLoaded, fallback = '/dashboard') {
  if (typeof route.query.from === 'string' && route.query.from.startsWith('/')) {
    router.push(route.query.from)
    return
  }

  const backPath = typeof window !== 'undefined' ? window.history.state?.back : null
  if (typeof backPath === 'string' && backPath.startsWith('/') && !backPath.startsWith('/login')) {
    router.back()
    return
  }

  const target = resolveParentPath(router, route) || fallback
  router.push(target)
}

function buildBreadcrumbChain(router: Router, path: string, currentRoute: RouteSnapshot) {
  const items: Array<{ label: string; path: string }> = []
  const visited = new Set<string>()
  let currentPath = path
  let currentRecord = findRouteByPath(router, currentPath)
  let depth = 0

  while (currentPath && currentPath !== '/' && depth < 12 && !visited.has(currentPath)) {
    visited.add(currentPath)
    depth += 1

    const title = currentRecord?.meta?.title as string | undefined
    if (title && title !== '登录') {
      items.unshift({ label: title, path: currentPath })
    }

    const parentPathPattern = currentRecord?.meta?.parentPath as string | undefined
    if (!parentPathPattern) break

    currentPath = resolvePathPattern(parentPathPattern, currentRoute.params)
    currentRecord = findRouteByPath(router, currentPath)
  }

  return items
}

function buildBreadcrumbsFromRouteSnapshot(
  router: Router,
  routeSnapshot: RouteSnapshot,
  visited: Set<string>
): Array<{ label: string; path: string }> {
  const uniqueKey = routeSnapshot.fullPath || routeSnapshot.path
  if (!uniqueKey || visited.has(uniqueKey)) {
    return []
  }

  visited.add(uniqueKey)

  const currentRecord = router.getRoutes().find(item => item.name === routeSnapshot.name) || findRouteByPath(router, routeSnapshot.path)
  const parentFullPath = (typeof routeSnapshot.query.from === 'string' && routeSnapshot.query.from.startsWith('/')) ? routeSnapshot.query.from : ''
  const parentItems = parentFullPath
    ? buildBreadcrumbsFromRouteSnapshot(router, router.resolve(parentFullPath), visited)
    : buildBreadcrumbChain(router, routeSnapshot.path, routeSnapshot)

  const currentTitle = routeSnapshot.meta?.title as string | undefined
  if (!currentTitle || currentTitle === '登录') {
    return parentItems
  }

  const currentPath = routeSnapshot.path
  if (parentItems.some(item => item.path === currentPath)) {
    return parentItems
  }

  return [...parentItems, { label: currentTitle, path: currentPath }]
}

export function resolveBreadcrumbs(router: Router, route: RouteLocationNormalizedLoaded) {
  if (route.name === 'login') return []

  const items: Array<{ label: string; path: string }> = [{ label: '首页', path: '/dashboard' }]
  items.push(...buildBreadcrumbsFromRouteSnapshot(router, route, new Set()))

  const uniqueItems: Array<{ label: string; path: string }> = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!seen.has(item.path)) {
      seen.add(item.path)
      uniqueItems.push(item)
    }
  }

  return uniqueItems
}
