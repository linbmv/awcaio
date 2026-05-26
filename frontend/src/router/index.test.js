import { describe, expect, test } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { routes } from './index'

function createTestRouter() {
  const testRoutes = routes.map(route => route.path === '/'
    ? { ...route, component: { template: '<div />' } }
    : route)

  return createRouter({
    history: createMemoryHistory(),
    routes: testRoutes,
  })
}

describe('router', () => {
  test('/directory 名册入口在前端回落到读经用户主界面', async () => {
    const router = createTestRouter()

    await router.push('/directory')
    await router.isReady()

    expect(router.currentRoute.value.path).toBe('/')
    expect(router.currentRoute.value.name).toBe('home')
  })
})
