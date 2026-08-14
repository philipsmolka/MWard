import { createRouter, createWebHistory } from 'vue-router'
import { getToken } from '@/api/client'
import { useAuth } from '@/composables/useAuth'

import LoginView from '@/views/LoginView.vue'
import MacsView from '@/views/MacsView.vue'
import LogsView from '@/views/LogsView.vue'
import SwitchesView from '@/views/SwitchesView.vue'
import SwitchDetailView from '@/views/SwitchDetailView.vue'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', redirect: '/macs' },
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
    { path: '/macs', name: 'macs', component: MacsView },
    { path: '/switches', name: 'switches', component: SwitchesView },
    { path: '/switches/:id', name: 'switch-detail', component: SwitchDetailView },
    { path: '/logs', name: 'logs', component: LogsView },
    { path: '/:pathMatch(.*)*', redirect: '/macs' },
  ],
})

router.beforeEach(async (to) => {
  const { isLoggedIn, restore } = useAuth()

  // After a reload the state is empty - try to restore it from the stored token.
  if (!isLoggedIn.value && getToken()) await restore()

  if (!to.meta.public && !isLoggedIn.value) {
    return { name: 'login', query: to.path === '/macs' ? {} : { next: to.fullPath } }
  }
  if (to.name === 'login' && isLoggedIn.value) {
    return { name: 'macs' }
  }
  return true
})

export default router
